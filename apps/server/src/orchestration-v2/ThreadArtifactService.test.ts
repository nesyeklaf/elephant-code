import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ThreadArtifact,
  ThreadArtifactId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadArtifactService from "./ThreadArtifactService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const threadId = ThreadId.make("thread:artifacts");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in artifact tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layer = ThreadArtifactService.layer.pipe(
  Layer.provideMerge(
    ProviderReplayHarness.layerWithRegistry(
      { name: "thread-artifacts" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { runEffectWorker: false },
    ),
  ),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const writeArtifact = (name: string, status: ThreadArtifact["status"]) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const artifact: ThreadArtifact = {
      id: ThreadArtifactId.make(`artifact:${name}`),
      threadId,
      runId: null,
      provider: adapter.driver,
      name: `${name}.md`,
      kind: "plan",
      title: name,
      summary: `The ${name} artifact`,
      hostPath: `/brain/session/${name}.md`,
      userFacing: true,
      requestFeedback: true,
      status,
      revision: 1,
      createdAt: DateTime.formatIso(now),
      updatedAt: DateTime.formatIso(now),
    };
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make(`event:${artifact.id}`),
          type: "artifact.updated",
          threadId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: artifact,
        },
      ],
    });
    return artifact;
  });

describe("ThreadArtifactService", () => {
  it.effect("lists a thread's artifacts and approves only live ones", () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const artifacts = yield* ThreadArtifactService.ThreadArtifactService;
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("thread-artifacts:create"),
        threadId,
        projectId: ProjectId.make("project:artifacts"),
        title: "Artifacts",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      assert.deepEqual(yield* artifacts.list(threadId), []);

      const plan = yield* writeArtifact("plan", "active");
      const discarded = yield* writeArtifact("discarded", "superseded");
      assert.sameMembers(
        (yield* artifacts.list(threadId)).map((artifact) => artifact.id),
        [plan.id, discarded.id],
      );

      const approved = yield* artifacts.approve({ threadId, artifactId: plan.id });
      assert.equal(approved.status, "approved");
      const listed = (yield* artifacts.list(threadId)).find((artifact) => artifact.id === plan.id);
      assert.equal(listed?.status, "approved");
      assert.deepEqual(yield* artifacts.approve({ threadId, artifactId: plan.id }), listed);

      const rolledBack = yield* Effect.flip(
        artifacts.approve({ threadId, artifactId: discarded.id }),
      );
      assert.equal(rolledBack.message, "The artifact was discarded by a rollback.");
      const missing = yield* Effect.flip(
        artifacts.approve({ threadId, artifactId: ThreadArtifactId.make("artifact:missing") }),
      );
      assert.equal(missing.message, "The artifact does not exist in this thread.");
    }).pipe(Effect.provide(layer)),
  );
});
