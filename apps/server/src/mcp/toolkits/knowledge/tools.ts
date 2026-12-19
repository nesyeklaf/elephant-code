import {
  KnowledgeArtifactFileName,
  KnowledgeItemId,
  KnowledgeScope,
  KnowledgeSlug,
  KnowledgeWriteInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import { KnowledgeStore } from "../../../knowledge/KnowledgeStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    KnowledgeStore,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const ItemSummary = Schema.Struct({
  id: KnowledgeItemId,
  scope: KnowledgeScope,
  slug: KnowledgeSlug,
  title: Schema.String,
  summary: Schema.String,
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  files: Schema.Array(Schema.String),
  updatedAt: Schema.String,
});

const KnowledgeSearchTool = Tool.make("t3_knowledge_search", {
  ...shared,
  description:
    "Search the knowledge base: notes saved from earlier work in this project and across projects. Returns matching items without their content; read one with `t3_knowledge_read`.",
  parameters: Schema.Struct({
    query: Schema.String.annotate({ description: "Words to find in titles, summaries and notes." }),
    scope: Schema.optionalKey(
      Schema.Literals(["project", "global", "all"]).annotate({
        description: "Default all: this project's items and the global ones.",
      }),
    ),
    includeArchived: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  }),
  success: Schema.Struct({ items: Schema.Array(ItemSummary) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const KnowledgeReadTool = Tool.make("t3_knowledge_read", {
  ...shared,
  description:
    "Read a knowledge item's note. Name it by `knowledgeId`, or by `slug` with `scope` (without a scope, this project's item comes before a global one). `fileName` picks another page of the item.",
  parameters: Schema.Struct({
    knowledgeId: Schema.optionalKey(KnowledgeItemId),
    slug: Schema.optionalKey(KnowledgeSlug),
    scope: Schema.optionalKey(KnowledgeScope),
    fileName: Schema.optionalKey(KnowledgeArtifactFileName),
  }),
  success: Schema.Struct({
    item: ItemSummary,
    fileName: Schema.String,
    content: Schema.String,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const KnowledgeWriteTool = Tool.make("t3_knowledge_write", {
  ...shared,
  description:
    'Save a durable finding to the knowledge base for later agents: a decision and its reason, a convention, a command that worked, a pitfall and its fix. Search first; the same scope and slug updates that item, replacing the file\'s content, so write the complete note. Scope "project" (default) is this thread\'s project; "global" holds in any project. Never save secrets.',
  parameters: Schema.Struct({
    scope: Schema.optionalKey(KnowledgeScope),
    slug: KnowledgeSlug.annotate({
      description: "Lowercase letters, digits, - and _; stable for the topic.",
    }),
    title: KnowledgeWriteInput.fields.title,
    summary: KnowledgeWriteInput.fields.summary.annotate({
      description: "One or two sentences that tell a later agent whether to read the item.",
    }),
    fileName: Schema.optionalKey(KnowledgeArtifactFileName).annotate({
      description: "A page of the item, such as testing.md. Default: the main note.",
    }),
    content: KnowledgeWriteInput.fields.content.annotate({ description: "Markdown." }),
    pinned: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ item: ItemSummary, created: Schema.Boolean }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const KnowledgeToolkit = Toolkit.make(
  KnowledgeSearchTool,
  KnowledgeReadTool,
  KnowledgeWriteTool,
);
