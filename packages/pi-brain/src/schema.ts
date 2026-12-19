export const PI_CODING_AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";
export const T3_PI_BRAIN_DIR_ENV = "T3_PI_BRAIN_DIR";
export const T3_PI_BRAIN_SESSION_ID_ENV = "T3_PI_BRAIN_SESSION_ID";
export const T3_PI_BRAIN_PLAN_GATE_ENV = "T3_PI_BRAIN_PLAN_GATE";
export const T3_KNOWLEDGE_DIR_ENV = "T3_KNOWLEDGE_DIR";
export const T3_KNOWLEDGE_PROJECT_KEY_ENV = "T3_KNOWLEDGE_PROJECT_KEY";
export const T3_KNOWLEDGE_ENABLED_ENV = "T3_KNOWLEDGE_ENABLED";
export const T3_KNOWLEDGE_PROMPT_BUDGET_ENV = "T3_KNOWLEDGE_PROMPT_BUDGET";

export const DEFAULT_KNOWLEDGE_PROMPT_TOKEN_BUDGET = 1_500;
export const CHARS_PER_TOKEN_ESTIMATE = 4;
export const DEFAULT_KNOWLEDGE_SEARCH_LIMIT = 10;
export const MAX_KNOWLEDGE_SEARCH_LIMIT = 50;
export const DEFAULT_KNOWLEDGE_FILE = "overview.md";
export const MAX_T3_ARTIFACT_DETAILS_BYTES = 4_096;

export const ARTIFACT_KINDS = ["plan", "walkthrough", "report", "note"] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const KNOWLEDGE_SCOPES = ["project", "global"] as const;
export type KnowledgeScope = (typeof KNOWLEDGE_SCOPES)[number];
export type KnowledgeSearchScope = KnowledgeScope | "all";

export interface ArtifactSidecarMetadata {
  readonly summary: string;
  readonly updatedAt: string;
  readonly createdAt?: string;
  readonly requestFeedback: boolean;
  readonly userFacing: boolean;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly revision: number;
}

