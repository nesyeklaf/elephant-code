// oxlint-disable-next-line effecttsgo/node-builtin-import -- the fixtures need junctions on Windows; Effect's symlink has no type argument.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as Settings from "../serverSettings.ts";
import * as SharedSkills from "./SharedSkills.ts";

/** The agents' skill folders: two Claude accounts and Antigravity. */
const AGENT_FOLDERS = [".claude/skills", ".claude-work/skills", ".gemini/config/skills"];
const SKILL = "---\nname: review\ndescription: Review the diff\n---\n\nRead it.\n";

/** A skill folder outside the home, like one an agent syncs itself. */
const makeOwnCopy = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.join(yield* fs.makeTempDirectoryScoped(), "review");
  const file = path.join(folder, "SKILL.md");
  yield* fs.makeDirectory(folder);
  yield* fs.writeFileString(file, SKILL);
  return file;
});

/** A throwaway home, so nothing here can reach real skill folders. */
const setup = Effect.fnUntraced(function* (providers: ReadonlyArray<ServerProvider> = []) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-skills-" }));
  const at = (file: string) => path.join(home, file);
  const write = (file: string, contents: string) =>
    fs
      .makeDirectory(path.dirname(at(file)), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(at(file), contents)));
  // Keeps a byte order mark, which `readFileString` drops.
  const read = (file: string) =>
    fs
      .readFile(at(file))
      .pipe(Effect.map((bytes) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)));
  const exists = (file: string) => fs.exists(at(file));
  const link = (target: string, from: string) =>
    fs
      .makeDirectory(path.dirname(at(from)), { recursive: true })
      .pipe(
        Effect.andThen(Effect.promise(() => NodeFSP.symlink(at(target), at(from), "junction"))),
      );
  /** Where a link points, relative to the home; undefined when it is not a link. */
  const linked = (file: string) =>
    fs.readLink(at(file)).pipe(
      Effect.map((target) => path.relative(home, target).replaceAll("\\", "/")),
      Effect.orElseSucceed(() => undefined),
    );
  for (const folder of [".claude", ".claude-work", ".gemini"]) yield* fs.makeDirectory(at(folder));
  const context = yield* Layer.build(
    SharedSkills.layer.pipe(
      Layer.provide(ProviderRegistryMock.layer(providers)),
      Layer.provide(
        Settings.layerTest({
          providerInstances: {
            [ProviderInstanceId.make("claude_work")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              config: { homePath: at(".claude-work") },
            },
          },
        }),
      ),
      Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
      Layer.provide(Layer.succeed(HostProcess.Environment, {})),
    ),
  );
  const skills = Context.get(context, SharedSkills.SharedSkills);
  const list = skills.subscribe.pipe(
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.orDie,
  );
  return { at, write, read, exists, link, linked, skills, list };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("SharedSkills", (it) => {
  it.effect("switches a skill off and on, keeping its files and every agent's link", () =>
    Effect.gen(function* () {
      const synced = yield* makeOwnCopy();
      const test = yield* setup([
        {
          driver: ProviderDriverKind.make("claudeAgent"),
          skills: [{ name: "review", path: synced, enabled: true }],
        } as unknown as ServerProvider,
      ]);
      yield* test.write(".agents/skills/review/SKILL.md", SKILL);
      yield* test.write(".agents/skills/review/scripts/run.sh", "echo");

      // A subscriber gets the current list, then the list after each change.
      const seen = yield* test.skills.subscribe.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      const [before] = (yield* test.list).skills;
      assert.deepStrictEqual(before?.files, ["scripts/run.sh"]);
      assert.equal(before?.description, "Review the diff");
      assert.equal(before?.missingLinks.length, AGENT_FOLDERS.length);
      const [repaired] = (yield* test.skills.repairLinks).skills;
      assert.deepStrictEqual(repaired?.missingLinks, []);
      assert.deepStrictEqual(
        (yield* Fiber.join(seen)).map((update) => update.skills.length),
        [1, 1],
      );

      const [off] = (yield* test.skills.setEnabled("review", false)).skills;
      assert.equal(off?.enabled, false);
      assert.deepStrictEqual(off?.ownCopies, [
        { driver: ProviderDriverKind.make("claudeAgent"), path: synced },
      ]);
      assert.equal(yield* test.read(".agents/skills-off/review/scripts/run.sh"), "echo");
      assert.isFalse(yield* test.exists(".agents/skills/review"));
      for (const folder of AGENT_FOLDERS) {
        assert.isFalse(yield* test.exists(`${folder}/review`));
        assert.isUndefined(yield* test.linked(`${folder}/review`));
      }

      yield* test.skills.setEnabled("review", true);
      assert.equal(yield* test.read(".agents/skills/review/SKILL.md"), SKILL);
      for (const folder of AGENT_FOLDERS) {
        assert.equal(yield* test.linked(`${folder}/review`), ".agents/skills/review");
      }
    }),
  );

  it.effect("changes nothing when another folder or link holds the name", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      yield* test.write(".agents/skills-off/review/SKILL.md", SKILL);
      yield* test.write(".claude/skills/review/SKILL.md", "mine");
      yield* test.write("elsewhere/SKILL.md", "theirs");
      yield* test.link("elsewhere", ".claude-work/skills/review");

      const error = yield* Effect.flip(test.skills.setEnabled("review", true));
      assert.equal(error.reason, "conflict");
      assert.deepStrictEqual(error.paths, [
        test.at(".agents/skills-off/review"),
        test.at(".claude/skills/review"),
        test.at(".claude-work/skills/review"),
      ]);
      assert.isTrue(yield* test.exists(".agents/skills-off/review/SKILL.md"));
      assert.isFalse(yield* test.exists(".agents/skills/review"));
      assert.isFalse(yield* test.exists(".gemini/config/skills/review"));

      // A second copy blocks switching in either direction, and neither copy is replaced.
      yield* test.write(".agents/skills/review/SKILL.md", "newer");
      for (const enabled of [true, false]) {
        const blocked = yield* Effect.flip(test.skills.setEnabled("review", enabled));
        assert.equal(blocked.reason, "conflict");
      }
      assert.equal(yield* test.read(".agents/skills-off/review/SKILL.md"), SKILL);
      assert.equal(yield* test.read(".agents/skills/review/SKILL.md"), "newer");

      // Repair links what is free and leaves the foreign link and the real folder alone.
      const [skill] = (yield* test.skills.repairLinks).skills;
      assert.equal(skill?.conflicts.length, 3);
      assert.equal(yield* test.linked(".gemini/config/skills/review"), ".agents/skills/review");
      assert.equal(yield* test.linked(".claude-work/skills/review"), "elsewhere");
      assert.equal(yield* test.read(".claude/skills/review/SKILL.md"), "mine");

      const create = yield* Effect.flip(
        test.skills.create({ name: "review", description: "d", instructions: "i" }),
      );
      assert.equal(create.reason, "already-exists");
      for (const name of ["../../elsewhere", "..", "a/b", "a\\b", ""]) {
        assert.equal((yield* Effect.flip(test.skills.delete(name))).reason, "invalid-name");
      }
      assert.isTrue(yield* test.exists("elsewhere/SKILL.md"));
    }),
  );

  it.effect("edits the instructions only, and deletes a linked skill without its target", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const head =
        "\uFEFF---\r\nname: review\r\n# kept\r\ndescription: 'Review: all'\r\n---\r\n\r\n";
      yield* test.write("repo/review/SKILL.md", `${head}Old.\r\n`);
      yield* test.link("repo/review", ".agents/skills/review");

      const opened = yield* test.skills.read("review");
      assert.equal(opened.instructions, "Old.\r\n");
      const saved = yield* test.skills.save({
        name: "review",
        instructions: "New.\n",
        revision: opened.revision,
      });
      assert.equal(yield* test.read("repo/review/SKILL.md"), `${head}New.\r\n`);
      const stale = { name: "review", instructions: "Mine.\n", revision: opened.revision };
      assert.equal((yield* Effect.flip(test.skills.save(stale))).reason, "changed");
      assert.equal((yield* test.skills.read("review")).revision, saved.revision);
      yield* test.skills.save({ ...stale, overwrite: true });
      assert.equal(yield* test.read("repo/review/SKILL.md"), `${head}Mine.\r\n`);

      yield* test.skills.create({
        name: "plain",
        description: 'Says: "hi"',
        instructions: "Do it.",
      });
      assert.equal((yield* test.skills.read("plain")).description, 'Says: "hi"');
      assert.equal(yield* test.linked(".claude/skills/plain"), ".agents/skills/plain");

      yield* test.skills.repairLinks;
      const after = yield* test.skills.delete("review");
      assert.deepStrictEqual(
        after.skills.map((skill) => skill.name),
        ["plain"],
      );
      assert.isUndefined(yield* test.linked(".claude/skills/review"));
      assert.isUndefined(yield* test.linked(".agents/skills/review"));
      assert.equal(yield* test.read("repo/review/SKILL.md"), `${head}Mine.\r\n`);
    }),
  );
});
