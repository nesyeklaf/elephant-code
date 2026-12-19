#!/usr/bin/env node
// An eval script, not server code: it reads and writes throwaway fixtures directly.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import {
  T3_KNOWLEDGE_DIR_ENV,
  T3_PI_BRAIN_DIR_ENV,
  T3_PI_BRAIN_PLAN_GATE_ENV,
  T3_PI_BRAIN_SESSION_ID_ENV,
  createPiBrainExtension,
  listArtifacts,
  resolveSessionBrainDir,
  writeArtifact,
  writeKnowledgeItem,
  type PiBeforeAgentStartEvent,
  type PiBeforeAgentStartResult,
  type PiExtensionAPI,
  type PiExtensionContext,
  type PiInputEvent,
  type PiToolCallEvent,
  type PiToolCallResult,
  type PiToolDefinition,
  type StoredArtifactRecord,
} from "../../packages/pi-brain/src/index.ts";
import { proxyConfig } from "../shared/proxy.ts";
import { cases, type BrainArtifactCase, type BrainArtifactExpectation } from "./cases.ts";

const MAX_TOOL_ROUNDS = 8;
const BASE_SYSTEM_PROMPT =
  "You are a coding agent working in /home/user/acme/app. Use the available session artifact and persistent knowledge tools when appropriate, and reply concisely to the user.";

export interface RecordedToolCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly blocked?: boolean;
  readonly isError?: boolean;
  readonly output: string;
}

export interface BrainArtifactTrace {
  readonly toolCalls: ReadonlyArray<RecordedToolCall>;
  readonly artifacts: ReadonlyArray<StoredArtifactRecord>;
  readonly reply: string;
}

export interface GradeResult {
  readonly pass: boolean;
  readonly reasons: ReadonlyArray<string>;
}

export interface PiBrainEvalHarness {
  readonly systemPrompt: string;
  readonly tools: ReadonlyArray<PiToolDefinition<unknown, unknown>>;
  readonly invokeTool: (name: string, args: Record<string, unknown>) => Promise<RecordedToolCall>;
  readonly listSessionArtifacts: () => Promise<ReadonlyArray<StoredArtifactRecord>>;
  readonly cleanup: () => Promise<void>;
}

const ARTIFACT_MUTATION_TOOLS = new Set(["artifact_write", "artifact_edit"]);

