import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import desktop from "../apps/desktop/package.json" with { type: "json" };
import server from "../apps/server/package.json" with { type: "json" };
import { gitLines } from "./check-changed.ts";
import { selectDesktopRuntimeExternalDependencies } from "./lib/desktop-external-packages.ts";
import { selectCliRuntimeExternalDependencies } from "./lib/cli-external-packages.ts";

const decodeVersion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

class ElephantBuildError extends Schema.TaggedError<ElephantBuildError>()("ElephantBuildError", {
  message: Schema.String,
}) {}

const sourceCommit = Effect.fn("elephant.sourceCommit")(function* (root: string) {
  const [missing] = yield* gitLines(root, ["rev-list", "--count", "HEAD..refs/heads/main"]);
  if (missing !== "0") {
    return yield* new ElephantBuildError({
      message: "Build from local Elephant main or a branch that includes it.",
    });
  }
  const changes = yield* gitLines(root, [
    "-c",
    "core.longpaths=true",
    "status",
    "--porcelain",
    "--untracked-files=normal",
  ]);
  if (changes.length > 0) {
    return yield* new ElephantBuildError({
      message: "Elephant requires a clean checkout. Check git status.",
    });
  }
  const [commit] = yield* gitLines(root, ["rev-parse", "--verify", "HEAD"]);
  if (!commit) return yield* new ElephantBuildError({ message: "Missing Elephant commit." });
  return commit;
});