export interface T3ArtifactDetails {
  readonly name: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly summary: string;
  readonly hostPath: string;
  readonly userFacing: boolean;
  readonly requestFeedback: boolean;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface T3ArtifactToolDetails {
  readonly t3Artifact: T3ArtifactDetails;
}

export interface KnowledgeArtifactFileEntry {
  readonly name: string;
  readonly relativePath: string;
  readonly summary?: string;
  readonly updatedAt: string;
}

export interface KnowledgeItemMetadata {
  readonly id: string;
  readonly slug: string;
  readonly scope: KnowledgeScope;
  readonly projectKey?: string;
  readonly title: string;
  readonly summary: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly sourceThreadIds: readonly string[];
  readonly artifactFiles: readonly KnowledgeArtifactFileEntry[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ArtifactWriteInput {
  readonly name: string;
  readonly kind: ArtifactKind;
  readonly title?: string;
  readonly content: string;
  readonly summary: string;
  readonly userFacing?: boolean;
  readonly requestFeedback?: boolean;
  readonly overwrite?: boolean;
}

export interface ArtifactEditInput {
  readonly name: string;
  readonly target: string;
  readonly replacement: string;
  readonly summary?: string;
  readonly requestFeedback?: boolean;
  readonly userFacing?: boolean;
}

export interface ArtifactReadInput {
  readonly name: string;
}

export interface ArtifactListInput {
  readonly includeScratch?: boolean;
}

export interface KnowledgeSearchInput {
  readonly query: string;
  readonly scope?: KnowledgeSearchScope;
  readonly includeArchived?: boolean;
  readonly limit?: number;
}

export interface KnowledgeReadInput {
  readonly slug: string;
  readonly file?: string;
  readonly scope?: KnowledgeScope;
}

export interface KnowledgeWriteInput {
  readonly slug: string;
  readonly scope?: KnowledgeScope;
  readonly title: string;
  readonly summary: string;
  readonly file?: string;
  readonly content: string;
  readonly pinned?: boolean;
  readonly sourceThreadId?: string;
}

export interface JsonSchemaObject {
  readonly type: "object";
  readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

export const ARTIFACT_WRITE_SCHEMA: JsonSchemaObject = {
  type: "object",
  properties: {
    name: {
      type: "string",
      minLength: 1,
      description:
        "Relative POSIX-like artifact path inside the session brain directory (for example 'plan.md', 'reports/audit.md', or 'scratch/notes.md').",
    },
    kind: {
      type: "string",
      enum: [...ARTIFACT_KINDS],
      description: "Artifact category: plan, walkthrough, report, or note.",
    },
    title: {
      type: "string",
      description: "Optional human-readable title. Defaults to the first heading or file name.",
    },
    content: {
      type: "string",
      description: "Full Markdown or text content to write.",
    },
    summary: {
      type: "string",
      minLength: 1,
      description: "Short summary of the artifact contents and purpose.",
    },
    userFacing: {
      type: "boolean",
      description:
        "Whether to surface this artifact to the user. Always forced to false for scratch/ paths.",
    },
    requestFeedback: {
      type: "boolean",
      description: "Whether the artifact awaits user review or approval before proceeding.",
    },
    overwrite: {
      type: "boolean",
      description: "Whether replacing an existing artifact is allowed. Defaults to true.",
    },
  },
  required: ["name", "kind", "content", "summary"],
  additionalProperties: false,
};

export const ARTIFACT_EDIT_SCHEMA: JsonSchemaObject = {
  type: "object",
  properties: {
    name: {
      type: "string",
      minLength: 1,
      description: "Relative POSIX-like artifact path inside the session brain directory.",
    },
    target: {
      type: "string",
      minLength: 1,
      description: "Exact existing text to replace. Must match uniquely inside the artifact.",
    },
    replacement: {
      type: "string",
      description: "Replacement text for the matched target.",
    },
    summary: {
      type: "string",
      description: "Optional updated summary for the artifact sidecar metadata.",
    },
    requestFeedback: {
      type: "boolean",
      description: "Optional updated feedback flag.",
    },
    userFacing: {
      type: "boolean",
      description: "Optional updated visibility flag. Always forced to false for scratch/ paths.",
    },
  },
  required: ["name", "target", "replacement"],
  additionalProperties: false,
};

export const ARTIFACT_READ_SCHEMA: JsonSchemaObject = {
  type: "object",
  properties: {
    name: {
      type: "string",
      minLength: 1,
      description: "Relative POSIX-like artifact path inside the session brain directory.",
    },
  },
  required: ["name"],
  additionalProperties: false,
};

export const ARTIFACT_LIST_SCHEMA: JsonSchemaObject = {
  type: "object",
  properties: {
    includeScratch: {
      type: "boolean",
      description: "Include scratch/ files in the listing. Defaults to false.",
    },
  },
  required: [],
  additionalProperties: false,
};

export const KNOWLEDGE_SEARCH_SCHEMA: JsonSchemaObject = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "Search terms to match against knowledge titles, summaries, slugs, and bodies.",
    },
    scope: {
      type: "string",
      enum: ["project", "global", "all"],
      description: "Which knowledge scope to search. Defaults to all.",
    },
    includeArchived: {
      type: "boolean",
      description: "Include archived knowledge items in results. Defaults to false.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: MAX_KNOWLEDGE_SEARCH_LIMIT,
      description: "Maximum number of results to return. Defaults to 10.",
    },
  },
  required: ["query"],
  additionalProperties: false,
};

export const KNOWLEDGE_READ_SCHEMA: JsonSchemaObject = {
  type: "object",
  properties: {
    slug: {
      type: "string",
      minLength: 1,
      description: "Knowledge item slug.",
    },
    file: {
      type: "string",
      description: "Relative file inside the item's artifacts/ folder. Defaults to overview.md.",
    },
    scope: {
      type: "string",
      enum: [...KNOWLEDGE_SCOPES],
      description: "Optional scope to read from. Defaults to project first, then global.",
    },
  },
  required: ["slug"],
  additionalProperties: false,
};

export const KNOWLEDGE_WRITE_SCHEMA: JsonSchemaObject = {
  type: "object",
  properties: {
    slug: {
      type: "string",
      minLength: 1,
      description: "Stable lowercase slug identifying the knowledge item.",
    },
    scope: {
      type: "string",
      enum: [...KNOWLEDGE_SCOPES],
      description: "Target scope: project or global. Defaults to project.",
    },
    title: {
      type: "string",
      minLength: 1,
      description: "Short descriptive title for the knowledge item.",
    },
    summary: {
      type: "string",
      minLength: 1,
      description: "Compact summary shown in the knowledge prompt index.",
    },
    file: {
      type: "string",
      description: "Relative file inside artifacts/ to write. Defaults to overview.md.",
    },
    content: {
      type: "string",
      description: "Markdown content for the knowledge artifact file.",
    },
    pinned: {
      type: "boolean",
      description: "Pin this item so it always sorts first in listings and prompt indexes.",
    },
    sourceThreadId: {
      type: "string",
      description: "Optional originating thread or session identifier to record in metadata.",
    },
  },
  required: ["slug", "title", "summary", "content"],
  additionalProperties: false,
};

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function isKnowledgeScope(value: unknown): value is KnowledgeScope {
  return typeof value === "string" && (KNOWLEDGE_SCOPES as readonly string[]).includes(value);
}

export function isKnowledgeSearchScope(value: unknown): value is KnowledgeSearchScope {
  return value === "all" || isKnowledgeScope(value);
}
