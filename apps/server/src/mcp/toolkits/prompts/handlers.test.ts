import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, SavedPromptName, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ServerSettingsService } from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as SavedPromptsHandlers from "./handlers.ts";
import { SavedPromptsToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:prompt-tools");

const scope = (options?: {
  readonly client?: McpInvocationContext.McpInvocationScope["client"];
  readonly withoutThread?: boolean;
}): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:prompt-tools"),
  requestNamespace: "prompt-tools-session",
  thread: options?.withoutThread
    ? undefined
    : {
        threadId,
        providerSessionId: "prompt-tools-session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
  client: options?.client,
  capabilities: new Set(),
  issuedAt: 0,
});

const layerBase = Layer.mergeAll(
  McpToolAccessTestkit.liveThreadsLayer,
  ServerSettingsService.layerTest(),
);

it.effect(
  "agents save, update, and list saved prompts while refusing read-only or outside callers",
  () =>
    Effect.gen(function* () {
      const toolkit = yield* SavedPromptsToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(SavedPromptsHandlers.layer).pipe(
            Layer.provide(layerBase),
          ),
        ),
      );
      const call = <Name extends keyof typeof SavedPromptsToolkit.tools>(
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

      const draft = {
        name: SavedPromptName.make("pr-review"),
        title: "PR Review",
        description: "Inspect diffs for regressions.",
        body: "Review the changed files for edge cases and missing tests.",
      };

      expect(yield* call("t3_prompt_save", draft)).toMatchObject({
        created: true,
        prompt: { name: "pr-review", title: "PR Review" },
      });
      expect(
        yield* call("t3_prompt_save", { ...draft, body: "Focus on security and performance." }),
      ).toMatchObject({
        created: false,
        prompt: { name: "pr-review" },
      });

      expect(yield* call("t3_prompt_list", { query: "review" })).toMatchObject({
        prompts: [{ name: "pr-review", title: "PR Review" }],
      });

      expect(
        yield* call("t3_prompt_save", draft, scope({ client: { access: "read-only" } as never })),
      ).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "capability_denied" });

      expect(yield* call("t3_prompt_save", draft, scope({ withoutThread: true }))).toMatchObject({
        _tag: "OrchestratorMcpFailure",
      });
    }).pipe(Effect.provide(layerBase)),
);
