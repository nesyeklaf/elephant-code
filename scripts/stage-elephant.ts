import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";

import desktop from "../apps/desktop/package.json" with { type: "json" };
import server from "../apps/server/package.json" with { type: "json" };
import { selectDesktopRuntimeExternalDependencies } from "./lib/desktop-external-packages.ts";
import { selectCliRuntimeExternalDependencies } from "./lib/cli-external-packages.ts";

const decodeVersion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

export const stageElephant = Effect.fn("stageElephant")(function* (input: { outputDir: string }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const dest = path.resolve(input.outputDir);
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

  // Never update a running installation in place.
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
      main: "elephant.cjs",
      dependencies,
    }),
  );
});

if (import.meta.main) {
  const command = Command.make(
    "stage-elephant",
    { outputDir: Flag.String("output-dir") },
    stageElephant,
  );
  Command.run(command, { version: desktop.version }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