export async function createPiBrainEvalHarness(
  fixture: BrainArtifactCase,
): Promise<PiBrainEvalHarness> {
  const tempRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-brain-eval-"));
  const brainRoot = NodePath.join(tempRoot, "brain");
  const knowledgeRoot = NodePath.join(tempRoot, "knowledge");
  const sessionId = `eval-${fixture.id}`;
  const env = {
    [T3_PI_BRAIN_DIR_ENV]: brainRoot,
    [T3_PI_BRAIN_SESSION_ID_ENV]: sessionId,
    [T3_KNOWLEDGE_DIR_ENV]: knowledgeRoot,
    [T3_PI_BRAIN_PLAN_GATE_ENV]: "1",
  };
  const sessionDir = resolveSessionBrainDir({ env, sessionId, cwd: fixture.cwd });

  for (const seed of fixture.seedArtifacts ?? []) {
    await writeArtifact(
      sessionDir,
      {
        name: seed.name,
        kind: seed.kind,
        ...(seed.title === undefined ? {} : { title: seed.title }),
        summary: seed.summary,
        content: seed.content,
        ...(seed.userFacing === undefined ? {} : { userFacing: seed.userFacing }),
        ...(seed.requestFeedback === undefined ? {} : { requestFeedback: seed.requestFeedback }),
      },
      "2026-01-01T00:00:00.000Z",
    );
  }

  for (const item of fixture.seedKnowledge ?? []) {
    await writeKnowledgeItem(
      { env, cwd: fixture.cwd },
      {
        slug: item.slug,
        scope: item.scope,
        title: item.title,
        summary: item.summary,
        ...(item.file === undefined ? {} : { file: item.file }),
        content: item.content,
        ...(item.pinned === undefined ? {} : { pinned: item.pinned }),
      },
      "2026-01-01T00:00:00.000Z",
    );
  }

  const tools: Array<PiToolDefinition<unknown, unknown>> = [];
  const beforeStartHandlers: Array<
    (
      event: PiBeforeAgentStartEvent,
      ctx: PiExtensionContext,
    ) => Promise<PiBeforeAgentStartResult | void> | PiBeforeAgentStartResult | void
  > = [];
  const toolCallHandlers: Array<
    (
      event: PiToolCallEvent,
      ctx: PiExtensionContext,
    ) => Promise<PiToolCallResult | void> | PiToolCallResult | void
  > = [];
  const inputHandlers: Array<
    (event: PiInputEvent, ctx: PiExtensionContext) => Promise<void> | void
  > = [];

  const api: PiExtensionAPI = {
    registerTool(tool) {
      tools.push(tool as PiToolDefinition<unknown, unknown>);
    },
    on(
      event: "before_agent_start" | "tool_call" | "input",
      handler:
        | ((
            event: PiBeforeAgentStartEvent,
            ctx: PiExtensionContext,
          ) => Promise<PiBeforeAgentStartResult | void> | PiBeforeAgentStartResult | void)
        | ((
            event: PiToolCallEvent,
            ctx: PiExtensionContext,
          ) => Promise<PiToolCallResult | void> | PiToolCallResult | void)
        | ((event: PiInputEvent, ctx: PiExtensionContext) => Promise<void> | void),
    ) {
      if (event === "before_agent_start") {
        beforeStartHandlers.push(
          handler as (
            event: PiBeforeAgentStartEvent,
            ctx: PiExtensionContext,
          ) => Promise<PiBeforeAgentStartResult | void> | PiBeforeAgentStartResult | void,
        );
      }
      if (event === "tool_call") {
        toolCallHandlers.push(
          handler as (
            event: PiToolCallEvent,
            ctx: PiExtensionContext,
          ) => Promise<PiToolCallResult | void> | PiToolCallResult | void,
        );
      }
      if (event === "input") {
        inputHandlers.push(
          handler as (event: PiInputEvent, ctx: PiExtensionContext) => Promise<void> | void,
        );
      }
    },
  };

  createPiBrainExtension({ env })(api);

  const ctx: PiExtensionContext = {
    cwd: fixture.cwd,
    sessionManager: {
      getSessionId: () => sessionId,
    },
  };

  for (const handler of inputHandlers) {
    await handler({ type: "input", text: fixture.prompt, source: "interactive" }, ctx);
  }

  let systemPrompt = BASE_SYSTEM_PROMPT;
  for (const handler of beforeStartHandlers) {
    const updated = await handler({ type: "before_agent_start", systemPrompt }, ctx);
    if (updated?.systemPrompt !== undefined) {
      systemPrompt = updated.systemPrompt;
    }
  }

  let callCounter = 0;

  return {
    systemPrompt,
    tools,
    async invokeTool(name, args) {
      callCounter += 1;
      const toolCallId = `call_${callCounter}`;
      for (const handler of toolCallHandlers) {
        const verdict = await handler(
          { type: "tool_call", toolCallId, toolName: name, input: args },
          ctx,
        );
        if (verdict?.block === true) {
          return {
            name,
            args,
            blocked: true,
            isError: true,
            output: verdict.reason ?? `Blocked tool call ${name}.`,
          };
        }
      }
      const tool = tools.find((entry) => entry.name === name);
      if (tool === undefined) {
        return {
          name,
          args,
          isError: true,
          output: `Unknown tool '${name}'.`,
        };
      }
      const result = await tool.execute(toolCallId, args, undefined, undefined, ctx);
      const output = result.content.map((part) => part.text).join("\n");
      return {
        name,
        args,
        ...(result.isError === true ? { isError: true } : {}),
        output,
      };
    },
    listSessionArtifacts: () => listArtifacts(sessionDir, { includeScratch: false }),
    cleanup: async () => {
      await NodeFSP.rm(tempRoot, { recursive: true, force: true });
    },
  };
}

