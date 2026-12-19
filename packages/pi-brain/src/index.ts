// oxlint-disable-next-line effecttsgo/node-builtin-import -- Standalone Pi package has zero Effect dependencies.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { buildPiBrainInstructions } from "./instructions.ts";
import {
  ARTIFACT_EDIT_SCHEMA,
  ARTIFACT_LIST_SCHEMA,
  ARTIFACT_READ_SCHEMA,
  ARTIFACT_WRITE_SCHEMA,
  KNOWLEDGE_READ_SCHEMA,
  KNOWLEDGE_SEARCH_SCHEMA,
  KNOWLEDGE_WRITE_SCHEMA,
  T3_KNOWLEDGE_ENABLED_ENV,
  T3_PI_BRAIN_PLAN_GATE_ENV,
  type ArtifactEditInput,
  type ArtifactListInput,
  type ArtifactReadInput,
  type ArtifactWriteInput,
  type JsonSchemaObject,
  type KnowledgeReadInput,
  type KnowledgeSearchInput,
  type KnowledgeWriteInput,
  type T3ArtifactToolDetails,
} from "./schema.ts";
import {
  buildKnowledgePromptIndex,
  buildT3ArtifactDetails,
  editArtifact,
  listArtifacts,
  normalizeArtifactName,
  normalizeKnowledgeFileName,
  normalizeKnowledgeSlug,
  readArtifact,
  readKnowledgeItem,
  resolveSessionBrainDir,
  resolveSessionKey,
  searchKnowledge,
  writeArtifact,
  writeKnowledgeItem,
  type EnvRecord,
} from "./storage.ts";

export { buildPiBrainInstructions } from "./instructions.ts";
export * from "./schema.ts";
export * from "./storage.ts";

export const PI_BRAIN_EXTENSION_FILENAME = "pi-brain-extension.ts";

export interface PiTextContent {
  readonly type: "text";
  readonly text: string;
}

export interface PiToolResult<TDetails = unknown> {
  readonly content: readonly PiTextContent[];
  readonly details?: TDetails;
  readonly isError?: boolean;
}

export interface PiSessionManagerLike {
  getSessionId?(): string | undefined;
}

export interface PiExtensionContext {
  readonly cwd: string;
  readonly sessionManager?: PiSessionManagerLike | undefined;
}

export interface PiBeforeAgentStartEvent {
  readonly type?: "before_agent_start";
  readonly messageType?: "user" | "custom";
  readonly systemPrompt: string;
  readonly systemPromptOptions?: {
    readonly forceSystemPrompt?: string;
    sections?: Record<string, string>;
  };
}

export interface PiBeforeAgentStartResult {
  readonly systemPrompt?: string;
}

export interface PiInputEvent {
  readonly type?: "input";
  readonly text: string;
  readonly source?: "interactive" | "rpc" | "extension";
}

export interface PiToolCallEvent {
  readonly type?: "tool_call";
  readonly toolCallId?: string;
  readonly toolName: string;
  readonly input?: Record<string, unknown>;
}

export interface PiToolCallResult {
  readonly block?: boolean;
  readonly reason?: string;
}

export interface PiToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface PiToolDefinition<TParams = Record<string, unknown>, TDetails = unknown> {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly parameters: JsonSchemaObject;
  readonly annotations?: PiToolAnnotations;
  execute(
    toolCallId: string,
    params: TParams,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: PiExtensionContext,
  ): Promise<PiToolResult<TDetails>>;
}

export interface PiExtensionAPI {
  registerTool<TParams = Record<string, unknown>, TDetails = unknown>(
    tool: PiToolDefinition<TParams, TDetails>,
  ): void;
  on(
    event: "before_agent_start",
    handler: (
      event: PiBeforeAgentStartEvent,
      ctx: PiExtensionContext,
    ) => Promise<PiBeforeAgentStartResult | void> | PiBeforeAgentStartResult | void,
  ): (() => void) | void;
  on(
    event: "tool_call",
    handler: (
      event: PiToolCallEvent,
      ctx: PiExtensionContext,
    ) => Promise<PiToolCallResult | void> | PiToolCallResult | void,
  ): (() => void) | void;
  on(
    event: "input",
    handler: (event: PiInputEvent, ctx: PiExtensionContext) => Promise<void> | void,
  ): (() => void) | void;
}

