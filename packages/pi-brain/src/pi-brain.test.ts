// oxlint-disable-next-line effecttsgo/node-builtin-import -- Standalone Pi package has zero Effect dependencies.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Standalone Pi package has zero Effect dependencies.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  MAX_T3_ARTIFACT_DETAILS_BYTES,
  T3_KNOWLEDGE_DIR_ENV,
  T3_KNOWLEDGE_ENABLED_ENV,
  T3_KNOWLEDGE_PROJECT_KEY_ENV,
  T3_KNOWLEDGE_PROMPT_BUDGET_ENV,
  T3_PI_BRAIN_DIR_ENV,
  T3_PI_BRAIN_PLAN_GATE_ENV,
  T3_PI_BRAIN_SESSION_ID_ENV,
  artifactSidecarPath,
  buildKnowledgePromptIndex,
  buildStandalonePiBrainBundle,
  copySessionBrain,
  createPiBrainExtension,
  resolvePiBrainExtensionPath,
  writeKnowledgeItem,
  type PiBeforeAgentStartEvent,
  type PiBeforeAgentStartResult,
  type PiExtensionAPI,
  type PiExtensionContext,
  type PiInputEvent,
  type PiToolCallEvent,
  type PiToolCallResult,
  type PiToolDefinition,
  type T3ArtifactToolDetails,
} from "./index.ts";

class TestPiHarness {
  readonly tools = new Map<string, PiToolDefinition<Record<string, unknown>, unknown>>();
  private readonly beforeAgentStartHandlers: Array<
    (
      event: PiBeforeAgentStartEvent,
      ctx: PiExtensionContext,
    ) => Promise<PiBeforeAgentStartResult | void> | PiBeforeAgentStartResult | void
  > = [];
  private readonly toolCallHandlers: Array<
    (
      event: PiToolCallEvent,
      ctx: PiExtensionContext,
    ) => Promise<PiToolCallResult | void> | PiToolCallResult | void
  > = [];
  private readonly inputHandlers: Array<
    (event: PiInputEvent, ctx: PiExtensionContext) => Promise<void> | void
  > = [];

  readonly api: PiExtensionAPI = {
    registerTool: (tool) => {
      this.tools.set(tool.name, tool as PiToolDefinition<Record<string, unknown>, unknown>);
    },
    on: ((event: string, handler: (...args: never[]) => unknown) => {
      if (event === "before_agent_start") {
        this.beforeAgentStartHandlers.push(
          handler as (
            event: PiBeforeAgentStartEvent,
            ctx: PiExtensionContext,
          ) => Promise<PiBeforeAgentStartResult | void> | PiBeforeAgentStartResult | void,
        );
      } else if (event === "tool_call") {
        this.toolCallHandlers.push(
          handler as (
            event: PiToolCallEvent,
            ctx: PiExtensionContext,
          ) => Promise<PiToolCallResult | void> | PiToolCallResult | void,
        );
      } else if (event === "input") {
        this.inputHandlers.push(
          handler as (event: PiInputEvent, ctx: PiExtensionContext) => Promise<void> | void,
        );
      }
      return () => undefined;
    }) as PiExtensionAPI["on"],
  };

  async callTool<TDetails = unknown>(
    name: string,
    params: Record<string, unknown>,
    ctx: PiExtensionContext,
  ) {
    const tool = this.tools.get(name);
    if (tool === undefined) {
      throw new Error(`Tool '${name}' is not registered.`);
    }
    return tool.execute(`call-${name}`, params, undefined, undefined, ctx) as Promise<{
      readonly content: readonly { readonly type: "text"; readonly text: string }[];
      readonly details?: TDetails;
      readonly isError?: boolean;
    }>;
  }

