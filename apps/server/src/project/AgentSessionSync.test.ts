import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  type AgentSessionProjectCandidate,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as AgentSessionImporter from "./AgentSessionImporter.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as AgentSessionSync from "./AgentSessionSync.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

const EPOCH = "1970-01-01T00:00:00.000Z";
const providerInstanceId = ProviderInstanceId.make("pi");

const layerProjects = Layer.merge(RuntimeLayer.layerProjectService, ProjectStore.layer).pipe(
  Layer.provide(ProjectEnrichmentService.layer),
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(WorkspacePaths.WorkspacePaths, {
        normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
        resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
          Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
      }),
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: () => Effect.succeed(null),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
      SqlitePersistence.layerMemory,
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest({ agentSessionSyncEnabled: true })),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "agent-session-sync-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const candidate = (path: string, projectId?: string): AgentSessionProjectCandidate => ({
  path,
  title: path,
  ...(projectId === undefined ? {} : { projectId: ProjectId.make(projectId) }),
  sources: ["pi"],
  threadCount: 1,
  lastActiveAt: EPOCH,
  alreadyImported: projectId !== undefined,
  git: null,
});

const importable: AgentSessionScanner.AgentSessionRecentThread = {
  _tag: "Importable",
  source: {
    provider: "pi",
    providerInstanceId,
    providerSessionId: "session",
    filePath: "/sessions/session.jsonl",
    size: 1,
    mtimeMs: 0,
    device: 1,
    inode: 1,
    birthtimeMs: 0,
  },
  thread: {
    source: "pi",
    providerInstanceId,
    providerSessionId: "session",
    title: "Session",
    model: null,
    createdAt: EPOCH,
    updatedAt: EPOCH,
    messages: [],
    omittedMessageCount: 0,
  },
  worktree: null,
};

const makeSync = Effect.fn("AgentSessionSyncTest.makeSync")(function* (input: {
  readonly candidates: () => ReadonlyArray<AgentSessionProjectCandidate>;
  readonly importablePaths?: ReadonlyArray<string>;
  readonly importedCounts?: Array<number>;
  readonly repositories?: ReadonlyArray<string>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const imports: Array<{ projectId: string; automatic: boolean | undefined }> = [];
  const sync = yield* AgentSessionSync.make.pipe(
    Effect.provideService(FileSystem.FileSystem, {
      ...fileSystem,
      exists: (path) =>
        Effect.succeed((input.repositories ?? []).some((root) => path === `${root}/.git`)),
    }),
    Effect.provideService(
      AgentSessionScanner.AgentSessionScanner,
      AgentSessionScanner.AgentSessionScanner.of({
        scan: Effect.sync(() => ({ candidates: [...input.candidates()], scannedAt: EPOCH })),
        recentThreads: (path) =>
          Stream.succeed(input.importablePaths?.includes(path) ? importable : { _tag: "Skipped" }),
      }),
    ),
    Effect.provideService(
      AgentSessionImporter.AgentSessionImporter,
      AgentSessionImporter.AgentSessionImporter.of({
        importRecentAgentThreads: ({ projectId }, options) =>
          Effect.sync(() => {
            if (projectId === "broken") throw new Error("Injected defect");
            imports.push({ projectId, automatic: options?.automatic });
            return { importedCount: input.importedCounts?.shift() ?? 0, skippedCount: 0 };
          }),
        importNativeHistory: () => Effect.succeed(0),
        isNewSession: ({ _tag }) => Effect.succeed(_tag === "Importable"),
      }),
    ),
  );
  return { sync, imports };
});

it.effect("imports a known project until nothing is left, then only after it changed", () =>
  Effect.gen(function* () {
    let candidates = [candidate("/known", "known")];
    const { sync, imports } = yield* makeSync({
      candidates: () => candidates,
      importedCounts: [1, 0, 0],
    });
    yield* TestClock.adjust("5 minutes");
    yield* sync.syncOnce();
    yield* sync.syncOnce();
    yield* sync.syncOnce();
    expect(imports).toEqual([
      { projectId: "known", automatic: true },
      { projectId: "known", automatic: true },
    ]);

    candidates = [{ ...candidates[0]!, lastActiveAt: "1970-01-01T00:04:30.000Z" }];
    yield* sync.syncOnce();
    expect(imports).toHaveLength(3);
    // The transcript was still being written, so the next pass looks again.
    yield* TestClock.adjust("1 minute");
    yield* sync.syncOnce();
    yield* sync.syncOnce();
    expect(imports).toHaveLength(4);
  }).pipe(Effect.provide(layerProjects)),
);

it.effect("adds a project for a folder with importable sessions unless someone deleted it", () =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const deleted = { projectId: ProjectId.make("deleted"), workspaceRoot: "/deleted" };
    yield* projects.create({
      ...deleted,
      commandId: CommandId.make("create-deleted"),
      title: "Deleted",
    });
    yield* projects.delete({
      projectId: deleted.projectId,
      commandId: CommandId.make("delete-deleted"),
    });
    const { sync, imports } = yield* makeSync({
      candidates: () => [candidate("/new"), candidate("/deleted"), candidate("/subagents-only")],
      importablePaths: ["/new", "/deleted"],
      repositories: ["/new", "/deleted", "/subagents-only"],
    });
    yield* TestClock.adjust("5 minutes");
    yield* sync.syncOnce();
    yield* sync.syncOnce();

    const added = yield* projects.getByWorkspaceRoot("/new");
    expect(Option.map(added, ({ title }) => title)).toEqual(Option.some("/new"));
    expect(imports).toEqual([{ projectId: Option.getOrThrow(added).id, automatic: true }]);
    expect(Option.isNone(yield* projects.getByWorkspaceRoot("/deleted"))).toBe(true);
    expect(Option.isNone(yield* projects.getByWorkspaceRoot("/subagents-only"))).toBe(true);
  }).pipe(Effect.provide(layerProjects)),
);

