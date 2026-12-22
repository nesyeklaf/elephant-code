import { CommandId, ProjectId, type AgentSessionProjectCandidate } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSessionImporter from "./AgentSessionImporter.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ProjectService from "./ProjectService.ts";

const SYNC_INTERVAL = "1 minute";

/**
 * Keeps threads in step with the sessions agents ran outside T3 Code, adding a project for a
 * repository that has recent ones. Does nothing unless `agentSessionSyncEnabled` is on.
 */
export const make = Effect.gen(function* () {
  const scanner = yield* AgentSessionScanner.AgentSessionScanner;
  const importer = yield* AgentSessionImporter.AgentSessionImporter;
  const projects = yield* ProjectService.ProjectService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const isEnabled = (yield* ServerSettings.ServerSettingsService).getSettings.pipe(
    Effect.map((settings) => settings.agentSessionSyncEnabled),
  );
  const synced = new Map<string, string>();

  // Agents also run in throwaway, hidden and nested folders. Nobody asked for those as projects,
  // so they stay available through the manual import only.
  const isStandaloneRepository = Effect.fn("AgentSessionSync.isStandaloneRepository")(function* (
    directory: string,
  ) {
    const segments = directory.split(/[\\/]/);
    if (
      segments.some((segment) => segment.startsWith(".")) ||
      ["/tmp", "/private/tmp", "/var/folders"].some((root) => directory.startsWith(`${root}/`))
    ) {
      return false;
    }
    if (!(yield* fileSystem.exists(path.join(directory, ".git")))) return false;
    for (
      let parent = path.dirname(directory);
      parent !== homeDir && parent !== path.dirname(parent);
      parent = path.dirname(parent)
    ) {
      if (yield* fileSystem.exists(path.join(parent, ".git"))) return false;
    }
    return true;
  });

  const addProject = Effect.fn("AgentSessionSync.addProject")(function* (
    candidate: AgentSessionProjectCandidate,
  ) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (
      candidate.lastActiveAt === null ||
      nowMs - DateTime.toEpochMillis(DateTime.makeUnsafe(candidate.lastActiveAt)) >
        AgentSessionScanner.RECENT_THREAD_WINDOW_MS
    ) {
      return null;
    }
    if (!(yield* isStandaloneRepository(candidate.path))) return null;
    // Deleted projects count too: one someone removed stays removed. Sessions can record another
    // symlink to the same folder.
    const realPath = (directory: string) =>
      fileSystem.realPath(directory).pipe(Effect.orElseSucceed(() => directory));
    const target = yield* realPath(candidate.path);
    for (const { workspaceRoot, trackedFolders } of yield* projectStore.list({
      includeDeleted: true,
    })) {
      for (const folder of [".", ...trackedFolders.map((tracked) => tracked.path)]) {
        const known = path.resolve(workspaceRoot, folder);
        if (known === candidate.path || (yield* realPath(known)) === target) return null;
      }
    }
    const newSession = yield* scanner
      .recentThreads(candidate.path)
      .pipe(Stream.filterEffect(importer.isNewSession), Stream.runHead);
    if (Option.isNone(newSession)) return null;
    const project = yield* projects.create({
      commandId: CommandId.make(yield* random.uuidV4()),
      projectId: ProjectId.make(yield* random.uuidV4()),
      title: candidate.title,
      workspaceRoot: candidate.path,
    });
    return project.id;
  });

  const syncFolder = Effect.fn("AgentSessionSync.syncFolder")(function* (
    candidate: AgentSessionProjectCandidate,
  ) {
    const { path: directory, threadCount, lastActiveAt } = candidate;
    const state = `${candidate.projectId}:${threadCount}:${lastActiveAt}`;
    if (synced.get(directory) === state) return;
    // A first pass can take a minute, and switching the setting off has to stop it.
    if (!(yield* isEnabled)) return;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const projectId = candidate.projectId ?? (yield* addProject(candidate));
    const importedCount =
      projectId === null
        ? 0
        : (yield* importer.importRecentAgentThreads(
            { projectId, expectedWorkspaceRoot: directory },
            { automatic: true },
          )).importedCount;
    // One pass imports a limited number of sessions and leaves ones still being written.
    const isQuiet =
      lastActiveAt === null ||
      nowMs - DateTime.toEpochMillis(DateTime.makeUnsafe(lastActiveAt)) >=
        AgentSessionImporter.AUTOMATIC_IMPORT_QUIET_MS;
    if (importedCount === 0 && isQuiet) synced.set(directory, state);
  });

  // A defect must not end the loop either, or syncing stops until the server restarts.
  const logFailure =
    (message: string, annotations: Record<string, unknown> = {}) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(message, { ...annotations, cause }),
        ),
      );

  const syncOnce = Effect.fn("AgentSessionSync.syncOnce")(function* () {
    if (!(yield* isEnabled)) return;
    const { candidates } = yield* scanner.scan;
    yield* Effect.forEach(
      candidates,
      (candidate) =>
        syncFolder(candidate).pipe(
          logFailure("Could not sync a folder's agent sessions", { directory: candidate.path }),
        ),
      { discard: true },
    );
  });

  const start = Effect.fn("AgentSessionSync.start")(function* () {
    yield* forkParked(
      syncOnce().pipe(
        logFailure("Could not scan for agent sessions"),
        Effect.repeat(Schedule.spaced(SYNC_INTERVAL)),
        // The first pass reads every recent session, so it waits until the app has started.
        Effect.delay(SYNC_INTERVAL),
      ),
    );
  });

  return { syncOnce, start };
});

export const layer = Layer.effectDiscard(Effect.flatMap(make, (sync) => sync.start()));