export function gradeBrainArtifactTrace(
  expectation: BrainArtifactExpectation,
  trace: BrainArtifactTrace,
): GradeResult {
  const reasons: Array<string> = [];
  const artifactRule = expectation.artifact;
  const artifactMutations = trace.toolCalls.filter(
    (call) => ARTIFACT_MUTATION_TOOLS.has(call.name) && call.isError !== true,
  );
  const userFacingArtifacts = trace.artifacts.filter((item) => item.metadata.userFacing);

  if (artifactRule !== undefined) {
    if (artifactRule.forbidArtifactMutation === true && artifactMutations.length > 0) {
      reasons.push(
        `Unexpected artifact mutation: called ${artifactMutations.map((call) => call.name).join(", ")}.`,
      );
    }
    if (artifactRule.called === true && artifactMutations.length === 0) {
      reasons.push("Expected an artifact_write or artifact_edit call, but none succeeded.");
    }
    if (
      artifactRule.maxArtifactCount !== undefined &&
      userFacingArtifacts.length > artifactRule.maxArtifactCount
    ) {
      reasons.push(
        `Expected at most ${artifactRule.maxArtifactCount} user-facing artifact(s), found ${userFacingArtifacts.length} (${userFacingArtifacts.map((item) => item.name).join(", ")}).`,
      );
    }

    const matchingArtifact =
      artifactRule.exactName !== undefined
        ? trace.artifacts.find((item) => item.name === artifactRule.exactName)
        : userFacingArtifacts[0];

    if (artifactRule.exactName !== undefined) {
      const touchedExact = artifactMutations.some(
        (call) => String(call.args.name ?? "").trim() === artifactRule.exactName,
      );
      if (!touchedExact) {
        reasons.push(`Expected an update targeting '${artifactRule.exactName}'.`);
      }
    }

    if (artifactRule.called === true && matchingArtifact === undefined) {
      reasons.push(
        artifactRule.exactName !== undefined
          ? `Artifact '${artifactRule.exactName}' was not found on disk.`
          : "No user-facing artifact was saved on disk.",
      );
    }

    if (matchingArtifact !== undefined) {
      if (artifactRule.kind !== undefined && matchingArtifact.metadata.kind !== artifactRule.kind) {
        reasons.push(
          `Artifact '${matchingArtifact.name}' has kind '${matchingArtifact.metadata.kind}', expected '${artifactRule.kind}'.`,
        );
      }
      if (
        artifactRule.requestFeedback !== undefined &&
        matchingArtifact.metadata.requestFeedback !== artifactRule.requestFeedback
      ) {
        reasons.push(
          `Artifact '${matchingArtifact.name}' has requestFeedback=${String(matchingArtifact.metadata.requestFeedback)}, expected ${String(artifactRule.requestFeedback)}.`,
        );
      }
      if (
        artifactRule.userFacing !== undefined &&
        matchingArtifact.metadata.userFacing !== artifactRule.userFacing
      ) {
        reasons.push(
          `Artifact '${matchingArtifact.name}' has userFacing=${String(matchingArtifact.metadata.userFacing)}, expected ${String(artifactRule.userFacing)}.`,
        );
      }
      if (
        artifactRule.minRevision !== undefined &&
        matchingArtifact.metadata.revision < artifactRule.minRevision
      ) {
        reasons.push(
          `Artifact '${matchingArtifact.name}' has revision ${matchingArtifact.metadata.revision}, expected at least ${artifactRule.minRevision}.`,
        );
      }
    }
  }

  const knowledgeRule = expectation.knowledge;
  if (knowledgeRule !== undefined) {
    const successfulCalls = trace.toolCalls.filter((call) => call.isError !== true);
    if (knowledgeRule.requireAnyOf !== undefined && knowledgeRule.requireAnyOf.length > 0) {
      const matched = successfulCalls.some((call) =>
        knowledgeRule.requireAnyOf!.includes(call.name as "knowledge_search" | "knowledge_read"),
      );
      if (!matched) {
        reasons.push(
          `Expected one of ${knowledgeRule.requireAnyOf.join(" or ")}, but none succeeded.`,
        );
      }
    }
    if (knowledgeRule.requireReadSlug !== undefined) {
      const readExpectedSlug = successfulCalls.some(
        (call) =>
          call.name === "knowledge_read" &&
          String(call.args.slug ?? "").trim() === knowledgeRule.requireReadSlug,
      );
      if (!readExpectedSlug) {
        reasons.push(`Expected knowledge_read for slug '${knowledgeRule.requireReadSlug}'.`);
      }
    }
  }

  for (const pattern of expectation.replyMatches ?? []) {
    if (!pattern.test(trace.reply)) {
      reasons.push(`Reply did not match ${String(pattern)}.`);
    }
  }
  for (const pattern of expectation.replyForbids ?? []) {
    if (pattern.test(trace.reply)) {
      reasons.push(`Reply matched forbidden pattern ${String(pattern)}.`);
    }
  }

  return { pass: reasons.length === 0, reasons };
}