it.effect("imports and adds nothing while the setting is off", () =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const settings = yield* ServerSettings.ServerSettingsService;
    const { sync, imports } = yield* makeSync({
      candidates: () => [candidate("/known", "known"), candidate("/new")],
      importablePaths: ["/new"],
      repositories: ["/new"],
    });
    yield* settings.updateSettings({ agentSessionSyncEnabled: false });
    yield* sync.syncOnce();
    expect(imports).toEqual([]);
    expect(Option.isNone(yield* projects.getByWorkspaceRoot("/new"))).toBe(true);

    yield* settings.updateSettings({ agentSessionSyncEnabled: true });
    yield* sync.syncOnce();
    expect(imports).toHaveLength(2);
  }).pipe(Effect.provide(layerProjects)),
);

it.effect("adds no project for a folder whose sessions are too old to import", () =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const { sync } = yield* makeSync({
      candidates: () => [candidate("/old")],
      importablePaths: ["/old"],
      repositories: ["/old"],
    });
    yield* TestClock.adjust("31 days");
    yield* sync.syncOnce();
    expect(Option.isNone(yield* projects.getByWorkspaceRoot("/old"))).toBe(true);
  }).pipe(Effect.provide(layerProjects)),
);

it.effect("adds no project for plain, hidden, temporary or nested folders", () =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const paths = ["/work", "/work/.agent/repo", "/tmp/trial", "/work/repo/sandbox/nested"];
    const { sync, imports } = yield* makeSync({
      candidates: () => paths.map((path) => candidate(path)),
      importablePaths: paths,
      repositories: ["/work/repo", ...paths.slice(1)],
    });
    yield* sync.syncOnce();
    expect(imports).toEqual([]);
    for (const path of paths) {
      expect(Option.isNone(yield* projects.getByWorkspaceRoot(path))).toBe(true);
    }
  }).pipe(Effect.provide(layerProjects)),
);

it.effect("keeps syncing other folders when one fails unexpectedly", () =>
  Effect.gen(function* () {
    const { sync, imports } = yield* makeSync({
      candidates: () => [candidate("/broken", "broken"), candidate("/known", "known")],
    });
    yield* sync.syncOnce();
    expect(imports).toEqual([{ projectId: "known", automatic: true }]);
  }).pipe(Effect.provide(layerProjects)),
);
