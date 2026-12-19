import { assert, describe, it, vi } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EventId,
  type KnowledgeItem,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { KnowledgeDistillationOperation } from "@t3tools/provider-core/server/textGeneration";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as KnowledgeDistiller from "./KnowledgeDistiller.ts";
import { KnowledgeStore, knowledgeItemIdFor } from "./KnowledgeStore.ts";

const projectId = ProjectId.make("project:knowledge-distiller");
const threadId = ThreadId.make("thread:knowledge-distiller");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in knowledge distiller tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const operation = (
  overrides: Partial<KnowledgeDistillationOperation> & Pick<KnowledgeDistillationOperation, "slug">,
): KnowledgeDistillationOperation => ({
  action: "create",
  scope: "project",
  title: "Title",
  summary: "Summary",
  content: "Content",
  ...overrides,
});

const existingItem = (slug: string, flags: { pinned?: boolean; archived?: boolean } = {}) =>
  ({
    id: knowledgeItemIdFor({ scope: "project", projectId, slug }),
    slug,
    scope: "project",
    projectId,
    title: slug,
    summary: slug,
    pinned: flags.pinned ?? false,
    archived: flags.archived ?? false,
  }) as unknown as KnowledgeItem;

describe("planKnowledgeWrites", () => {
  it("merges into existing items and leaves the user's pinned and archived items alone", () => {
    const existing = new Map(
      [
        existingItem("shown"),
        existingItem("unseen"),
        existingItem("pinned", { pinned: true }),
        existingItem("archived", { archived: true }),
      ].map((item) => [item.id as string, item]),
    );
    const writes = KnowledgeDistiller.planKnowledgeWrites({
      operations: [
        operation({ slug: "new-topic" }),
        operation({ slug: "Shown", action: "update" }),
        operation({ slug: "unseen", action: "update" }),
        operation({ slug: "pinned", action: "update" }),
        operation({ slug: "archived", action: "update" }),
        operation({ slug: "skipped", action: "skip" }),
        operation({ slug: "empty", content: "  " }),
        operation({ slug: "not a slug!" }),
        operation({ slug: "new-topic", content: "A second write to the same file" }),
      ],
      projectId,
      threadId,
      threadTitle: "Fix the release",
      existing,
      shownContent: new Set([
        `${knowledgeItemIdFor({ scope: "project", projectId, slug: "shown" })}/`,
      ]),
    });
    assert.deepEqual(
      writes.map((write) => [write.input.slug, write.mode]),
      [
        ["new-topic", "replace"],
        ["shown", "replace"],
        ["unseen", "append"],
      ],
    );
    assert.equal(writes[0]?.input.content, "Content");
    assert.equal(writes[0]?.input.sourceThreadId, threadId);
    assert.equal(writes[2]?.appendHeading, '## From "Fix the release"');
  });
});

function makeHarness(operations: ReadonlyArray<KnowledgeDistillationOperation>) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const distillKnowledge = vi.fn<TextGeneration.TextGeneration["Service"]["distillKnowledge"]>(() =>
    Effect.succeed({ operations }),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "knowledge-distiller" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false, textGeneration: { distillKnowledge } },
  );
  const layer = KnowledgeDistiller.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerOrchestrator,
        ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
        EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
        ProviderRegistry.layerEmpty,
        ServerSettingsService.layerTest(),
        layerDatabase,
      ),
    ),
  );
  return { layer, distillKnowledge };
}

/** Records a completed run with one exchange, as a provider turn would. */
const recordRun = (ordinal: number, user: string, assistant: string) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const runId = RunId.make(`${threadId}:run:${ordinal}`);
    const providerThreadId = ProviderThreadId.make(`${threadId}:provider`);
    const message = (role: "user" | "assistant", text: string) => ({
      id: EventId.make(`${runId}:${role}`),
      type: "message.updated" as const,
      threadId,
      runId,
      occurredAt: now,
      payload: {
        id: MessageId.make(`${runId}:${role}`),
        threadId,
        runId,
        nodeId: null,
        role,
        text,
        attachments: [],
        streaming: false,
        createdBy: "user" as const,
        creationSource: "web" as const,
        createdAt: now,
        updatedAt: now,
      },
    });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${runId}:created`),
          type: "run.created",
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId,
            ordinal,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`${runId}:user`),
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
        message("user", user),
        message("assistant", assistant),
      ],
    });
  });

describe("KnowledgeDistiller", () => {
  it.effect("distills a thread's runs into the knowledge base and queues idle work once", () =>
    Effect.gen(function* () {
      const harness = makeHarness([
        operation({
          slug: "release-build",
          title: "Release build",
          summary: "How to build Elephant",
          content: "Run vp run build:elephant from a clean checkout.",
        }),
        operation({ slug: "ignored", action: "skip" }),
      ]);
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const distiller = yield* KnowledgeDistiller.KnowledgeDistiller;
        const store = yield* KnowledgeStore;
        yield* threads.dispatch({
          type: "thread.create",
          commandId: CommandId.make("knowledge-distiller:create"),
          threadId,
          projectId,
          title: "Package Elephant",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        assert.isNull(yield* distiller.planIdle(threadId));

        yield* recordRun(1, "How do I build Elephant?", "Run vp run build:elephant.");
        yield* recordRun(2, "It failed on a dirty tree", "It needs a clean checkout.");
        assert.deepEqual(yield* distiller.planIdle(threadId), {
          throughRunOrdinal: 2,
          newRuns: 2,
        });

        yield* distiller.enqueue({ threadId, throughRunOrdinal: 2, trigger: "idle" });
        yield* distiller.enqueue({ threadId, throughRunOrdinal: 2, trigger: "idle" });
        assert.deepEqual(yield* distiller.planIdle(threadId), {
          throughRunOrdinal: 2,
          newRuns: 0,
        });

        yield* distiller.execute({ threadId, throughRunOrdinal: 2, trigger: "idle" });
        const input = harness.distillKnowledge.mock.calls[0]?.[0];
        assert.equal(input?.threadTitle, "Package Elephant");
        assert.include(input?.turnsSummary, "[user]\nHow do I build Elephant?");
        assert.include(input?.turnsSummary, "[assistant]\nIt needs a clean checkout.");

        const items = yield* store.list({ projectId });
        assert.deepEqual(
          items.map((item) => [item.slug, item.sourceThreadIds]),
          [["release-build", [threadId]]],
        );
        const read = yield* store.read({ knowledgeId: items[0]!.id });
        assert.include(read.content, "clean checkout");

        assert.deepEqual(yield* distiller.distillNow(threadId), { queued: true });
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