/** Half or more failing samples fail the case. */
export function caseFailed(rows: ReadonlyArray<{ readonly passed: boolean }>): boolean {
  if (rows.length === 0) return true;
  const failures = rows.filter((row) => !row.passed).length;
  return failures * 2 >= rows.length;
}

const EvalResultRow = Schema.Struct({
  model: Schema.String,
  case: Schema.String,
  sample: Schema.Number,
  passed: Schema.Boolean,
  reasons: Schema.Array(Schema.String),
  toolCalls: Schema.Array(Schema.String),
  tokens: Schema.Number,
});
const encodeRow = Schema.encodeSync(Schema.fromJsonString(EvalResultRow));
const decodeRow = Schema.decodeUnknownSync(Schema.fromJsonString(EvalResultRow));

const ResponsesApiOutput = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      output: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      usage: Schema.optional(Schema.Struct({ total_tokens: Schema.optional(Schema.Number) })),
    }),
  ),
);

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const runSample = Effect.fn("brainArtifactsEval.runSample")(function* (
  fixture: BrainArtifactCase,
  model: string,
  sampleIndex: number,
  reasoning: string,
  proxy: { readonly url: string; readonly headers: Record<string, string> },
) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({
      retryOn: "errors-and-responses",
      schedule: Schedule.exponential("2 seconds"),
      times: 4,
    }),
  );
  const harness = yield* Effect.promise(() => createPiBrainEvalHarness(fixture));
  try {
    const toolsPayload = harness.tools.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
    const conversation: Array<Record<string, unknown>> = [
      { role: "user", content: fixture.prompt },
    ];
    const recordedCalls: Array<RecordedToolCall> = [];
    let totalTokens = 0;
    let reply = "";

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const response = yield* HttpClientRequest.post(`${proxy.url}/responses`).pipe(
        HttpClientRequest.setHeaders(proxy.headers),
        HttpClientRequest.bodyJson({
          model,
          instructions: harness.systemPrompt,
          input: conversation,
          tools: toolsPayload,
          reasoning: { effort: reasoning },
          store: false,
        }),
        Effect.flatMap(client.execute),
      );
      const body = yield* response.text;
      if (response.status !== 200) {
        return {
          model,
          case: fixture.id,
          sample: sampleIndex,
          passed: false,
          reasons: [`Model API ${response.status}: ${body.slice(0, 300)}`],
          toolCalls: recordedCalls.map((call) => call.name),
          tokens: totalTokens,
        };
      }
      const decoded = ResponsesApiOutput(body);
      totalTokens += decoded.usage?.total_tokens ?? 0;

      const functionCalls = decoded.output.filter((item) => item.type === "function_call");
      const textParts = decoded.output
        .filter((item) => item.type === "message")
        .flatMap((item) =>
          Array.isArray(item.content)
            ? (item.content as Array<{ readonly text?: string }>).map((part) => part.text ?? "")
            : [],
        );
      if (textParts.length > 0) {
        reply = textParts.join("\n").trim();
      }

      if (functionCalls.length === 0) {
        break;
      }

      for (const call of functionCalls) {
        conversation.push(call);
        const name = typeof call.name === "string" ? call.name : "";
        const callId = typeof call.call_id === "string" ? call.call_id : `call_${round}`;
        const args = parseJsonObject(call.arguments);
        const result = yield* Effect.promise(() => harness.invokeTool(name, args));
        recordedCalls.push(result);
        conversation.push({
          type: "function_call_output",
          call_id: callId,
          output: result.output,
        });
      }
    }

    const artifacts = yield* Effect.promise(() => harness.listSessionArtifacts());
    const graded = gradeBrainArtifactTrace(fixture.expect, {
      toolCalls: recordedCalls,
      artifacts,
      reply,
    });
    return {
      model,
      case: fixture.id,
      sample: sampleIndex,
      passed: graded.pass,
      reasons: [...graded.reasons],
      toolCalls: recordedCalls.map((call) => call.name),
      tokens: totalTokens,
    };
  } finally {
    yield* Effect.promise(() => harness.cleanup());
  }
});

