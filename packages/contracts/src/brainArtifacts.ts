import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

// Thread artifacts stay in the provider's `brain/<session>/` folder; the wire carries only their
// metadata, and clients fetch bodies through signed asset URLs. Knowledge items outlive threads.

const ARTIFACT_PATH_MAX_LENGTH = 4096;
const ARTIFACT_SUMMARY_MAX_LENGTH = 2000;
const KNOWLEDGE_CONTENT_MAX_LENGTH = 1_000_000;

export const ThreadArtifactId = TrimmedNonEmptyString.pipe(Schema.brand("ThreadArtifactId"));
export type ThreadArtifactId = typeof ThreadArtifactId.Type;

export const ThreadArtifactKind = Schema.Literals(["plan", "walkthrough", "report", "note"]);
export type ThreadArtifactKind = typeof ThreadArtifactKind.Type;

export const ThreadArtifactStatus = Schema.Literals(["active", "approved", "superseded"]);
export type ThreadArtifactStatus = typeof ThreadArtifactStatus.Type;

export const ThreadArtifactName = TrimmedNonEmptyString.check(Schema.isMaxLength(255));
export type ThreadArtifactName = typeof ThreadArtifactName.Type;

export const ThreadArtifactSummary = Schema.String.check(
  Schema.isMaxLength(ARTIFACT_SUMMARY_MAX_LENGTH),
);

export const ThreadArtifact = Schema.Struct({
  id: ThreadArtifactId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  provider: ProviderDriverKind,
  /** File name inside the session's brain folder, such as `implementation_plan.md`. */
  name: ThreadArtifactName,
  kind: ThreadArtifactKind,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  summary: ThreadArtifactSummary,
  /** Absolute path on the host that ran the agent. */
  hostPath: TrimmedNonEmptyString.check(Schema.isMaxLength(ARTIFACT_PATH_MAX_LENGTH)),
  userFacing: Schema.Boolean,
  requestFeedback: Schema.Boolean,
  status: ThreadArtifactStatus,
  revision: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ThreadArtifact = typeof ThreadArtifact.Type;

export const KnowledgeItemId = TrimmedNonEmptyString.pipe(Schema.brand("KnowledgeItemId"));
export type KnowledgeItemId = typeof KnowledgeItemId.Type;

export const KnowledgeScope = Schema.Literals(["project", "global"]);
export type KnowledgeScope = typeof KnowledgeScope.Type;

/** Names the item's folder, so it cannot climb out of the knowledge directory. */
export const KnowledgeSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(96),
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*$/u),
);
export type KnowledgeSlug = typeof KnowledgeSlug.Type;

/** A file directly inside the item's `artifacts/` folder. */
export const KnowledgeArtifactFileName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(255),
  Schema.isPattern(/^(?!\.)[\w.-]+$/u),
);
export type KnowledgeArtifactFileName = typeof KnowledgeArtifactFileName.Type;

export const KnowledgeArtifactFile = Schema.Struct({
  name: KnowledgeArtifactFileName,
  relativePath: TrimmedNonEmptyString.check(Schema.isMaxLength(ARTIFACT_PATH_MAX_LENGTH)),
  summary: Schema.optionalKey(ThreadArtifactSummary),
  updatedAt: IsoDateTime,
});
export type KnowledgeArtifactFile = typeof KnowledgeArtifactFile.Type;

const KnowledgeTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(200));

export const KnowledgeItem = Schema.Struct({
  id: KnowledgeItemId,
  slug: KnowledgeSlug,
  scope: KnowledgeScope,
  projectId: Schema.NullOr(ProjectId),
  title: KnowledgeTitle,
  summary: ThreadArtifactSummary,
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  sourceThreadIds: Schema.Array(ThreadId),
  artifactFiles: Schema.Array(KnowledgeArtifactFile),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type KnowledgeItem = typeof KnowledgeItem.Type;

/** What an agent's prompt lists of an item before it reads one. */
export const KnowledgeIndexEntry = Schema.Struct({
  id: KnowledgeItemId,
  slug: KnowledgeSlug,
  scope: KnowledgeScope,
  projectId: Schema.NullOr(ProjectId),
  title: KnowledgeTitle,
  summary: ThreadArtifactSummary,
  pinned: Schema.Boolean,
  artifactFiles: Schema.Array(KnowledgeArtifactFile),
  updatedAt: IsoDateTime,
});
export type KnowledgeIndexEntry = typeof KnowledgeIndexEntry.Type;

export const ArtifactsListInput = Schema.Struct({ threadId: ThreadId });
export type ArtifactsListInput = typeof ArtifactsListInput.Type;

export const ArtifactsListResult = Schema.Struct({ artifacts: Schema.Array(ThreadArtifact) });
export type ArtifactsListResult = typeof ArtifactsListResult.Type;

export const ArtifactsApproveInput = Schema.Struct({
  threadId: ThreadId,
  artifactId: ThreadArtifactId,
  comment: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(20_000))),
});
export type ArtifactsApproveInput = typeof ArtifactsApproveInput.Type;

