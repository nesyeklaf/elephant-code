import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as KnowledgeStore from "../../../knowledge/KnowledgeStore.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as KnowledgeHandlers from "./handlers.ts";
import { KnowledgeToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:knowledge-tools");
// The project liveThreadShell gives every caller thread.
const projectId = ProjectId.make("project:mcp-test");
const releaseBuildId = KnowledgeStore.knowledgeItemIdFor({
  scope: "project",
  projectId,
  slug: "release-build",
});

const scope = (
  client?: McpInvocationContext.McpInvocationScope["client"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:knowledge-tools"),
  requestNamespace: "knowledge-tools-session",
  thread: {
    threadId,
    providerSessionId: "knowledge-tools-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client,
  capabilities: new Set(),
  issuedAt: 0,
});

const layerBase = Layer.mergeAll(
  McpToolAccessTestkit.liveThreadsLayer,
  KnowledgeStore.layer.pipe(
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-knowledge-tools-" })),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(NodeServices.layer),
  ),
);

it.effect("agents save, find and read their project's knowledge and global knowledge", () =>
  Effect.gen(function* () {
    const store = yield* KnowledgeStore.KnowledgeStore;
    const toolkit = yield* KnowledgeToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(KnowledgeHandlers.layer).pipe(Layer.provide(layerBase)),
      ),
    );
    const call = <Name extends keyof typeof KnowledgeToolkit.tools>(
      name: Name,
      params: Parameters<typeof toolkit.handle<Name>>[1],
      invocation = scope(),
    ) =>
      toolkit.handle(name, params).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((parts) => parts.at(-1)?.result),
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      );

    const note = {
      slug: "release-build",
      title: "Release build",
      summary: "How Elephant is packaged.",
      content: "Run vp run build:elephant from a clean checkout.",
    };
    expect(yield* call("t3_knowledge_write", note)).toMatchObject({
      created: true,
      item: { id: releaseBuildId, scope: "project", files: ["overview.md"] },
    });
    expect(
      yield* call("t3_knowledge_write", { ...note, content: "Run it on Windows." }),
    ).toMatchObject({ created: false });
    expect(
      yield* call("t3_knowledge_write", {
        ...note,
        scope: "global",
        slug: "windows-shell",
        title: "Windows shell",
        content: "Use Git Bash paths like /c/projects.",
      }),
    ).toMatchObject({ created: true, item: { id: "global:windows-shell" } });
    yield* store.write({
      scope: "project",
      projectId: ProjectId.make("project:other"),
      slug: "release-build",
      title: "Another project's build",
      summary: "Not for this thread.",
      content: "Other build steps.",
    });

    const found = yield* call("t3_knowledge_search", { query: "build" });
    expect(found).toMatchObject({ items: [{ id: releaseBuildId }] });
    expect(yield* call("t3_knowledge_read", { slug: "release-build" })).toMatchObject({
      fileName: "overview.md",
      content: "Run it on Windows.",
    });
    expect(yield* call("t3_knowledge_read", { slug: "windows-shell" })).toMatchObject({
      item: { scope: "global" },
    });
    expect(
      yield* call("t3_knowledge_read", {
        knowledgeId: KnowledgeStore.knowledgeItemIdFor({
          scope: "project",
          projectId: ProjectId.make("project:other"),
          slug: "release-build",
        }),
      }),
    ).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "invalid_request" });

    expect(
      yield* call("t3_knowledge_write", note, scope({ access: "read-only" } as never)),
    ).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "capability_denied" });
  }).pipe(Effect.provide(layerBase)),
);
