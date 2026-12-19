import {
  CommandId,
  isDelegatedAppThread,
  KnowledgeError,
  KnowledgeWriteInput,
  type KnowledgeDistillNowResult,
  type KnowledgeItem,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type ThreadArtifact,
  type ThreadId,
} from "@t3tools/contracts";
import type { KnowledgeDistillationOperation } from "@t3tools/provider-core/server/textGeneration";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveKnowledgeModelSelection } from "@t3tools/shared/serverSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { knowledgeIndexLine, knowledgeItemIdFor, KnowledgeStore } from "./KnowledgeStore.ts";

export type KnowledgeDistillTrigger = "idle" | "manual";

export interface KnowledgeDistillRequest {
  readonly threadId: ThreadId;
  /** The ordinal of the latest completed run the distillation covers. */
  readonly throughRunOrdinal: number;
  readonly trigger: KnowledgeDistillTrigger;
}

export interface KnowledgeDistillPlan {
  readonly throughRunOrdinal: number;
  /** Completed runs after the last distillation, through `throughRunOrdinal`. */
  readonly newRuns: number;
}

export interface KnowledgeDistillerShape {
  /** Queues a distillation of the thread's recent runs; false when knowledge is off or the thread has none. */
  readonly distillNow: (
    threadId: ThreadId,
  ) => Effect.Effect<KnowledgeDistillNowResult, KnowledgeError>;
  /**
   * What an idle distillation would cover, or null when the thread cannot be distilled: knowledge
   * or auto distillation is off, the thread is gone, delegated or a side chat, or has no run.
   */
  readonly planIdle: (
    threadId: ThreadId,
  ) => Effect.Effect<KnowledgeDistillPlan | null, KnowledgeError>;
  readonly enqueue: (request: KnowledgeDistillRequest) => Effect.Effect<void, KnowledgeError>;
  /** Runs one queued distillation; the knowledge outbox lane calls it. */
  readonly execute: (request: KnowledgeDistillRequest) => Effect.Effect<void, KnowledgeError>;
}

export class KnowledgeDistiller extends Context.Service<
  KnowledgeDistiller,
  KnowledgeDistillerShape
>()("t3/knowledge/KnowledgeDistiller") {}

// A manual distillation without new runs re-reads this many recent ones.
const MANUAL_RUN_WINDOW = 10;
const MAX_RUNS_PER_DISTILLATION = 30;
const TURNS_MAX_CHARS = 40_000;
const MESSAGE_MAX_CHARS = 6_000;
const ARTIFACT_BODY_MAX_CHARS = 4_000;
const ARTIFACTS_MAX_CHARS = 12_000;
const INDEX_MAX_ITEMS = 200;
const RELATED_ITEMS_WITH_CONTENT = 6;
const RELATED_ITEM_MAX_CHARS = 3_000;

const decodeWriteInput = Schema.decodeUnknownOption(KnowledgeWriteInput);
const isKnowledgeError = Schema.is(KnowledgeError);

const clip = (text: string, maxChars: number) =>
  text.length <= maxChars
    ? text
    : `${text.slice(0, maxChars)}\n[... ${text.length - maxChars} characters cut]`;

/** The thread's runs as role-tagged messages, newest kept when they exceed the budget. */
export const formatDistillationTurns = (
  messages: ReadonlyArray<Pick<OrchestrationV2ConversationMessage, "role" | "text">>,
): string => {
  const blocks = messages
    .map((message) => `[${message.role}]\n${clip(message.text.trim(), MESSAGE_MAX_CHARS)}`)
    .filter((block) => block.trim().length > 0);
  const kept: Array<string> = [];
  let length = 0;
  for (const block of blocks.toReversed()) {
    if (length + block.length > TURNS_MAX_CHARS && kept.length > 0) break;
    kept.push(block);
    length += block.length + 2;
  }
  return kept.toReversed().join("\n\n");
};

/**
 * Merge-first: an update keeps an item's flags and history, and an update whose current content
 * the model never saw appends instead of replacing it. Pinned and archived items are the user's
 * call, so the distiller leaves them alone.
 */
