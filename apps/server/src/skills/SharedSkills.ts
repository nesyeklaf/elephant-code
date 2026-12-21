// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's symlink has no type argument, and Windows needs a junction to link without elevation.
import * as NodeFSP from "node:fs/promises";

import {
  AntigravitySettings,
  ClaudeSettings,
  isValidSharedSkillName,
  ProviderDriverKind,
  SHARED_SKILL_DESCRIPTION_MAX_LENGTH,
  type SharedSkill,
  type SharedSkillAgentPath,
  type SharedSkillContent,
  type SharedSkillCreateInput,
  SharedSkillError,
  ServerSettingsError,
  type SharedSkillList,
  type SharedSkillSaveInput,
  type SharedSkillSource,
} from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { resolveAntigravityHomePath } from "../provider/antigravityAuthSupport.ts";
import { antigravityUserSkillDirectories } from "../provider/Drivers/AntigravitySkills.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { FRONTMATTER_PATTERN, parseSkillFrontmatter } from "../provider/Drivers/ClaudeSkills.ts";
import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";

const CLAUDE = ProviderDriverKind.make("claudeAgent");
const ANTIGRAVITY = ProviderDriverKind.make("antigravity");
const MAX_LISTED_FILES = 200;
// The frontmatter and the blank lines after it; the rest of SKILL.md is what the editor changes.
const HEAD_PATTERN = /^\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;

const isSharedSkillError = Schema.is(SharedSkillError);
const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeAntigravitySettings = Schema.decodeUnknownOption(AntigravitySettings);
const decodeLock = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ skills: Schema.Record(Schema.String, Schema.Unknown) })),
);
const decodeLockEntry = Schema.decodeUnknownOption(
  Schema.Struct({ source: Schema.String, sourceUrl: Schema.optionalKey(Schema.String) }),
);

/** A link in an agent's skill folder, or whatever else holds that name there. */
type LinkState = "absent" | "ours" | "occupied";

interface AgentDirectory {
  readonly driver: ProviderDriverKind;
  readonly directory: string;
}

export class SharedSkills extends Context.Service<
  SharedSkills,
  {
    /** The current list, then the list again after every change made through this service. */
    readonly subscribe: Stream.Stream<SharedSkillList>;
    readonly read: (name: string) => Effect.Effect<SharedSkillContent, SharedSkillError>;
    readonly setEnabled: (
      name: string,
      enabled: boolean,
    ) => Effect.Effect<SharedSkillList, SharedSkillError>;
    readonly repairLinks: Effect.Effect<SharedSkillList, SharedSkillError>;
    readonly create: (
      input: SharedSkillCreateInput,
    ) => Effect.Effect<SharedSkillList, SharedSkillError>;
    readonly save: (
      input: SharedSkillSaveInput,
    ) => Effect.Effect<SharedSkillContent, SharedSkillError>;
    readonly delete: (name: string) => Effect.Effect<SharedSkillList, SharedSkillError>;
  }
>()("t3/skills/SharedSkills") {}