const run = Effect.fn("elephant.run")(function* (cwd: string, command: string, args: string[]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const resolved = yield* resolveSpawnCommand(command, args);
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make(resolved.command, resolved.args, {
      cwd,
      shell: resolved.shell,
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  if (exitCode !== 0) {
    return yield* new ElephantBuildError({
      message: `${command} ${args.join(" ")} exited with ${exitCode}.`,
    });
  }
});

// Check runtime identifiers in the shipped code, not source maps or translations.
const checkBundles = Effect.fn("elephant.checkBundles")(function* (
  directory: string,
  extension: string,
  required: Record<string, string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const missing = new Map(Object.entries(required));
  for (const file of yield* fs.readDirectory(directory)) {
    if (!file.endsWith(extension)) continue;
    const bundle = yield* fs.readFileString(path.join(directory, file));
    for (const [feature, marker] of missing) {
      if (bundle.includes(marker)) missing.delete(feature);
    }
    if (missing.size === 0) return;
  }
  return yield* new ElephantBuildError({
    message: `Missing Elephant features in ${directory}: ${[...missing.keys()].join(", ")}.`,
  });
});

export const stageElephant = Effect.fn("stageElephant")(function* (input: { outputDir: string }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if ((yield* HostProcess.Platform) !== "win32") {
    return yield* new ElephantBuildError({
      message: "Build the Elephant Windows package on Windows.",
    });
  }
  const root = path.resolve(import.meta.dirname, "..");
  const commit = yield* sourceCommit(root);
  const target = path.resolve(
    input.outputDir || path.join(root, "release", "elephant-" + commit.slice(0, 12)),
  );
  if (yield* fs.exists(target)) {
    return yield* new ElephantBuildError({
      message: `Refusing to overwrite ${target}. Pass --output-dir with a new path.`,
    });
  }
  yield* run(root, "vp", ["run", "--filter", "@t3tools/desktop", "ensure:electron"]);
  yield* run(root, "vp", ["run", "--no-cache", "build:desktop"]);

  const parent = path.dirname(target);
  yield* fs.makeDirectory(parent, { recursive: true });
  const scratch = yield* fs.makeTempDirectoryScoped({ directory: parent, prefix: ".elephant-" });
  const dest = path.join(scratch, "package");
  const app = path.join(dest, "resources/app");
  const dependencies: Record<string, string> = {};
  for (const [owner, packages] of [
    ["desktop", selectDesktopRuntimeExternalDependencies(desktop.dependencies)],
    ["server", selectCliRuntimeExternalDependencies(server.dependencies)],
  ] as const) {
    for (const name of Object.keys(packages)) {
      const file = path.join(root, "apps", owner, "node_modules", name, "package.json");
      dependencies[name] = (yield* decodeVersion(yield* fs.readFileString(file))).version;
    }
  }

  yield* fs.makeDirectory(dest);
  yield* fs.copy(
    yield* fs.realPath(path.join(root, "apps/desktop/node_modules/electron/dist")),
    dest,
  );
  yield* fs.remove(path.join(dest, "resources/default_app.asar"));
  yield* fs.rename(path.join(dest, "electron.exe"), path.join(dest, "T3 Code Elephant.exe"));
  yield* fs.makeDirectory(app);
  for (const dir of ["apps/desktop/dist-electron", "apps/server/dist"]) {
    yield* fs.copy(path.join(root, dir), path.join(app, dir));
  }
  yield* fs.copyFile(path.join(root, "apps/desktop/elephant.cjs"), path.join(app, "elephant.cjs"));
  yield* fs.writeFileString(
    path.join(app, "package.json"),
    yield* Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown))({
      name: "t3-code-elephant",
      productName: "T3 Code Elephant",
      version: desktop.version + "-elephant",
      elephantCommit: commit,
      main: "elephant.cjs",
      dependencies,
    }),
  );
  const serverDist = path.join(app, "apps/server/dist");
  yield* fs.access(path.join(serverDist, "bin.mjs"));
  yield* fs.access(path.join(serverDist, "client/index.html"));
  yield* fs.access(path.join(app, "apps/desktop/dist-electron/boot.cjs"));
  yield* checkBundles(app, ".cjs", {
    profile: ".t3-elephant",
    updater: "T3CODE_DISABLE_AUTO_UPDATE",
  });
  yield* checkBundles(path.join(app, "apps/desktop/dist-electron"), ".cjs", {
    desktop: "T3 Code Elephant",
  });
  yield* checkBundles(serverDist, ".mjs", {
    Astra: "t3_voice",
    "Astra task routing": "/api/voice/request",
    "Astra agent launch": "voice_task",
    "Pi reload": "t3-reload-resources",
    "Pi todo": "piTodoSteps",
    "Pi Brain": "pi-brain-extension.ts",
    "Pi Brain bundle": "artifact_write",
    "Knowledge store": "t3/knowledge/KnowledgeStore",
    "Thread artifacts": "t3/orchestration-v2/ThreadArtifactService",
    "Antigravity artifacts": "artifact:antigravity:",
    "ChatGPT dictation": "chatgpt.com/backend-api/transcribe",
    "Antigravity settings": "GEMINI_HOME path",
  });
  yield* checkBundles(path.join(serverDist, "client/assets"), ".js", {
    Astra: "delegation.context.append",
    "Astra project context": "session.context.append",
    "Astra task routing": "/api/voice/request",
    "Pi reload": "action:reload-pi",
    "Knowledge manager": "action:knowledge",
    "Knowledge settings": "/settings/knowledge",
    "Thread artifact card": "thread-artifact-card",
    "Artifact review": "artifact-review-bar",
    Zeitbaum: "t3-zeitbaum/day.json",
    "sidebar tags": "t3code:sidebar:tags",
    "sidebar views": "boring-sidebar",
  });
  // This standalone npm package is outside the pnpm workspace's dependency graph.
  yield* fs.copyFile(
    path.join(root, "packaging/elephant/package-lock.json"),
    path.join(app, "package-lock.json"),
  );
  yield* run(app, "npm", ["ci", "--omit=dev", "--no-audit", "--no-fund", "--prefer-offline"]);
  if ((yield* sourceCommit(root)) !== commit) {
    return yield* new ElephantBuildError({ message: "Elephant source changed during the build." });
  }
  yield* fs.rename(dest, target);
  yield* Effect.log(`Built Elephant ${commit} in ${target}`);
}, Effect.scoped);

if (import.meta.main) {
  const command = Command.make(
    "build-elephant",
    {
      outputDir: Flag.String("output-dir").pipe(
        Flag.withDescription(
          "New folder outside the checkout or under release/ (default: release/elephant-<commit>).",
        ),
        Flag.withDefault(""),
      ),
    },
    stageElephant,
  );
  Command.run(command, { version: desktop.version }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