  async emitBeforeAgentStart(
    event: PiBeforeAgentStartEvent,
    ctx: PiExtensionContext,
  ): Promise<PiBeforeAgentStartResult | undefined> {
    let result: PiBeforeAgentStartResult | undefined;
    for (const handler of this.beforeAgentStartHandlers) {
      const next = await handler(event, ctx);
      if (next !== undefined) result = next;
    }
    return result;
  }

  async emitToolCall(
    event: PiToolCallEvent,
    ctx: PiExtensionContext,
  ): Promise<PiToolCallResult | undefined> {
    for (const handler of this.toolCallHandlers) {
      const next = await handler(event, ctx);
      if (next?.block === true) return next;
    }
    return undefined;
  }

  async emitInput(event: PiInputEvent, ctx: PiExtensionContext): Promise<void> {
    for (const handler of this.inputHandlers) {
      await handler(event, ctx);
    }
  }
}

function makeClock() {
  let step = 0;
  return () => {
    const minutes = String(step % 60).padStart(2, "0");
    const hours = String(10 + Math.floor(step / 60)).padStart(2, "0");
    step += 1;
    return `2026-12-19T${hours}:${minutes}:00.000Z`;
  };
}

describe("@t3tools/pi-brain", () => {
  let tempDir: string;
  let brainDir: string;
  let knowledgeDir: string;
  let workspaceDir: string;
  let ctx: PiExtensionContext;

  beforeEach(async () => {
    tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-brain-test-"));
    brainDir = NodePath.join(tempDir, "brain");
    knowledgeDir = NodePath.join(tempDir, "knowledge");
    workspaceDir = NodePath.join(tempDir, "workspace");
    await NodeFSP.mkdir(workspaceDir, { recursive: true });
    ctx = {
      cwd: workspaceDir,
      sessionManager: {
        getSessionId: () => "sess-alpha",
      },
    };
  });

  afterEach(async () => {
    await NodeFSP.rm(tempDir, { recursive: true, force: true });
  });

  function setupHarness(envOverrides: Record<string, string | undefined> = {}) {
    const harness = new TestPiHarness();
    const env: Record<string, string | undefined> = {
      [T3_PI_BRAIN_DIR_ENV]: brainDir,
      [T3_KNOWLEDGE_DIR_ENV]: knowledgeDir,
      [T3_KNOWLEDGE_PROJECT_KEY_ENV]: "elephant-test",
      ...envOverrides,
    };
    const nextIso = makeClock();
    createPiBrainExtension({ env, now: nextIso })(harness.api);
    return { harness, env };
  }

  it("registers all 7 tools with strict JSON schemas", () => {
    const { harness } = setupHarness();
    expect([...harness.tools.keys()].sort()).toEqual([
      "artifact_edit",
      "artifact_list",
      "artifact_read",
      "artifact_write",
      "knowledge_read",
      "knowledge_search",
      "knowledge_write",
    ]);
    for (const tool of harness.tools.values()) {
      expect(tool.parameters.type).toBe("object");
      expect(tool.parameters.additionalProperties).toBe(false);
    }
  });

  it("writes, edits, reads, and lists artifacts with Antigravity-compatible sidecars and revision tracking", async () => {
    const { harness } = setupHarness();

    const first = await harness.callTool<T3ArtifactToolDetails>(
      "artifact_write",
      {
        name: "plans/auth-refactor.md",
        kind: "plan",
        content: "# Auth Refactor\n\nStep 1: Isolate tokens.\n",
        summary: "Plan to isolate auth token handling.",
        requestFeedback: true,
      },
      ctx,
    );

    expect(first.isError).toBeUndefined();
    const firstDetails = first.details?.t3Artifact;
    expect(firstDetails).toBeDefined();
    expect(firstDetails?.name).toBe("plans/auth-refactor.md");
    expect(firstDetails?.kind).toBe("plan");
    expect(firstDetails?.title).toBe("Auth Refactor");
    expect(firstDetails?.revision).toBe(1);
    expect(firstDetails?.userFacing).toBe(true);
    expect(firstDetails?.requestFeedback).toBe(true);

    const sidecarPath = artifactSidecarPath(firstDetails!.hostPath);
    const sidecarRaw = JSON.parse(await NodeFSP.readFile(sidecarPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(sidecarRaw).toMatchObject({
      summary: "Plan to isolate auth token handling.",
      requestFeedback: true,
      userFacing: true,
      kind: "plan",
      title: "Auth Refactor",
      revision: 1,
    });
    const initialCreatedAt = sidecarRaw.createdAt;
    expect(typeof initialCreatedAt).toBe("string");

    const blockedOverwrite = await harness.callTool(
      "artifact_write",
      {
        name: "plans/auth-refactor.md",
        kind: "plan",
        content: "overwrite attempt",
        summary: "Should fail",
        overwrite: false,
      },
      ctx,
    );
    expect(blockedOverwrite.isError).toBe(true);

    const edited = await harness.callTool<T3ArtifactToolDetails>(
      "artifact_edit",
      {
        name: "plans/auth-refactor.md",
        target: "Step 1: Isolate tokens.",
        replacement: "Step 1: Isolate tokens.\nStep 2: Add refresh rotation.",
        summary: "Added refresh rotation step.",
        requestFeedback: false,
      },
      ctx,
    );
    expect(edited.isError).toBeUndefined();
    expect(edited.details?.t3Artifact.revision).toBe(2);
    expect(edited.details?.t3Artifact.requestFeedback).toBe(false);

    const updatedSidecar = JSON.parse(await NodeFSP.readFile(sidecarPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(updatedSidecar.revision).toBe(2);
    expect(updatedSidecar.createdAt).toBe(initialCreatedAt);
    expect(updatedSidecar.updatedAt).not.toBe(initialCreatedAt);

    const rewritten = await harness.callTool<T3ArtifactToolDetails>(
      "artifact_write",
      {
        name: "plans/auth-refactor.md",
        kind: "plan",
        title: "Auth Refactor v3",
        content: "# Auth Refactor v3\n\nFinal plan.\n",
        summary: "Finalized auth refactor plan.",
      },
      ctx,
    );
    expect(rewritten.details?.t3Artifact.revision).toBe(3);

    const readRes = await harness.callTool(
      "artifact_read",
      { name: "plans/auth-refactor.md" },
      ctx,
    );
    expect(readRes.isError).toBeUndefined();
    expect(readRes.content[0]?.text).toContain("Final plan.");
    expect(readRes.content[0]?.text).toContain("rev 3");

    const listRes = await harness.callTool("artifact_list", {}, ctx);
    expect(listRes.content[0]?.text).toContain("plans/auth-refactor.md");
    expect(listRes.content[0]?.text).toContain("rev 3");
  });

  it("handles scratch/ paths without user-facing cards and hides them from default listings", async () => {
    const { harness } = setupHarness({ [T3_PI_BRAIN_PLAN_GATE_ENV]: "1" });

    const scratchWrite = await harness.callTool<T3ArtifactToolDetails>(
      "artifact_write",
      {
        name: "scratch/probe.md",
        kind: "plan",
        content: "temporary notes",
        summary: "Scratch probe",
        userFacing: true,
        requestFeedback: true,
      },
      ctx,
    );

    expect(scratchWrite.isError).toBeUndefined();
    expect(scratchWrite.details?.t3Artifact.userFacing).toBe(false);
    expect(scratchWrite.details?.t3Artifact.requestFeedback).toBe(false);

    const gateResult = await harness.emitToolCall(
      { toolName: "edit", input: { path: "src/app.ts" } },
      ctx,
    );
    expect(gateResult).toBeUndefined();

    const defaultList = await harness.callTool("artifact_list", {}, ctx);
    expect(defaultList.content[0]?.text).toBe("No artifacts in this session.");

    const withScratch = await harness.callTool("artifact_list", { includeScratch: true }, ctx);
    expect(withScratch.content[0]?.text).toContain("scratch/probe.md");
  });

  it("rejects path traversal and unsafe artifact paths in tools and tool_call guard", async () => {
    const { harness } = setupHarness();
    const badPaths = [
      "../escape.md",
      "plans/../../escape.md",
      "/etc/passwd",
      "C:/secret.md",
      "C:\\secret.md",
      "plans\\nested.md",
      "bad\0name.md",
      "plan.md.metadata.json",
    ];

    for (const badPath of badPaths) {
      const blocked = await harness.emitToolCall(
        { toolName: "artifact_write", input: { name: badPath } },
        ctx,
      );
      expect(blocked?.block).toBe(true);

      const writeErr = await harness.callTool(
        "artifact_write",
        { name: badPath, kind: "note", content: "x", summary: "bad" },
        ctx,
      );
      expect(writeErr.isError).toBe(true);
    }

    const blockedSlug = await harness.emitToolCall(
      { toolName: "knowledge_read", input: { slug: "../outside" } },
      ctx,
    );
    expect(blockedSlug?.block).toBe(true);
  });

  it("keeps details.t3Artifact strictly under 4 KiB without markdown body content", async () => {
    const { harness } = setupHarness();
    const largeContent = `# Big Report\n\n${"line-body-payload ".repeat(2_000)}`;
    const giantSummary = "S".repeat(8_000);

    const result = await harness.callTool<T3ArtifactToolDetails>(
      "artifact_write",
      {
        name: "report.md",
        kind: "report",
        content: largeContent,
        summary: giantSummary,
      },
      ctx,
    );

    expect(result.isError).toBeUndefined();
    const serialized = JSON.stringify(result.details);
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThan(MAX_T3_ARTIFACT_DETAILS_BYTES);
    expect(serialized).not.toContain("line-body-payload");
    expect(Object.keys(result.details!.t3Artifact).sort()).toEqual([
      "hostPath",
      "kind",
      "name",
      "requestFeedback",
      "revision",
      "summary",
      "title",
      "updatedAt",
      "userFacing",
    ]);
  });

  it("copies session brain files for thread forks via copySessionBrain", async () => {
    const { harness } = setupHarness({ [T3_PI_BRAIN_SESSION_ID_ENV]: "parent-session" });
    await harness.callTool(
      "artifact_write",
      {
        name: "walkthrough.md",
        kind: "walkthrough",
        content: "# Walkthrough\nDone.",
        summary: "Walkthrough summary",
      },
      ctx,
    );
    await harness.callTool(
      "artifact_write",
      {
        name: "scratch/tmp.txt",
        kind: "note",
        content: "scratch data",
        summary: "Scratch",
      },
      ctx,
    );

    const sourceDir = NodePath.join(brainDir, "parent-session");
    const targetDir = NodePath.join(brainDir, "forked-session");
    const copied = await copySessionBrain(sourceDir, targetDir);

    expect(copied.copiedFiles).toBe(4);
    expect(await NodeFSP.readFile(NodePath.join(targetDir, "walkthrough.md"), "utf8")).toBe(
      "# Walkthrough\nDone.",
    );
    expect(
      await NodeFSP.readFile(NodePath.join(targetDir, "walkthrough.md.metadata.json"), "utf8"),
    ).toContain("Walkthrough summary");
    expect(await NodeFSP.readFile(NodePath.join(targetDir, "scratch", "tmp.txt"), "utf8")).toBe(
      "scratch data",
    );
  });

  it("writes, merges, reads, and searches knowledge items with pinned/archived semantics", async () => {
    const { harness, env } = setupHarness();

    await harness.callTool(
      "knowledge_write",
      {
        slug: "windows-builds",
        scope: "project",
        title: "Windows Elephant Build",
        summary: "Build Elephant via vp run build:elephant.",
        content: "Always run vp run build:elephant from a clean checkout on Windows.",
        pinned: true,
        sourceThreadId: "thread-1",
      },
      ctx,
    );

    await harness.callTool(
      "knowledge_write",
      {
        slug: "windows-builds",
        scope: "project",
        title: "Windows Elephant Build",
        summary: "Build Elephant via vp run build:elephant and check staging.",
        file: "staging.md",
        content: "Verify stage-elephant.ts checks before packaging.",
        sourceThreadId: "thread-2",
      },
      ctx,
    );

    await harness.callTool(
      "knowledge_write",
      {
        slug: "unpinned-build-note",
        scope: "project",
        title: "General Build Tip",
        summary: "Unpinned build note mentioning Elephant.",
        content: "Elephant build tip without pinning.",
      },
      ctx,
    );

    await harness.callTool(
      "knowledge_write",
      {
        slug: "global-git-style",
        scope: "global",
        title: "Global Commit Style",
        summary: "Conventional commit titles for Elephant and T3.",
        content: "Use plain conventional commit titles.",
      },
      ctx,
    );

    const archivedRes = await writeKnowledgeItem(
      { env, cwd: workspaceDir },
      {
        slug: "legacy-build",
        scope: "project",
        title: "Legacy Build",
        summary: "Old archived Elephant build steps.",
        content: "Archived Elephant build instructions.",
      },
      "2026-12-19T12:00:00.000Z",
    );
    const archivedMetaPath = NodePath.join(archivedRes.itemDir, "metadata.json");
    const archivedMeta = JSON.parse(await NodeFSP.readFile(archivedMetaPath, "utf8")) as Record<
      string,
      unknown
    >;
    archivedMeta.archived = true;
    await NodeFSP.writeFile(archivedMetaPath, JSON.stringify(archivedMeta, null, 2), "utf8");

    const readDefault = await harness.callTool("knowledge_read", { slug: "windows-builds" }, ctx);
    expect(readDefault.isError).toBeUndefined();
    expect(readDefault.content[0]?.text).toContain("vp run build:elephant");
    expect(readDefault.content[0]?.text).toContain("overview.md, staging.md");

    const readSibling = await harness.callTool(
      "knowledge_read",
      { slug: "windows-builds", file: "staging.md" },
      ctx,
    );
    expect(readSibling.content[0]?.text).toContain("stage-elephant.ts");

    const metaDisk = JSON.parse(
      await NodeFSP.readFile(
        NodePath.join(knowledgeDir, "project", "elephant-test", "windows-builds", "metadata.json"),
        "utf8",
      ),
    ) as { sourceThreadIds: string[]; pinned: boolean; artifactFiles: { name: string }[] };
    expect(metaDisk.pinned).toBe(true);
    expect(metaDisk.sourceThreadIds).toEqual(["thread-1", "thread-2"]);
    expect(metaDisk.artifactFiles.map((entry) => entry.name)).toEqual([
      "overview.md",
      "staging.md",
    ]);

    const searchDefault = await harness.callTool("knowledge_search", { query: "Elephant" }, ctx);
    const searchText = searchDefault.content[0]?.text ?? "";
    expect(searchText).toContain("windows-builds");
    expect(searchText).toContain("unpinned-build-note");
    expect(searchText).toContain("global-git-style");
    expect(searchText).not.toContain("legacy-build");
    expect(searchText.indexOf("windows-builds")).toBeLessThan(
      searchText.indexOf("unpinned-build-note"),
    );

    const searchWithArchived = await harness.callTool(
      "knowledge_search",
      { query: "Elephant", includeArchived: true },
      ctx,
    );
    expect(searchWithArchived.content[0]?.text).toContain("legacy-build");
  });

  it("orders and budgets buildKnowledgePromptIndex by priority and token limit", async () => {
    const env: Record<string, string | undefined> = {
      [T3_KNOWLEDGE_DIR_ENV]: knowledgeDir,
      [T3_KNOWLEDGE_PROJECT_KEY_ENV]: "budget-proj",
      [T3_KNOWLEDGE_PROMPT_BUDGET_ENV]: "95",
    };

    await writeKnowledgeItem(
      { env, cwd: workspaceDir },
      {
        slug: "global-active",
        scope: "global",
        title: "Global Active",
        summary: "Global unpinned knowledge item with extra context text.",
        content: "Body",
      },
      "2026-12-19T10:04:00.000Z",
    );
    await writeKnowledgeItem(
      { env, cwd: workspaceDir },
      {
        slug: "global-pinned",
        scope: "global",
        title: "Global Pinned",
        summary: "Global pinned knowledge item with important standards.",
        content: "Body",
        pinned: true,
      },
      "2026-12-19T10:03:00.000Z",
    );
    await writeKnowledgeItem(
      { env, cwd: workspaceDir },
      {
        slug: "project-active",
        scope: "project",
        title: "Project Active",
        summary: "Project unpinned knowledge item for repo layout.",
        content: "Body",
      },
      "2026-12-19T10:02:00.000Z",
    );
    await writeKnowledgeItem(
      { env, cwd: workspaceDir },
      {
        slug: "project-pinned",
        scope: "project",
        title: "Project Pinned",
        summary: "Project pinned invariant that must appear first.",
        content: "Body",
        pinned: true,
      },
      "2026-12-19T10:01:00.000Z",
    );

    const fullIndex = await buildKnowledgePromptIndex(
      { env, cwd: workspaceDir },
      { tokenBudget: 1_500 },
    );
    const pPinned = fullIndex.indexOf("project-pinned");
    const pActive = fullIndex.indexOf("project-active");
    const gPinned = fullIndex.indexOf("global-pinned");
    const gActive = fullIndex.indexOf("global-active");
    expect(pPinned).toBeGreaterThanOrEqual(0);
    expect(pPinned).toBeLessThan(pActive);
    expect(pActive).toBeLessThan(gPinned);
    expect(gPinned).toBeLessThan(gActive);

    const budgetedIndex = await buildKnowledgePromptIndex({ env, cwd: workspaceDir });
    expect(budgetedIndex.length).toBeLessThanOrEqual(95 * 4);
    expect(budgetedIndex).toContain("project-pinned");
    expect(budgetedIndex).toContain("more knowledge items");
  });

  it("injects instructions and knowledge index on before_agent_start via sections or fallback", async () => {
    const { harness } = setupHarness();
    await harness.callTool(
      "knowledge_write",
      {
        slug: "arch-notes",
        scope: "project",
        title: "Architecture Notes",
        summary: "Core architecture invariants.",
        content: "Details here.",
        pinned: true,
      },
      ctx,
    );

    const sections: Record<string, string> = {};
    const sectionResult = await harness.emitBeforeAgentStart(
      {
        messageType: "user",
        systemPrompt: "Base prompt",
        systemPromptOptions: { sections },
      },
      ctx,
    );
    expect(sectionResult).toBeUndefined();
    expect(sections.pi_brain).toContain("Session Artifacts");
    expect(sections.pi_brain).toContain("arch-notes");

    const fallbackResult = await harness.emitBeforeAgentStart(
      {
        messageType: "user",
        systemPrompt: "Base prompt",
      },
      ctx,
    );
    expect(fallbackResult?.systemPrompt).toContain("Base prompt");
    expect(fallbackResult?.systemPrompt).toContain("arch-notes");

    const disabled = setupHarness({ [T3_KNOWLEDGE_ENABLED_ENV]: "0" });
    const disabledSections: Record<string, string> = {};
    await disabled.harness.emitBeforeAgentStart(
      {
        messageType: "user",
        systemPrompt: "Base prompt",
        systemPromptOptions: { sections: disabledSections },
      },
      ctx,
    );
    expect(disabledSections.pi_brain).toContain("Session Artifacts");
    expect(disabledSections.pi_brain).not.toContain("arch-notes");
  });

  it("enforces tool_call plan-gate until user follow-up turn when T3_PI_BRAIN_PLAN_GATE=1", async () => {
    const { harness } = setupHarness({ [T3_PI_BRAIN_PLAN_GATE_ENV]: "1" });

    await harness.emitBeforeAgentStart({ messageType: "user", systemPrompt: "Base" }, ctx);

    await harness.callTool(
      "artifact_write",
      {
        name: "plan.md",
        kind: "plan",
        content: "# Implementation Plan\n1. Update module",
        summary: "Implementation plan awaiting approval.",
        requestFeedback: true,
      },
      ctx,
    );

    const blockedEdit = await harness.emitToolCall(
      { toolName: "edit", input: { path: "src/index.ts" } },
      ctx,
    );
    expect(blockedEdit?.block).toBe(true);
    expect(blockedEdit?.reason).toContain("plan.md");

    const blockedWrite = await harness.emitToolCall(
      { toolName: "write", input: { path: "src/new.ts" } },
      ctx,
    );
    expect(blockedWrite?.block).toBe(true);

    const allowedRead = await harness.emitToolCall(
      { toolName: "read", input: { path: "src/index.ts" } },
      ctx,
    );
    expect(allowedRead).toBeUndefined();

    await harness.emitBeforeAgentStart({ messageType: "user", systemPrompt: "Base" }, ctx);

    const allowedAfterApproval = await harness.emitToolCall(
      { toolName: "edit", input: { path: "src/index.ts" } },
      ctx,
    );
    expect(allowedAfterApproval).toBeUndefined();

    const ungated = setupHarness({ [T3_PI_BRAIN_PLAN_GATE_ENV]: "0" });
    await ungated.harness.callTool(
      "artifact_write",
      {
        name: "plan.md",
        kind: "plan",
        content: "# Plan",
        summary: "Plan",
        requestFeedback: true,
      },
      ctx,
    );
    const allowedWhenOff = await ungated.harness.emitToolCall(
      { toolName: "edit", input: { path: "src/index.ts" } },
      ctx,
    );
    expect(allowedWhenOff).toBeUndefined();
  });

  it("produces a self-contained standalone extension bundle that imports and executes cleanly", async () => {
    expect(resolvePiBrainExtensionPath()).toMatch(/index\.ts$/);
    const bundle = buildStandalonePiBrainBundle();
    expect(bundle).toContain("export default function piBrainExtension");
    expect(bundle).not.toMatch(/from\s+["']\.\/[^"']+["']/);
    expect(bundle).not.toMatch(/from\s+["']@t3tools\//);

    const bundlePath = NodePath.join(tempDir, "pi-brain-standalone.ts");
    await NodeFSP.writeFile(bundlePath, bundle, "utf8");
    const loaded = (await import(NodeURL.pathToFileURL(bundlePath).href)) as {
      readonly default: (pi: PiExtensionAPI) => void;
      readonly createPiBrainExtension: typeof createPiBrainExtension;
    };
    expect(typeof loaded.default).toBe("function");

    const standaloneHarness = new TestPiHarness();
    loaded.createPiBrainExtension({
      env: {
        [T3_PI_BRAIN_DIR_ENV]: brainDir,
        [T3_KNOWLEDGE_DIR_ENV]: knowledgeDir,
      },
      now: makeClock(),
    })(standaloneHarness.api);
    expect(standaloneHarness.tools.size).toBe(7);

    const res = await standaloneHarness.callTool<T3ArtifactToolDetails>(
      "artifact_write",
      {
        name: "standalone.md",
        kind: "note",
        content: "# Standalone\nWorks.",
        summary: "Standalone bundle test.",
      },
      ctx,
    );
    expect(res.isError).toBeUndefined();
    expect(res.details?.t3Artifact.name).toBe("standalone.md");
  });
});