export const planKnowledgeWrites = (input: {
  readonly operations: ReadonlyArray<KnowledgeDistillationOperation>;
  readonly projectId: OrchestrationV2AppThread["projectId"];
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly existing: ReadonlyMap<string, KnowledgeItem>;
  /** Keys `<id>/<fileName or "">` of the files whose content the model saw. */
  readonly shownContent: ReadonlySet<string>;
}): ReadonlyArray<KnowledgeWrite> => {
  const writes: Array<KnowledgeWrite> = [];
  const seen = new Set<string>();
  for (const operation of input.operations) {
    if (operation.action === "skip") continue;
    const content = operation.content.trim();
    if (content.length === 0) continue;
    const slug = operation.slug.trim().toLowerCase();
    const id = knowledgeItemIdFor({ scope: operation.scope, projectId: input.projectId, slug });
    const fileKey = `${id}/${operation.fileName ?? ""}`;
    if (seen.has(fileKey)) continue;
    const current = input.existing.get(id);
    if (current?.pinned === true || current?.archived === true) continue;
    const decoded = decodeWriteInput({
      scope: operation.scope,
      ...(operation.scope === "project" ? { projectId: input.projectId } : {}),
      slug,
      title: operation.title.trim().slice(0, 200),
      summary: operation.summary.trim().slice(0, 2000),
      ...(operation.fileName ? { fileName: operation.fileName } : {}),
      content,
      sourceThreadId: input.threadId,
    });
    if (Option.isNone(decoded)) continue;
    seen.add(fileKey);
    writes.push({
      input: decoded.value,
      mode: current === undefined || input.shownContent.has(fileKey) ? "replace" : "append",
      appendHeading: `## From "${input.threadTitle}"`,
    });
  }
  return writes;
};

export interface KnowledgeWrite {
  readonly input: KnowledgeWriteInput;
  /** Append adds the content under `appendHeading` to the file's current text. */
  readonly mode: "replace" | "append";
  readonly appendHeading: string;
}