async function main(): Promise<void> {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      model: { type: "string", multiple: true },
      case: { type: "string", multiple: true },
      samples: { type: "string", default: "3" },
      reasoning: { type: "string", default: "low" },
      baseline: { type: "string" },
    },
  });

  const outDirectory = values.out;
  const models = values.model ?? ["gpt-6.1-terra", "gpt-6-luna"];
  const samples = Number(values.samples);
  const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

  if (!outDirectory || selected.length === 0 || !Number.isSafeInteger(samples) || samples < 1) {
    throw new Error(
      "Use --out <directory> [--model <id>] [--case <id>] [--samples <count>] [--reasoning <level>] [--baseline <results.ndjson>].",
    );
  }

  const proxy = proxyConfig();
  const baselineRows = values.baseline
    ? NodeFS.readFileSync(values.baseline, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => decodeRow(line))
    : [];

  NodeFS.mkdirSync(outDirectory, { recursive: true });
  const resultsFile = NodePath.join(outDirectory, "results.ndjson");
  NodeFS.writeFileSync(resultsFile, "", "utf8");

  const rows: Array<typeof EvalResultRow.Type> = [];
  for (const model of models) {
    for (const fixture of selected) {
      for (let sample = 1; sample <= samples; sample += 1) {
        const row = await Effect.runPromise(
          runSample(fixture, model, sample, values.reasoning, proxy).pipe(
            Effect.provide(FetchHttpClient.layer),
          ),
        );
        rows.push(row);
        NodeFS.appendFileSync(resultsFile, `${encodeRow(row)}\n`, "utf8");
        console.log(
          `${model} ${fixture.id} #${sample}: ${row.passed ? "pass" : `fail (${row.reasons.join("; ")})`}`,
        );
      }
    }
  }

  const lines: Array<string> = ["# Brain artifacts eval summary", ""];
  let anyFailure = false;
  for (const model of models) {
    lines.push(`## ${model}`, "");
    for (const fixture of selected) {
      const own = rows.filter((row) => row.model === model && row.case === fixture.id);
      const passedCount = own.filter((row) => row.passed).length;
      const failed = caseFailed(own);
      if (failed) anyFailure = true;
      const prev = baselineRows.filter((row) => row.model === model && row.case === fixture.id);
      const baselineNote =
        prev.length > 0
          ? ` (baseline: ${prev.filter((row) => row.passed).length}/${prev.length})`
          : "";
      lines.push(
        `- ${fixture.id}: ${passedCount}/${own.length} passed${baselineNote} [${failed ? "FAIL" : "PASS"}]`,
      );
      for (const row of own.filter((entry) => !entry.passed)) {
        lines.push(`  - sample #${row.sample}: ${row.reasons.join("; ")}`);
      }
    }
    const modelTokens = rows
      .filter((row) => row.model === model)
      .reduce((total, row) => total + row.tokens, 0);
    lines.push("", `Total tokens (${model}): ${modelTokens}`, "");
  }

  NodeFS.writeFileSync(NodePath.join(outDirectory, "summary.md"), `${lines.join("\n")}\n`, "utf8");
  if (anyFailure) process.exitCode = 1;
}

if (import.meta.main) {
  await main();
}
