import {
  KnowledgeError,
  OrchestratorMcpFailure,
  type KnowledgeItem,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { KnowledgeStore, knowledgeItemIdFor } from "../../../knowledge/KnowledgeStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { KnowledgeToolkit } from "./tools.ts";

export const itemSummary = (item: KnowledgeItem) => ({
  id: item.id,
  scope: item.scope,
  slug: item.slug,
  title: item.title,
  summary: item.summary,
  pinned: item.pinned,
  archived: item.archived,
  files: item.artifactFiles.map((file) => file.name),
  updatedAt: item.updatedAt,
});

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const fromKnowledgeError = (error: KnowledgeError) =>
  // The store's messages name the item or the rule it broke, never a path or a cause.
  invalid(error.message);

/** The project of the calling agent's thread, or null for a caller outside a thread. */
const callerProjectId = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return null;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(scope.thread.threadId)
    .pipe(Effect.mapError(() => unavailable()));
  return shell?.projectId ?? null;
});

const requireProject = (projectId: ProjectId | null) =>
  projectId === null
    ? Effect.fail(
        invalid(
          'Project knowledge needs a calling thread in a project. Use scope "global" instead.',
        ),
      )
    : Effect.succeed(projectId);

export const layer = McpToolAccess.toLayer(KnowledgeToolkit, {
  t3_knowledge_search: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const store = yield* KnowledgeStore;
      const query = input.query.trim();
      if (query.length === 0) return yield* invalid("Pass words to search for.");
      const scope = input.scope ?? "all";
      const projectId = scope === "global" ? null : yield* callerProjectId;
      if (scope === "project") yield* requireProject(projectId);
      const items = yield* store
        .search({
          query: query.slice(0, 500),
          ...(scope === "all" ? {} : { scope }),
          ...(projectId === null ? {} : { projectId }),
          ...(input.includeArchived === undefined
            ? {}
            : { includeArchived: input.includeArchived }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        })
        .pipe(Effect.mapError(fromKnowledgeError));
      // Without a calling thread there is no project, so other projects' items stay out.
      return {
        items: items
          .filter((item) => item.scope === "global" || projectId !== null)
          .map(itemSummary),
      };
    }),
  ),
  t3_knowledge_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const store = yield* KnowledgeStore;
      const projectId = yield* callerProjectId;
      const candidates =
        input.knowledgeId !== undefined
          ? [input.knowledgeId]
          : input.slug === undefined
            ? []
            : (input.scope === undefined ? (["project", "global"] as const) : [input.scope])
                .filter((scope) => scope === "global" || projectId !== null)
                .map((scope) => knowledgeItemIdFor({ scope, projectId, slug: input.slug ?? "" }));
      if (candidates.length === 0) {
        return yield* invalid(
          input.slug === undefined
            ? "Pass knowledgeId, or slug with an optional scope."
            : 'Project knowledge needs a calling thread in a project. Use scope "global" instead.',
        );
      }
      let lastError: KnowledgeError | undefined;
      for (const knowledgeId of candidates) {
        const result = yield* store
          .read({
            knowledgeId,
            ...(input.fileName === undefined ? {} : { fileName: input.fileName }),
          })
          .pipe(Effect.result);
        if (result._tag === "Success") {
          const { item, fileName, content } = result.success;
          // An agent reads its own project's items and global ones, not another project's.
          if (item.scope === "project" && item.projectId !== projectId) {
            return yield* invalid(`No knowledge item ${knowledgeId} in this project.`);
          }
          return { item: itemSummary(item), fileName, content };
        }
        lastError = result.failure;
      }
      return yield* fromKnowledgeError(
        lastError ?? new KnowledgeError({ message: "The knowledge item does not exist." }),
      );
    }),
  ),
  t3_knowledge_write: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const store = yield* KnowledgeStore;
      const scope = input.scope ?? "project";
      const projectId = scope === "project" ? yield* requireProject(yield* callerProjectId) : null;
      const callerThreadId = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
      const knowledgeId = knowledgeItemIdFor({ scope, projectId, slug: input.slug });
      const existing = yield* store.read({ knowledgeId }).pipe(Effect.option);
      const item = yield* store
        .write({
          scope,
          ...(projectId === null ? {} : { projectId }),
          slug: input.slug,
          title: input.title,
          summary: input.summary,
          content: input.content,
          ...(input.fileName === undefined ? {} : { fileName: input.fileName }),
          ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
          ...(callerThreadId === undefined ? {} : { sourceThreadId: callerThreadId }),
        })
        .pipe(Effect.mapError(fromKnowledgeError));
      return { item: itemSummary(item), created: Option.isNone(existing) };
    }),
  ),
});
