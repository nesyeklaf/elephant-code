import {
  type ArtifactsApproveInput,
  type OrchestrationV2DomainEvent,
  type ThreadArtifact,
  ThreadArtifactError,
  type ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { EventSinkV2 } from "./EventSink.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

export interface ThreadArtifactServiceShape {
  readonly list: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadArtifact>, ThreadArtifactError>;
  /**
   * Marks the artifact approved. The client sends any follow-up message as a normal turn, so the
   * comment is only accepted for clients that pass it along with the approval.
   */
  readonly approve: (
    input: ArtifactsApproveInput,
  ) => Effect.Effect<ThreadArtifact, ThreadArtifactError>;
}

export class ThreadArtifactService extends Context.Service<
  ThreadArtifactService,
  ThreadArtifactServiceShape
>()("t3/orchestration-v2/ThreadArtifactService") {}

const toArtifactError = (message: string, input: { readonly artifactId?: ThreadArtifact["id"] }) =>
  Effect.mapError(
    (cause: unknown) =>
      new ThreadArtifactError({
        message,
        ...(input.artifactId === undefined ? {} : { artifactId: input.artifactId }),
        cause,
      }),
  );

export const make = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2;
  const eventSink = yield* EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;

  const list: ThreadArtifactServiceShape["list"] = Effect.fn("ThreadArtifactService.list")(
    function* (threadId) {
      const records = yield* projections
        .getThreadRecords(threadId, ["artifacts"])
        .pipe(toArtifactError("Could not read the thread's artifacts.", {}));
      return records.artifacts ?? [];
    },
  );

  const approve: ThreadArtifactServiceShape["approve"] = Effect.fn("ThreadArtifactService.approve")(
    function* (input) {
      const artifact = yield* projections
        .getArtifact(input.threadId, input.artifactId)
        .pipe(toArtifactError("Could not read the artifact.", input));
      if (artifact === undefined) {
        return yield* new ThreadArtifactError({
          message: "The artifact does not exist in this thread.",
          artifactId: input.artifactId,
        });
      }
      if (artifact.status === "superseded") {
        return yield* new ThreadArtifactError({
          message: "The artifact was discarded by a rollback.",
          artifactId: input.artifactId,
        });
      }
      if (artifact.status === "approved") return artifact;
      const thread = yield* projections
        .getThread(input.threadId)
        .pipe(toArtifactError("Could not read the thread.", input));
      const now = yield* DateTime.now;
      const approved: ThreadArtifact = {
        ...artifact,
        status: "approved",
        updatedAt: DateTime.formatIso(now),
      };
      const event = {
        id: yield* ids.allocate
          .event({ threadId: input.threadId })
          .pipe(toArtifactError("Could not approve the artifact.", input)),
        type: "artifact.updated",
        threadId: input.threadId,
        ...(artifact.runId === null ? {} : { runId: artifact.runId }),
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: approved,
      } satisfies OrchestrationV2DomainEvent;
      yield* eventSink
        .write({ events: [event] })
        .pipe(toArtifactError("Could not approve the artifact.", input));
      return approved;
    },
  );

  return ThreadArtifactService.of({ list, approve });
});

export const layer = Layer.effect(ThreadArtifactService, make);