export const layer = Layer.effect(
  SharedSkills,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const digest = yield* Digest.Digest;
    const settings = yield* Settings.ServerSettingsService;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    const home = yield* HostProcess.HomeDirectory;
    const hostEnvironment = yield* HostProcess.Environment;
    const windows = (yield* HostProcess.Platform) === "win32";
    const scope = yield* Effect.scope;
    const changes = yield* PubSub.sliding<void>(1);
    const lock = yield* Semaphore.make(1);

    const onDirectory = path.join(home, ".agents", "skills");
    const offDirectory = path.join(home, ".agents", "skills-off");
    const lockFile = path.join(home, ".agents", ".skill-lock.json");

    const comparable = (file: string) => (windows ? file.toLowerCase() : file);
    const samePath = (left: string, right: string) => comparable(left) === comparable(right);
    const realPath = (file: string) =>
      fs.realPath(file).pipe(Effect.orElseSucceed(() => undefined));
    const linkTarget = (file: string) =>
      fs.readLink(file).pipe(
        Effect.map((target) => path.resolve(path.dirname(file), target)),
        Effect.orElseSucceed(() => undefined),
      );
    // A dangling link is there too, though `exists` follows it and says no.
    const present = Effect.fnUntraced(function* (file: string) {
      if ((yield* linkTarget(file)) !== undefined) return true;
      return yield* fs.exists(file);
    });

    const linkState = Effect.fnUntraced(function* (link: string, target: string) {
      const linked = yield* linkTarget(link);
      if (linked === undefined) {
        return ((yield* fs.exists(link)) ? "occupied" : "absent") satisfies LinkState as LinkState;
      }
      if (samePath(linked, target)) return "ours" as LinkState;
      // The link may spell the same folder differently, such as through a linked home.
      const [actual, expected] = [yield* realPath(link), yield* realPath(target)];
      return (
        actual !== undefined && expected !== undefined && samePath(actual, expected)
          ? "ours"
          : "occupied"
      ) as LinkState;
    });

    /** Skill folders of the installed agents that do not read `~/.agents/skills` themselves. */
    const agentDirectories = Effect.gen(function* () {
      const instances = Object.values(deriveProviderInstanceConfigMap(yield* settings.getSettings));
      const homes: Array<AgentDirectory> = [
        { driver: CLAUDE, directory: path.join(home, ".claude") },
        { driver: ANTIGRAVITY, directory: path.join(home, ".gemini") },
      ];
      for (const instance of instances) {
        if (instance.driver !== CLAUDE && instance.driver !== ANTIGRAVITY) continue;
        const environment = yield* mergeProviderInstanceEnvironment(
          instance.environment,
          hostEnvironment,
        );
        if (instance.driver === CLAUDE) {
          const config = decodeClaudeSettings(instance.config ?? {});
          if (Option.isNone(config)) continue;
          homes.push({
            driver: CLAUDE,
            directory: yield* resolveClaudeHomePath(config.value, environment),
          });
        } else {
          const config = decodeAntigravitySettings(instance.config ?? {});
          if (Option.isNone(config)) continue;
          homes.push({
            driver: ANTIGRAVITY,
            directory: yield* resolveAntigravityHomePath({
              homePath: config.value.homePath,
              environment,
            }),
          });
        }
      }

      // A user may link an agent's whole folder to the shared one; it needs no links of its own.
      const shared = yield* realPath(onDirectory);
      const seen = new Set(shared === undefined ? [] : [comparable(shared)]);
      const directories: Array<AgentDirectory> = [];
      for (const { driver, directory: agentHome } of homes) {
        const installed = yield* fs.stat(agentHome).pipe(
          Effect.map((info) => info.type === "Directory"),
          Effect.orElseSucceed(() => false),
        );
        if (!installed) continue;
        const directory =
          driver === CLAUDE
            ? path.join(agentHome, "skills")
            : antigravityUserSkillDirectories(path, agentHome)[0];
        const key = comparable((yield* realPath(directory)) ?? directory);
        if (seen.has(key)) continue;
        seen.add(key);
        directories.push({ driver, directory });
      }
      return directories;
    }).pipe(
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.HomeDirectory, home),
    );

    const agentLinks = Effect.fnUntraced(function* (name: string) {
      const target = path.join(onDirectory, name);
      return yield* Effect.forEach(yield* agentDirectories, ({ driver, directory }) => {
        const link = path.join(directory, name);
        return Effect.map(linkState(link, target), (state) => ({ driver, path: link, state }));
      });
    });

    /** Creates the missing links of a skill that is on, or removes ours for one that is off. */
    const syncLinks = Effect.fnUntraced(function* (name: string, enabled: boolean) {
      const target = path.join(onDirectory, name);
      for (const link of yield* agentLinks(name)) {
        if (enabled && link.state === "absent") {
          yield* fs.makeDirectory(path.dirname(link.path), { recursive: true });
          yield* windows
            ? Effect.tryPromise({
                try: () => NodeFSP.symlink(target, link.path, "junction"),
                catch: (cause) =>
                  new SharedSkillError({
                    reason: "failed",
                    skill: name,
                    paths: [link.path],
                    detail: `Could not link ${link.path}: ${String(cause)}`,
                  }),
              })
            : fs.symlink(target, link.path);
        } else if (!enabled && link.state === "ours") {
          yield* fs.remove(link.path);
        }
      }
    });

    const sources = fs.readFileString(lockFile).pipe(
      Effect.map((raw) => {
        const found = new Map<string, SharedSkillSource>();
        const lockContents = decodeLock(raw);
        if (Option.isNone(lockContents)) return found;
        for (const [name, value] of Object.entries(lockContents.value.skills)) {
          const entry = decodeLockEntry(value);
          if (Option.isNone(entry)) continue;
          const { source, sourceUrl } = entry.value;
          found.set(name, { name: source, ...(sourceUrl ? { url: sourceUrl } : {}) });
        }
        return found;
      }),
      Effect.orElseSucceed(() => new Map<string, SharedSkillSource>()),
    );

    const frontmatterOf = Effect.fnUntraced(function* (contents: string) {
      const match = FRONTMATTER_PATTERN.exec(contents.replace(/^\uFEFF/, ""));
      if (!match) return undefined;
      const { parse } = yield* Effect.promise(() => import("yaml"));
      const parsed = parseSkillFrontmatter(match[1] ?? "", parse);
      return parsed.kind === "parsed" ? parsed : undefined;
    });

    const extraFiles = Effect.fnUntraced(function* (root: string) {
      const files: Array<string> = [];
      const pending = [""];
      while (pending.length > 0 && files.length <= MAX_LISTED_FILES) {
        const folder = pending.shift()!;
        const entries = yield* fs.readDirectoryEntries(path.join(root, folder));
        for (const { name, type } of entries) {
          const relative = folder === "" ? name : `${folder}/${name}`;
          if (relative === "SKILL.md" || name === ".git" || name === "node_modules") continue;
          if (type === "Directory") pending.push(relative);
          else files.push(relative);
        }
      }
      return {
        files: files.toSorted().slice(0, MAX_LISTED_FILES),
        filesTruncated: files.length > MAX_LISTED_FILES,
      };
    });

    /** Skills of the same name that an agent loads from somewhere else, such as Claude's synced folder. */
    const ownCopies = Effect.fnUntraced(function* (names: ReadonlySet<string>) {
      const shared = yield* Effect.forEach([onDirectory, offDirectory], (directory) =>
        Effect.map(realPath(directory), (real) => comparable((real ?? directory) + path.sep)),
      );
      const found = new Map<string, SharedSkillAgentPath>();
      for (const provider of yield* providers.getProviders) {
        for (const skill of provider.skills) {
          if (skill.scope === "project") continue;
          if (!names.has(skill.name) && !names.has(path.basename(path.dirname(skill.path)))) {
            continue;
          }
          // Snapshots may predate the last switch; a removed link no longer resolves.
          const real = yield* realPath(skill.path);
          if (real === undefined) continue;
          if (shared.some((prefix) => comparable(real).startsWith(prefix))) continue;
          found.set(`${provider.driver} ${skill.path}`, {
            driver: provider.driver,
            path: skill.path,
          });
        }
      }
      return [...found.values()];
    });

    const describe = Effect.fnUntraced(function* (
      name: string,
      enabled: boolean,
      duplicate: string | undefined,
      source: SharedSkillSource | undefined,
    ) {
      const folder = path.join(enabled ? onDirectory : offDirectory, name);
      const contents = yield* Effect.result(fs.readFileString(path.join(folder, "SKILL.md")));
      const frontmatter = Result.isSuccess(contents)
        ? yield* frontmatterOf(contents.success)
        : undefined;
      const listed = yield* Effect.result(extraFiles(folder));
      const problem: SharedSkill["problem"] = Result.isFailure(contents)
        ? contents.failure.reason._tag === "NotFound"
          ? "missing-skill-md"
          : "unreadable"
        : Result.isFailure(listed)
          ? "unreadable"
          : frontmatter === undefined
            ? "invalid-frontmatter"
            : undefined;
      const links = yield* agentLinks(name).pipe(Effect.orElseSucceed(() => []));
      const names = new Set([name, ...(frontmatter?.name ? [frontmatter.name] : [])]);
      return {
        name,
        ...(frontmatter?.description ? { description: frontmatter.description } : {}),
        enabled,
        path: folder,
        ...(source ? { source } : {}),
        ...(Result.isSuccess(listed) ? listed.success : { files: [], filesTruncated: false }),
        ...(problem ? { problem } : {}),
        missingLinks: enabled
          ? links
              .filter((link) => link.state === "absent")
              .map(({ driver, path }) => ({ driver, path }))
          : [],
        conflicts: [
          ...(duplicate ? [duplicate] : []),
          ...links.filter((link) => link.state === "occupied").map((link) => link.path),
        ],
        ownCopies: enabled ? [] : yield* ownCopies(names),
      } satisfies SharedSkill;
    });

    const skillNames = (directory: string) =>
      fs.readDirectoryEntries(directory).pipe(
        Effect.map((entries) =>
          entries
            .filter(({ name, type }) => type !== "File" && !name.startsWith("."))
            .map(({ name }) => name),
        ),
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed<Array<string>>([]),
        ),
        Effect.result,
      );

    const list: Effect.Effect<SharedSkillList> = Effect.gen(function* () {
      const [on, off] = [yield* skillNames(onDirectory), yield* skillNames(offDirectory)];
      const onNames = Result.getOrElse(on, (): Array<string> => []);
      const offNames = Result.getOrElse(off, (): Array<string> => []);
      const source = yield* sources;
      const skills = yield* Effect.forEach(
        [...new Set([...onNames, ...offNames])].toSorted((a, b) => a.localeCompare(b)),
        (name) => {
          const enabled = onNames.includes(name);
          const duplicate =
            enabled && offNames.includes(name) ? path.join(offDirectory, name) : undefined;
          return describe(name, enabled, duplicate, source.get(name));
        },
        { concurrency: 8 },
      );
      return {
        skills,
        unreadableDirectories: [
          ...(Result.isFailure(on) ? [onDirectory] : []),
          ...(Result.isFailure(off) ? [offDirectory] : []),
        ],
      };
    });

    /** Client names are a direct child of the shared folders, never a path. */
    const checkName = (name: string) =>
      /^(?!\.)[^/\\:\0]+(?<![. ])$/.test(name)
        ? Effect.void
        : Effect.fail(new SharedSkillError({ reason: "invalid-name", skill: name }));

    const locate = Effect.fnUntraced(function* (name: string) {
      yield* checkName(name);
      for (const [directory, enabled] of [
        [onDirectory, true],
        [offDirectory, false],
      ] as const) {
        const folder = path.join(directory, name);
        if (yield* present(folder)) return { folder, enabled };
      }
      return yield* new SharedSkillError({ reason: "not-found", skill: name });
    });

    const announce = PubSub.publish(changes, undefined);
    // Probing agents takes seconds; the change is done, so nobody waits for it. The list goes out
    // again afterwards, because `ownCopies` comes from what the probes found.
    const announceAndReload = announce.pipe(
      Effect.andThen(Effect.forkIn(Effect.andThen(providers.reloadSkills, announce), scope)),
    );

    const failed =
      (name?: string) =>
      <A, R>(
        effect: Effect.Effect<
          A,
          SharedSkillError | PlatformError.PlatformError | ServerSettingsError,
          R
        >,
      ) =>
        effect.pipe(
          Effect.mapError((error) =>
            isSharedSkillError(error)
              ? error
              : new SharedSkillError({
                  reason: "failed",
                  ...(name === undefined ? {} : { skill: name }),
                  detail: error.message,
                }),
          ),
        );

    const readContent = Effect.fnUntraced(function* (name: string) {
      const { folder } = yield* locate(name);
      const file = path.join(folder, "SKILL.md");
      const bytes = yield* fs.readFile(file);
      const text = yield* Effect.try({
        // Saving writes the frontmatter back, so a file that is not UTF-8 is not editable.
        try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
        catch: () =>
          new SharedSkillError({
            reason: "failed",
            skill: name,
            detail: `${file} is not UTF-8 text.`,
          }),
      });
      const head = HEAD_PATTERN.exec(text)?.[0] ?? "";
      const frontmatter = yield* frontmatterOf(text);
      const source = (yield* sources).get(name);
      const revision = Hex.encode(yield* digest.digest(Digest.sha256, bytes));
      const content: SharedSkillContent = {
        name,
        ...(frontmatter?.description ? { description: frontmatter.description } : {}),
        path: file,
        instructions: text.slice(head.length),
        revision,
        ...(source ? { source } : {}),
      };
      return { content, head, eol: text.includes("\r\n") ? "\r\n" : "\n" };
    });

    const read = Effect.fn("SharedSkills.read")(
      function* (name: string) {
        return (yield* readContent(name)).content;
      },
      (effect, name) => failed(name)(effect),
    );

    const setEnabled = Effect.fn("SharedSkills.setEnabled")(
      function* (name: string, enabled: boolean) {
        yield* checkName(name);
        const from = path.join(enabled ? offDirectory : onDirectory, name);
        const to = path.join(enabled ? onDirectory : offDirectory, name);
        const moves = yield* present(from);
        const arrived = yield* present(to);
        if (!moves && !arrived)
          return yield* new SharedSkillError({ reason: "not-found", skill: name });
        if (moves) {
          const blocked = enabled
            ? (yield* agentLinks(name))
                .filter((link) => link.state === "occupied")
                .map((link) => link.path)
            : [];
          if (arrived || blocked.length > 0) {
            return yield* new SharedSkillError({
              reason: "conflict",
              skill: name,
              paths: [from, ...(arrived ? [to] : []), ...blocked],
            });
          }
        }
        // Links go before the folder leaves and come after it is back, so a failed step leaves
        // a skill that is on with missing links, which the list shows and repair fixes.
        yield* Effect.gen(function* () {
          if (moves && !enabled) yield* syncLinks(name, false);
          if (moves) {
            yield* fs.makeDirectory(path.dirname(to), { recursive: true });
            yield* fs.rename(from, to);
          }
          yield* syncLinks(name, enabled);
        }).pipe(Effect.ensuring(announceAndReload));
        return yield* list;
      },
      (effect, name) => lock.withPermit(failed(name)(effect)),
    );

    const repairLinks = Effect.gen(function* () {
      const off = Result.getOrElse(yield* skillNames(offDirectory), (): Array<string> => []);
      const on = Result.getOrElse(yield* skillNames(onDirectory), (): Array<string> => []);
      // One skill's failure must not leave the others unrepaired.
      const results = yield* Effect.forEach(new Set([...on, ...off]), (name) =>
        Effect.result(syncLinks(name, on.includes(name))),
      ).pipe(Effect.ensuring(announceAndReload));
      const failure = results.find(Result.isFailure);
      if (failure) return yield* failure.failure;
      return yield* list;
    }).pipe(failed(), lock.withPermit, Effect.withSpan("SharedSkills.repairLinks"));

    const create = Effect.fn("SharedSkills.create")(
      function* ({ name, description, instructions }: SharedSkillCreateInput) {
        if (!isValidSharedSkillName(name)) {
          return yield* new SharedSkillError({ reason: "invalid-name", skill: name });
        }
        const summary = description.trim();
        if (
          summary === "" ||
          summary.length > SHARED_SKILL_DESCRIPTION_MAX_LENGTH ||
          instructions.trim() === ""
        ) {
          return yield* new SharedSkillError({ reason: "invalid-input", skill: name });
        }
        const folder = path.join(onDirectory, name);
        const offFolder = path.join(offDirectory, name);
        for (const taken of [folder, offFolder]) {
          if (yield* present(taken)) {
            return yield* new SharedSkillError({
              reason: "already-exists",
              skill: name,
              paths: [taken],
            });
          }
        }
        const blocked = (yield* agentLinks(name)).filter((link) => link.state === "occupied");
        if (blocked.length > 0) {
          return yield* new SharedSkillError({
            reason: "conflict",
            skill: name,
            paths: [folder, ...blocked.map((link) => link.path)],
          });
        }
        const { stringify } = yield* Effect.promise(() => import("yaml"));
        const frontmatter = stringify({ name, description: summary }, { lineWidth: 0 });
        yield* writeFileStringAtomically({
          filePath: path.join(folder, "SKILL.md"),
          contents: `---\n${frontmatter}---\n\n${instructions}\n`,
        }).pipe(Effect.andThen(syncLinks(name, true)), Effect.ensuring(announceAndReload));
        return yield* list;
      },
      (effect, { name }) =>
        lock.withPermit(
          failed(name)(
            effect.pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            ),
          ),
        ),
    );

    const save = Effect.fn("SharedSkills.save")(
      function* ({ name, instructions, revision, overwrite }: SharedSkillSaveInput) {
        const current = yield* readContent(name);
        if (!overwrite && current.content.revision !== revision) {
          return yield* new SharedSkillError({ reason: "changed", skill: name });
        }
        const { head, eol } = current;
        const separator = head === "" || head.endsWith("\n") ? "" : eol;
        yield* writeFileStringAtomically({
          filePath: current.content.path,
          contents: head + separator + instructions.replace(/\r?\n/g, eol),
        }).pipe(Effect.ensuring(announce));
        return (yield* readContent(name)).content;
      },
      (effect, { name }) =>
        lock.withPermit(
          failed(name)(
            effect.pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            ),
          ),
        ),
    );

    const remove = Effect.fn("SharedSkills.delete")(
      function* (name: string) {
        const { folder } = yield* locate(name);
        // Removing a shared entry that is a link removes the link, never its target.
        yield* syncLinks(name, false).pipe(
          Effect.andThen(fs.remove(folder, { recursive: true })),
          Effect.ensuring(announceAndReload),
        );
        return yield* list;
      },
      (effect, name) => lock.withPermit(failed(name)(effect)),
    );

    return SharedSkills.of({
      subscribe: Stream.unwrap(
        // Subscribe before reading, so a change during the first read is not lost.
        Effect.map(PubSub.subscribe(changes), (subscription) =>
          Stream.concat(
            Stream.fromEffect(list),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list)),
          ),
        ),
      ),
      read,
      setEnabled,
      repairLinks,
      create,
      save,
      delete: remove,
    });
  }),
);