export const make = Effect.gen(function* () {
  const store = yield* KnowledgeStore;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const fileSystem = yield* FileSystem.FileSystem;
  const sql = yield* SqlClient.SqlClient;

  const fail = (message: string) => (cause: unknown) => new KnowledgeError({ message, cause });

  const projectSettings = Effect.fnUntraced(function* (thread: OrchestrationV2AppThread) {
    return resolveProjectSettings(yield* settingsService.getSettings, thread.projectId).settings;
  });

  /** The thread when knowledge may learn from it. */
  const eligibleThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    const thread = yield* projections.findThread(threadId);
    if (
      thread === null ||
      thread.deletedAt !== null ||
      thread.lineage.sideChat === true ||
      isDelegatedAppThread(thread)
    )
      return null;
    const settings = yield* projectSettings(thread);
    return settings.knowledgeEnabled ? { thread, settings } : null;
  });

  const completedRuns = Effect.fnUntraced(function* (threadId: ThreadId) {
    const records = yield* projections.getThreadRecords(threadId, ["runs"], {
      latestRunLimit: MAX_RUNS_PER_DISTILLATION,
    });
    return records.runs
      .filter((run) => run.status === "completed")
      .toSorted((a, b) => a.ordinal - b.ordinal);
  });

  /** The last run ordinal a queued, running or finished distillation covers. */
  const watermark = Effect.fnUntraced(function* (
    threadId: ThreadId,
    statuses: ReadonlyArray<string>,
  ) {
    const rows = yield* sql<{ readonly ordinal: number | null }>`
      SELECT MAX(CAST(json_extract(payload_json, '$.throughRunOrdinal') AS INTEGER)) AS ordinal
      FROM orchestration_v2_effect_outbox
      WHERE thread_id = ${threadId}
        AND effect_type = 'knowledge.distill'
        AND status IN ${sql.in(statuses)}
    `;
    return rows[0]?.ordinal ?? 0;
  });

  const enqueue: KnowledgeDistillerShape["enqueue"] = Effect.fn("KnowledgeDistiller.enqueue")(
    function* (request) {
      const suffix =
        request.trigger === "manual"
          ? `manual:${request.throughRunOrdinal}:${DateTime.toEpochMillis(yield* DateTime.now)}`
          : `idle:${request.throughRunOrdinal}`;
      yield* outbox.enqueue([
        {
          // One idle distillation per covered run, even across duplicate timers.
          id: `effect:knowledge-distill:${request.threadId}:${suffix}`,
          commandId: CommandId.make(`server:knowledge-distill:${request.threadId}:${suffix}`),
          threadId: request.threadId,
          request: {
            type: "knowledge.distill",
            throughRunOrdinal: request.throughRunOrdinal,
            trigger: request.trigger,
          },
        },
      ]);
      yield* outbox.notifyAvailable(["knowledge"], 1);
    },
    (effect) => effect.pipe(Effect.mapError(fail("Could not queue the knowledge distillation."))),
  );

  const distillNow: KnowledgeDistillerShape["distillNow"] = Effect.fn(
    "KnowledgeDistiller.distillNow",
  )(
    function* (threadId) {
      const eligible = yield* eligibleThread(threadId);
      if (eligible === null) return { queued: false };
      const latest = (yield* completedRuns(threadId)).at(-1);
      if (latest === undefined) return { queued: false };
      yield* enqueue({ threadId, throughRunOrdinal: latest.ordinal, trigger: "manual" });
      return { queued: true };
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((error) =>
          isKnowledgeError(error)
            ? error
            : new KnowledgeError({
                message: "Could not queue the knowledge distillation.",
                cause: error,
              }),
        ),
      ),
  );

  const planIdle: KnowledgeDistillerShape["planIdle"] = Effect.fn("KnowledgeDistiller.planIdle")(
    function* (threadId) {
      const eligible = yield* eligibleThread(threadId);
      if (eligible === null || !eligible.settings.knowledgeAutoDistill) return null;
      const runs = yield* completedRuns(threadId);
      const latest = runs.at(-1);
      if (latest === undefined) return null;
      const covered = yield* watermark(threadId, ["pending", "running", "succeeded"]);
      return {
        throughRunOrdinal: latest.ordinal,
        newRuns: runs.filter((run) => run.ordinal > covered).length,
      };
    },
    (effect) => effect.pipe(Effect.mapError(fail("Could not check the thread for distillation."))),
  );

  const artifactsSummary = Effect.fnUntraced(function* (artifacts: ReadonlyArray<ThreadArtifact>) {
    const blocks: Array<string> = [];
    let length = 0;
    for (const artifact of artifacts) {
      if (artifact.status === "superseded") continue;
      const body = yield* fileSystem
        .readFileString(artifact.hostPath)
        .pipe(Effect.orElseSucceed(() => ""));
      const block = [
        `## ${artifact.title} (${artifact.kind}, ${artifact.name}, ${artifact.status})`,
        artifact.summary,
        clip(body.trim(), ARTIFACT_BODY_MAX_CHARS),
      ]
        .filter((part) => part.trim().length > 0)
        .join("\n");
      if (length + block.length > ARTIFACTS_MAX_CHARS) break;
      blocks.push(block);
      length += block.length + 2;
    }
    return blocks.join("\n\n");
  });

  const withAppendedContent = Effect.fnUntraced(function* (write: KnowledgeWrite) {
    if (write.mode === "replace") return write.input;
    const current = yield* store
      .read({
        knowledgeId: knowledgeItemIdFor(write.input),
        ...(write.input.fileName === undefined ? {} : { fileName: write.input.fileName }),
      })
      .pipe(Effect.option);
    if (Option.isNone(current)) return write.input;
    return {
      ...write.input,
      fileName: current.value.fileName,
      content: `${current.value.content.trimEnd()}\n\n${write.appendHeading}\n\n${write.input.content}\n`,
    };
  });

  const execute: KnowledgeDistillerShape["execute"] = Effect.fn("KnowledgeDistiller.execute")(
    function* (request) {
      const eligible = yield* eligibleThread(request.threadId);
      if (eligible === null) return;
      const { thread, settings } = eligible;
      if (request.trigger === "idle" && !settings.knowledgeAutoDistill) return;
      const covered = yield* watermark(request.threadId, ["succeeded"]);
      if (request.trigger === "idle" && request.throughRunOrdinal <= covered) return;
      const allRuns = (yield* completedRuns(request.threadId)).filter(
        (run) => run.ordinal <= request.throughRunOrdinal,
      );
      const newRuns = allRuns.filter((run) => run.ordinal > covered);
      const runs =
        request.trigger === "manual" && newRuns.length === 0
          ? allRuns.slice(-MANUAL_RUN_WINDOW)
          : newRuns;
      if (runs.length === 0) return;
      const runOrder = new Map<string, number>(runs.map((run) => [run.id, run.ordinal]));
      const records = yield* projections.getThreadRecords(
        request.threadId,
        ["messages", "artifacts"],
        { messageRunIds: runs.map((run) => run.id), messageRoles: ["user", "assistant"] },
      );
      const messages = records.messages
        .filter(
          (message) =>
            !message.streaming &&
            message.runId !== null &&
            runOrder.has(message.runId) &&
            message.idleCompaction === undefined &&
            message.notification === undefined,
        )
        .map((message, index) => ({ message, index }))
        .toSorted(
          (a, b) =>
            (runOrder.get(a.message.runId ?? "") ?? 0) -
              (runOrder.get(b.message.runId ?? "") ?? 0) || a.index - b.index,
        )
        .map(({ message }) => message);
      const turnsSummary = formatDistillationTurns(messages);
      if (turnsSummary.length === 0) return;

      const project = yield* projects.get(thread.projectId);
      const projectName = Option.isSome(project) ? project.value.title : String(thread.projectId);
      const worktreePath = thread.worktreePath;
      const worktreeExists =
        worktreePath !== null &&
        (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
      const cwd = worktreeExists
        ? worktreePath
        : Option.isSome(project)
          ? project.value.workspaceRoot
          : process.cwd();

      const existingItems = yield* store.list({
        projectId: thread.projectId,
        includeArchived: true,
      });
      const existing = new Map(existingItems.map((item) => [item.id as string, item]));
      const related = yield* store
        .search({
          query: clip(`${thread.title} ${messages[0]?.text ?? ""}`.replace(/\s+/gu, " "), 400),
          projectId: thread.projectId,
          limit: RELATED_ITEMS_WITH_CONTENT,
        })
        .pipe(Effect.orElseSucceed(() => []));
      const shownContent = new Set<string>();
      const relatedBlocks: Array<string> = [];
      for (const item of related) {
        if (item.pinned || item.archived) continue;
        const read = yield* store.read({ knowledgeId: item.id }).pipe(Effect.option);
        if (Option.isNone(read) || read.value.content.length > RELATED_ITEM_MAX_CHARS) continue;
        // The model names the main note with a null fileName.
        shownContent.add(`${item.id}/`);
        shownContent.add(`${item.id}/${read.value.fileName}`);
        relatedBlocks.push(
          `<item scope="${item.scope}" slug="${item.slug}">\n${read.value.content}\n</item>`,
        );
      }
      const existingIndex = [
        existingItems
          .filter((item) => !item.archived)
          .slice(0, INDEX_MAX_ITEMS)
          .map(knowledgeIndexLine)
          .join("\n"),
        ...(relatedBlocks.length === 0
          ? []
          : ["", "Current content of the items closest to this thread:", ...relatedBlocks]),
      ].join("\n");

      const result = yield* textGeneration.distillKnowledge({
        cwd,
        projectName,
        existingIndex,
        threadTitle: thread.title,
        turnsSummary,
        artifactsSummary: yield* artifactsSummary(records.artifacts ?? []),
        customInstructions: settings.knowledgeInstructions,
        modelSelection: resolveKnowledgeModelSelection(
          settings,
          yield* providerRegistry.getProviders,
          thread.projectId,
        ),
        projectId: thread.projectId,
      });
      const writes = planKnowledgeWrites({
        operations: result.operations,
        projectId: thread.projectId,
        threadId: request.threadId,
        threadTitle: thread.title,
        existing,
        shownContent,
      });
      for (const write of writes) {
        yield* store.write(yield* withAppendedContent(write));
      }
      yield* Effect.logInfo("knowledge distilled", {
        threadId: request.threadId,
        throughRunOrdinal: request.throughRunOrdinal,
        writes: writes.length,
      });
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((error) =>
          isKnowledgeError(error)
            ? error
            : new KnowledgeError({
                message: "Could not distill the thread into knowledge.",
                cause: error,
              }),
        ),
      ),
  );

  return KnowledgeDistiller.of({ distillNow, planIdle, enqueue, execute });
});

export const layer = Layer.effect(KnowledgeDistiller, make);
