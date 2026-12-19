import { KnowledgeItemId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as KnowledgeStore from "./KnowledgeStore.ts";

const layer = KnowledgeStore.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-knowledge-test-" })),
  Layer.provideMerge(ServerSettingsService.layerTest()),
  Layer.provideMerge(NodeServices.layer),
);

const projectId = ProjectId.make("project-1");

it.layer(layer)("KnowledgeStore", (it) => {
  it.effect("writes, finds, archives and deletes an item", () =>
    Effect.gen(function* () {
      const store = yield* KnowledgeStore.KnowledgeStore;
      const item = yield* store.write({
        scope: "project",
        projectId,
        slug: "release-process",
        title: "Release process",
        summary: "How Elephant builds are packaged",
        content: "Run vp run build:elephant from a clean checkout.",
        sourceThreadId: ThreadId.make("thread-1"),
      });
      expect(item.id).toBe("project:project-1:release-process");
      expect(item.artifactFiles.map((file) => file.name)).toEqual(["overview.md"]);

      const read = yield* store.read({ knowledgeId: item.id });
      expect(read.content).toContain("build:elephant");

      const found = yield* store.search({ query: "clean checkout", projectId });
      expect(found.map((entry) => entry.id)).toEqual([item.id]);
      expect(yield* store.search({ query: "vp", projectId })).toHaveLength(1);
      expect(yield* store.search({ query: "nonexistent" })).toHaveLength(0);

      yield* store.updateMeta({ knowledgeId: item.id, archived: true });
      expect(yield* store.list({ projectId })).toHaveLength(0);
      expect(yield* store.list({ projectId, includeArchived: true })).toHaveLength(1);

      expect(yield* store.delete(item.id)).toBe(true);
      expect(yield* store.list({ includeArchived: true })).toHaveLength(0);
      const missing = yield* Effect.flip(store.read({ knowledgeId: item.id }));
      expect(missing.message).toBe("Unknown knowledge item.");
    }),
  );

  it.effect("indexes items an agent wrote straight to disk", () =>
    Effect.gen(function* () {
      const store = yield* KnowledgeStore.KnowledgeStore;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { knowledgeDir } = yield* ServerConfig.ServerConfig;
      const itemDir = path.join(knowledgeDir, "global", "windows-paths");
      yield* fs.makeDirectory(path.join(itemDir, "artifacts"), { recursive: true });
      yield* fs.writeFileString(path.join(itemDir, "artifacts", "overview.md"), "Drive letters");
      yield* fs.writeFileString(
        path.join(itemDir, "metadata.json"),
        JSON.stringify({
          title: "Windows paths",
          summary: "Normalize /C:/ prefixes",
          artifactFiles: [
            { name: "overview.md", relativePath: "artifacts/overview.md", updatedAt: "2026-01-01" },
            {
              name: "nested/skip.md",
              relativePath: "artifacts/nested/skip.md",
              updatedAt: "2026-01-01",
            },
          ],
          updatedAt: "2026-01-01T00:00:00.000Z",
        }),
      );

      const [item] = yield* store.search({ query: "drive letters" });
      expect(item?.id).toBe("global:windows-paths");
      expect(item?.artifactFiles.map((file) => file.name)).toEqual(["overview.md"]);
      expect(
        yield* store.resolveArtifactPath(
          KnowledgeItemId.make("global:windows-paths"),
          "overview.md",
        ),
      ).toBe(path.join(itemDir, "artifacts", "overview.md"));
      expect(
        yield* store.resolveArtifactPath(KnowledgeItemId.make("global:../escape"), "overview.md"),
      ).toBeUndefined();

      yield* fs.remove(itemDir, { recursive: true });
      expect(yield* store.list({})).toHaveLength(0);
    }),
  );
});