export interface CreatePiBrainExtensionOptions {
  readonly env?: EnvRecord | undefined;
  readonly now?: (() => string) | undefined;
}

interface PendingPlanGate {
  readonly name: string;
  readonly revision: number;
}

const ARTIFACT_PATH_TOOLS = new Set(["artifact_write", "artifact_edit", "artifact_read"]);
const KNOWLEDGE_PATH_TOOLS = new Set(["knowledge_read", "knowledge_write"]);
const WORKSPACE_EDIT_TOOLS = new Set(["edit", "write"]);

function readPiBrainEnv(env: EnvRecord | undefined, key: string): string | undefined {
  const value = (env ?? process.env)[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toolErrorResult(message: string): PiToolResult<Record<string, never>> {
  return {
    content: [{ type: "text", text: message }],
    details: {},
    isError: true,
  };
}

function resolveContextSessionId(ctx: PiExtensionContext | undefined): string | undefined {
  try {
    const id = ctx?.sessionManager?.getSessionId?.();
    return typeof id === "string" && id.trim().length > 0 ? id.trim() : undefined;
  } catch {
    return undefined;
  }
}

function validateToolCallPaths(
  toolName: string,
  input: Record<string, unknown> | undefined,
): string | undefined {
  if (input === undefined || typeof input !== "object" || input === null) return undefined;

  if (ARTIFACT_PATH_TOOLS.has(toolName) && "name" in input) {
    try {
      normalizeArtifactName(String(input.name ?? ""));
    } catch (error) {
      return errorMessage(error);
    }
  }

  if (KNOWLEDGE_PATH_TOOLS.has(toolName)) {
    if ("slug" in input) {
      try {
        normalizeKnowledgeSlug(String(input.slug ?? ""));
      } catch (error) {
        return errorMessage(error);
      }
    }
    if ("file" in input && input.file !== undefined && input.file !== "") {
      try {
        normalizeKnowledgeFileName(String(input.file));
      } catch (error) {
        return errorMessage(error);
      }
    }
  }

  return undefined;
}

export function createPiBrainExtension(options: CreatePiBrainExtensionOptions = {}) {
  return function registerPiBrain(pi: PiExtensionAPI): void {
    let pendingPlanGate: PendingPlanGate | undefined;

    const currentNow = (): string | undefined => options.now?.();

    const sessionDirFor = (ctx: PiExtensionContext): string =>
      resolveSessionBrainDir({
        env: options.env,
        sessionId: resolveContextSessionId(ctx),
        cwd: ctx.cwd,
      });

    const knowledgeOptionsFor = (ctx: PiExtensionContext) => ({
      env: options.env,
      cwd: ctx.cwd,
    });

    const syncPlanGate = (
      name: string,
      kind: string,
      userFacing: boolean,
      requestFeedback: boolean,
      revision: number,
    ): void => {
      if (kind === "plan" && userFacing && requestFeedback) {
        pendingPlanGate = { name, revision };
      } else if (pendingPlanGate?.name === name && !requestFeedback) {
        pendingPlanGate = undefined;
      }
    };

    pi.registerTool<ArtifactWriteInput, T3ArtifactToolDetails | Record<string, never>>({
      name: "artifact_write",
      label: "Write Artifact",
      description:
        "Create or update a session artifact (plan, walkthrough, report, or note) in the session brain directory alongside its metadata sidecar.",
      parameters: ARTIFACT_WRITE_SCHEMA,
      annotations: { readOnlyHint: false },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const record = await writeArtifact(sessionDirFor(ctx), params, currentNow());
          const t3Artifact = buildT3ArtifactDetails(record);
          syncPlanGate(
            record.name,
            record.metadata.kind,
            record.metadata.userFacing,
            record.metadata.requestFeedback,
            record.metadata.revision,
          );
          return {
            content: [
              {
                type: "text",
                text: `Saved artifact '${record.name}' (${record.metadata.kind}, rev ${record.metadata.revision}, userFacing=${String(record.metadata.userFacing)}, requestFeedback=${String(record.metadata.requestFeedback)}).`,
              },
            ],
            details: { t3Artifact },
          };
        } catch (error) {
          return toolErrorResult(errorMessage(error));
        }
      },
    });

    pi.registerTool<ArtifactEditInput, T3ArtifactToolDetails | Record<string, never>>({
      name: "artifact_edit",
      label: "Edit Artifact",
      description:
        "Replace an exact unique text segment in an existing session artifact and increment its revision.",
      parameters: ARTIFACT_EDIT_SCHEMA,
      annotations: { readOnlyHint: false },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const record = await editArtifact(sessionDirFor(ctx), params, currentNow());
          const t3Artifact = buildT3ArtifactDetails(record);
          syncPlanGate(
            record.name,
            record.metadata.kind,
            record.metadata.userFacing,
            record.metadata.requestFeedback,
            record.metadata.revision,
          );
          return {
            content: [
              {
                type: "text",
                text: `Updated artifact '${record.name}' (rev ${record.metadata.revision}).`,
              },
            ],
            details: { t3Artifact },
          };
        } catch (error) {
          return toolErrorResult(errorMessage(error));
        }
      },
    });

    pi.registerTool<ArtifactReadInput, Record<string, unknown>>({
      name: "artifact_read",
      label: "Read Artifact",
      description: "Read the contents and metadata of a session artifact.",
      parameters: ARTIFACT_READ_SCHEMA,
      annotations: { readOnlyHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const result = await readArtifact(sessionDirFor(ctx), params.name);
          const header =
            result.metadata !== undefined
              ? `Artifact: ${result.name} (${result.metadata.kind}, rev ${result.metadata.revision})\nTitle: ${result.metadata.title}\nSummary: ${result.metadata.summary}\n\n`
              : `Artifact: ${result.name}\n\n`;
          return {
            content: [{ type: "text", text: `${header}${result.content}` }],
            details: {
              name: result.name,
              hostPath: result.hostPath,
              ...(result.metadata !== undefined ? { revision: result.metadata.revision } : {}),
            },
          };
        } catch (error) {
          return toolErrorResult(errorMessage(error));
        }
      },
    });

    pi.registerTool<ArtifactListInput, Record<string, unknown>>({
      name: "artifact_list",
      label: "List Artifacts",
      description: "List artifacts stored in the current session brain directory.",
      parameters: ARTIFACT_LIST_SCHEMA,
      annotations: { readOnlyHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const items = await listArtifacts(sessionDirFor(ctx), {
            includeScratch: params.includeScratch === true,
          });
          if (items.length === 0) {
            return {
              content: [{ type: "text", text: "No artifacts in this session." }],
              details: { count: 0 },
            };
          }
          const lines = items.map(
            (item) =>
              `- ${item.name} [${item.metadata.kind}, rev ${item.metadata.revision}${item.metadata.requestFeedback ? ", awaiting feedback" : ""}${item.metadata.userFacing ? "" : ", hidden"}]: ${item.metadata.title}${item.metadata.summary ? ` (${item.metadata.summary})` : ""}`,
          );
          return {
            content: [{ type: "text", text: lines.join("\n") }],
            details: { count: items.length },
          };
        } catch (error) {
          return toolErrorResult(errorMessage(error));
        }
      },
    });

    pi.registerTool<KnowledgeSearchInput, Record<string, unknown>>({
      name: "knowledge_search",
      label: "Search Knowledge",
      description:
        "Search persistent project and global knowledge items by keywords across titles, summaries, slugs, and markdown files.",
      parameters: KNOWLEDGE_SEARCH_SCHEMA,
      annotations: { readOnlyHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const matches = await searchKnowledge(knowledgeOptionsFor(ctx), params);
          if (matches.length === 0) {
            return {
              content: [{ type: "text", text: `No knowledge items matched '${params.query}'.` }],
              details: { count: 0 },
            };
          }
          const lines = matches.map((match) => {
            const flags = [
              match.metadata.scope,
              ...(match.metadata.pinned ? ["pinned"] : []),
              ...(match.metadata.archived ? ["archived"] : []),
            ].join(", ");
            const snippetPart =
              match.snippet !== undefined
                ? `\n  Match (${match.matchedFile ?? "overview.md"}): ${match.snippet}`
                : "";
            return `- [${flags}] \`${match.metadata.slug}\`: ${match.metadata.title} (${match.metadata.summary})${snippetPart}`;
          });
          return {
            content: [{ type: "text", text: lines.join("\n") }],
            details: { count: matches.length },
          };
        } catch (error) {
          return toolErrorResult(errorMessage(error));
        }
      },
    });

    pi.registerTool<KnowledgeReadInput, Record<string, unknown>>({
      name: "knowledge_read",
      label: "Read Knowledge",
      description:
        "Read a persistent knowledge item's metadata and markdown file (defaults to overview.md).",
      parameters: KNOWLEDGE_READ_SCHEMA,
      annotations: { readOnlyHint: true },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const result = await readKnowledgeItem(knowledgeOptionsFor(ctx), params);
          const filesLine =
            result.availableFiles.length > 0 ? `Files: ${result.availableFiles.join(", ")}\n` : "";
          const header = `Knowledge: ${result.metadata.slug} (${result.metadata.scope}${result.metadata.pinned ? ", pinned" : ""}${result.metadata.archived ? ", archived" : ""})\nTitle: ${result.metadata.title}\nSummary: ${result.metadata.summary}\nFile: ${result.file}\n${filesLine}\n`;
          return {
            content: [{ type: "text", text: `${header}${result.content}` }],
            details: {
              slug: result.metadata.slug,
              scope: result.metadata.scope,
              file: result.file,
              hostPath: result.filePath,
            },
          };
        } catch (error) {
          return toolErrorResult(errorMessage(error));
        }
      },
    });

    pi.registerTool<KnowledgeWriteInput, Record<string, unknown>>({
      name: "knowledge_write",
      label: "Write Knowledge",
      description:
        "Create or update a persistent project or global knowledge item without deleting existing items or sibling files.",
      parameters: KNOWLEDGE_WRITE_SCHEMA,
      annotations: { readOnlyHint: false },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const fallbackThreadId =
            params.sourceThreadId ??
            resolveSessionKey({
              env: options.env,
              sessionId: resolveContextSessionId(ctx),
              cwd: ctx.cwd,
            });
          const result = await writeKnowledgeItem(
            knowledgeOptionsFor(ctx),
            {
              ...params,
              sourceThreadId: fallbackThreadId,
            },
            currentNow(),
          );
          return {
            content: [
              {
                type: "text",
                text: `Saved knowledge item '${result.metadata.slug}' (${result.metadata.scope}, file '${result.file}', pinned=${String(result.metadata.pinned)}).`,
              },
            ],
            details: {
              id: result.metadata.id,
              slug: result.metadata.slug,
              scope: result.metadata.scope,
              file: result.file,
              hostPath: result.filePath,
              pinned: result.metadata.pinned,
            },
          };
        } catch (error) {
          return toolErrorResult(errorMessage(error));
        }
      },
    });

    pi.on("input", (event) => {
      if (event.source !== "extension") {
        pendingPlanGate = undefined;
      }
    });

    pi.on("before_agent_start", async (event, ctx) => {
      if (event.messageType !== "custom") {
        pendingPlanGate = undefined;
      }

      const knowledgeEnabled = readPiBrainEnv(options.env, T3_KNOWLEDGE_ENABLED_ENV) !== "0";
      const knowledgeIndex = knowledgeEnabled
        ? await buildKnowledgePromptIndex(knowledgeOptionsFor(ctx)).catch(() => "")
        : "";
      const instructions = buildPiBrainInstructions(knowledgeIndex);

      const sections = event.systemPromptOptions?.sections;
      if (
        sections !== undefined &&
        typeof sections === "object" &&
        event.systemPromptOptions?.forceSystemPrompt === undefined
      ) {
        sections.pi_brain = instructions;
        return undefined;
      }
      return {
        systemPrompt:
          event.systemPrompt.length > 0 ? `${event.systemPrompt}\n\n${instructions}` : instructions,
      };
    });

    pi.on("tool_call", (event) => {
      const pathError = validateToolCallPaths(event.toolName, event.input);
      if (pathError !== undefined) {
        return { block: true, reason: pathError };
      }

      const planGateEnabled = readPiBrainEnv(options.env, T3_PI_BRAIN_PLAN_GATE_ENV) === "1";
      if (
        planGateEnabled &&
        pendingPlanGate !== undefined &&
        WORKSPACE_EDIT_TOOLS.has(event.toolName)
      ) {
        return {
          block: true,
          reason: `Workspace ${event.toolName} is blocked while plan artifact '${pendingPlanGate.name}' (rev ${pendingPlanGate.revision}) is awaiting user feedback. Wait for the user to approve or respond in a follow-up turn, or update the plan with requestFeedback: false.`,
        };
      }
      return undefined;
    });
  };
}

