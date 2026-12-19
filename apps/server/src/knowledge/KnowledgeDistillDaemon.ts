import type { ThreadId } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { KnowledgeDistiller } from "./KnowledgeDistiller.ts";

/**
 * Queues a knowledge distillation once a thread has stayed idle for `knowledgeDistillIdleMinutes`
 * after a completed run and has `knowledgeDistillMinTurns` runs no distillation covers. A newer
 * run restarts the wait. Timers live in memory, so a restart drops waiting ones until the thread's
 * next run.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const distiller = yield* KnowledgeDistiller;

  const distillWhenIdle = Effect.fn("KnowledgeDistillDaemon.distillWhenIdle")(
    function* (threadId: ThreadId) {
      const thread = yield* projections.findThread(threadId);
      if (thread === null) return;
      const resolved = resolveProjectSettings(
        yield* settings.getSettings,
        thread.projectId,
      ).settings;
      if (!resolved.knowledgeEnabled || !resolved.knowledgeAutoDistill) return;
      yield* Effect.sleep(Duration.minutes(resolved.knowledgeDistillIdleMinutes));
      const plan = yield* distiller.planIdle(threadId);
      if (plan === null) return;
      const current = resolveProjectSettings(
        yield* settings.getSettings,
        thread.projectId,
      ).settings;
      if (plan.newRuns < current.knowledgeDistillMinTurns) return;
      yield* distiller.enqueue({
        threadId,
        throughRunOrdinal: plan.throughRunOrdinal,
        trigger: "idle",
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("knowledge distillation skipped", { threadId, cause }),
        ),
      ),
  );

  const start = Effect.fn("KnowledgeDistillDaemon.start")(function* () {
    // Keyed by thread: activity on the thread replaces the waiting timer.
    const timers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (event.type !== "run.updated") return Effect.void;
        return event.payload.status === "completed"
          ? FiberMap.run(timers, event.threadId, distillWhenIdle(event.threadId))
          : // A new run means the thread is not idle yet.
            FiberMap.remove(timers, event.threadId);
      }),
    );
  });
  return { start };
});
