import { createFileRoute } from "@tanstack/react-router";

import {
  KnowledgeManagerPage,
  type KnowledgePageSearch,
  type KnowledgeScopeFilter,
} from "../components/knowledge/KnowledgeManagerPage";

const VALID_SCOPES = new Set<KnowledgeScopeFilter>(["all", "project", "global", "archived"]);

const readString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

export const Route = createFileRoute("/_chat/knowledge")({
  validateSearch: (raw: Record<string, unknown>): KnowledgePageSearch => ({
    env: readString(raw.env),
    scope:
      typeof raw.scope === "string" && VALID_SCOPES.has(raw.scope as KnowledgeScopeFilter)
        ? (raw.scope as KnowledgeScopeFilter)
        : undefined,
    project: readString(raw.project),
    item: readString(raw.item),
  }),
  component: KnowledgeManagerPage,
});