export default function piBrainExtension(pi: PiExtensionAPI): void {
  createPiBrainExtension()(pi);
}

export function resolvePiBrainExtensionPath(): string {
  return NodeURL.fileURLToPath(new URL("./index.ts", import.meta.url));
}

function stripLocalImportsAndExports(source: string): {
  readonly nodeImports: readonly string[];
  readonly body: string;
} {
  const nodeImports: string[] = [];
  const lines = source.split(/\r?\n/);
  const kept: string[] = [];

  let skippingStatement = false;
  for (const line of lines) {
    if (skippingStatement) {
      if (line.includes(";")) {
        skippingStatement = false;
      }
      continue;
    }

    if (/^\s*import\s+\*\s+as\s+Node[A-Za-z0-9_]+\s+from\s+"node:[^"]+";\s*$/.test(line)) {
      if (kept.at(-1)?.trim().startsWith("// oxlint-disable-next-line")) {
        kept.pop();
      }
      nodeImports.push(line.trim());
      continue;
    }

    if (
      /^\s*(?:import|export)\b/.test(line) &&
      !/^\s*export\s+(?:default|const|let|var|function|async|interface|type|class)\b/.test(line)
    ) {
      if (line.includes(";")) {
        if (/from\s+["']\.\/[^"']+["']/.test(line)) {
          continue;
        }
      } else {
        skippingStatement = true;
        continue;
      }
    }

    kept.push(line);
  }

  return { nodeImports, body: kept.join("\n").trim() };
}

export function buildStandalonePiBrainBundle(): string {
  const moduleFiles = ["./schema.ts", "./storage.ts", "./instructions.ts", "./index.ts"] as const;
  const uniqueNodeImports = new Set<string>();
  const bodies: string[] = [];

  for (const relativeFile of moduleFiles) {
    const filePath = NodeURL.fileURLToPath(new URL(relativeFile, import.meta.url));
    const raw = NodeFS.readFileSync(filePath, "utf8");
    const parsed = stripLocalImportsAndExports(raw);
    for (const imp of parsed.nodeImports) {
      uniqueNodeImports.add(imp);
    }
    bodies.push(parsed.body);
  }

  return `${[...uniqueNodeImports].sort().join("\n")}\n\n${bodies.join("\n\n")}\n`;
}