export const ArtifactsApproveResult = Schema.Struct({ artifact: ThreadArtifact });
export type ArtifactsApproveResult = typeof ArtifactsApproveResult.Type;

export const KnowledgeListInput = Schema.Struct({
  scope: Schema.optionalKey(KnowledgeScope),
  projectId: Schema.optionalKey(ProjectId),
  includeArchived: Schema.optionalKey(Schema.Boolean),
});
export type KnowledgeListInput = typeof KnowledgeListInput.Type;

export const KnowledgeListResult = Schema.Struct({ items: Schema.Array(KnowledgeItem) });
export type KnowledgeListResult = typeof KnowledgeListResult.Type;

export const KnowledgeReadInput = Schema.Struct({
  knowledgeId: KnowledgeItemId,
  /** Defaults to the item's first artifact file. */
  fileName: Schema.optionalKey(KnowledgeArtifactFileName),
});
export type KnowledgeReadInput = typeof KnowledgeReadInput.Type;

export const KnowledgeReadResult = Schema.Struct({
  item: KnowledgeItem,
  fileName: KnowledgeArtifactFileName,
  content: Schema.String,
});
export type KnowledgeReadResult = typeof KnowledgeReadResult.Type;

export const KnowledgeWriteInput = Schema.Struct({
  scope: KnowledgeScope,
  projectId: Schema.optionalKey(ProjectId),
  slug: KnowledgeSlug,
  title: KnowledgeTitle,
  summary: ThreadArtifactSummary,
  fileName: Schema.optionalKey(KnowledgeArtifactFileName),
  content: Schema.String.check(Schema.isMaxLength(KNOWLEDGE_CONTENT_MAX_LENGTH)),
  pinned: Schema.optionalKey(Schema.Boolean),
  sourceThreadId: Schema.optionalKey(ThreadId),
}).check(
  Schema.makeFilter(
    (input) =>
      input.scope !== "project" ||
      input.projectId !== undefined ||
      "A project knowledge item needs a projectId.",
  ),
);
export type KnowledgeWriteInput = typeof KnowledgeWriteInput.Type;

export const KnowledgeItemResult = Schema.Struct({ item: KnowledgeItem });
export type KnowledgeItemResult = typeof KnowledgeItemResult.Type;

export const KnowledgeUpdateMetaInput = Schema.Struct({
  knowledgeId: KnowledgeItemId,
  title: Schema.optionalKey(KnowledgeTitle),
  summary: Schema.optionalKey(ThreadArtifactSummary),
  pinned: Schema.optionalKey(Schema.Boolean),
  archived: Schema.optionalKey(Schema.Boolean),
});
export type KnowledgeUpdateMetaInput = typeof KnowledgeUpdateMetaInput.Type;

export const KnowledgeDeleteInput = Schema.Struct({ knowledgeId: KnowledgeItemId });
export type KnowledgeDeleteInput = typeof KnowledgeDeleteInput.Type;

export const KnowledgeDeleteResult = Schema.Struct({ deleted: Schema.Boolean });
export type KnowledgeDeleteResult = typeof KnowledgeDeleteResult.Type;

export const KnowledgeSearchInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  scope: Schema.optionalKey(KnowledgeScope),
  projectId: Schema.optionalKey(ProjectId),
  includeArchived: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type KnowledgeSearchInput = typeof KnowledgeSearchInput.Type;

export const KnowledgeSearchResult = Schema.Struct({ items: Schema.Array(KnowledgeItem) });
export type KnowledgeSearchResult = typeof KnowledgeSearchResult.Type;

export const KnowledgeDistillNowInput = Schema.Struct({ threadId: ThreadId });
export type KnowledgeDistillNowInput = typeof KnowledgeDistillNowInput.Type;

export const KnowledgeDistillNowResult = Schema.Struct({ queued: Schema.Boolean });
export type KnowledgeDistillNowResult = typeof KnowledgeDistillNowResult.Type;

export class ThreadArtifactError extends Schema.TaggedError<ThreadArtifactError>()(
  "ThreadArtifactError",
  {
    message: Schema.String,
    artifactId: Schema.optional(ThreadArtifactId),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class KnowledgeError extends Schema.TaggedError<KnowledgeError>()("KnowledgeError", {
  message: Schema.String,
  knowledgeId: Schema.optional(KnowledgeItemId),
  cause: Schema.optional(Schema.Defect()),
}) {}
