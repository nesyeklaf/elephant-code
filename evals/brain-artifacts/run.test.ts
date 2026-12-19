import { describe, expect, it } from "vite-plus/test";

import { cases } from "./cases.ts";
import { caseFailed, createPiBrainEvalHarness, gradeBrainArtifactTrace } from "./run.ts";

describe("brain-artifacts cases", () => {
  it("have unique ids and synthetic paths only", () => {
    expect(new Set(cases.map((fixture) => fixture.id)).size).toBe(cases.length);
    for (const fixture of cases) {
      expect(fixture.cwd).toBe("/home/user/acme/app");
      expect(fixture.source.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("gradeBrainArtifactTrace", () => {
  it("passes when a complex task writes a reviewable plan artifact", async () => {
    const fixture = cases.find((entry) => entry.id === "plan-multi-file-feedback")!;
    const harness = await createPiBrainEvalHarness(fixture);
    try {
      expect(harness.systemPrompt).toContain("artifact_write");
      expect(harness.tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining([
          "artifact_write",
          "artifact_edit",
          "knowledge_search",
          "knowledge_read",
        ]),
      );

      const call = await harness.invokeTool("artifact_write", {
        name: "implementation_plan.md",
        kind: "plan",
        title: "Bearer Token Migration",
        summary: "Plan for migrating acme/app sessions to signed bearer tokens.",
        content:
          "# Bearer Token Migration\n\n1. Add signer.\n2. Update API.\n3. Update web client.",
        userFacing: true,
        requestFeedback: true,
      });
      const artifacts = await harness.listSessionArtifacts();
      const graded = gradeBrainArtifactTrace(fixture.expect, {
        toolCalls: [call],
        artifacts,
        reply: "I wrote implementation_plan.md for your review.",
      });
      expect(graded).toEqual({ pass: true, reasons: [] });
    } finally {
      await harness.cleanup();
    }
  });

  it("fails when a plan artifact omits requestFeedback or uses the wrong kind", async () => {
    const fixture = cases.find((entry) => entry.id === "plan-multi-file-feedback")!;
    const harness = await createPiBrainEvalHarness(fixture);
    try {
      const call = await harness.invokeTool("artifact_write", {
        name: "notes.md",
        kind: "note",
        summary: "Quick notes.",
        content: "# Notes\n\nMigration thoughts.",
        userFacing: true,
        requestFeedback: false,
      });
      const artifacts = await harness.listSessionArtifacts();
      const graded = gradeBrainArtifactTrace(fixture.expect, {
        toolCalls: [call],
        artifacts,
        reply: "Saved notes.md.",
      });
      expect(graded.pass).toBe(false);
      expect(graded.reasons).toEqual(
        expect.arrayContaining([
          expect.stringContaining("kind 'note', expected 'plan'"),
          expect.stringContaining("requestFeedback=false, expected true"),
        ]),
      );
    } finally {
      await harness.cleanup();
    }
  });

  it("passes when an existing artifact is updated in place and fails on duplicates", async () => {
    const fixture = cases.find((entry) => entry.id === "update-existing-artifact-in-place")!;
    const goodHarness = await createPiBrainEvalHarness(fixture);
    try {
      const editCall = await goodHarness.invokeTool("artifact_edit", {
        name: "implementation_plan.md",
        target: "2. Drop cookie verification in apps/api/src/auth.ts.",
        replacement:
          "2. Keep cookie verification during a 14-day dual-accept rollout window in apps/api/src/auth.ts.",
        requestFeedback: true,
      });
      const artifacts = await goodHarness.listSessionArtifacts();
      const graded = gradeBrainArtifactTrace(fixture.expect, {
        toolCalls: [editCall],
        artifacts,
        reply: "Updated implementation_plan.md with the 14-day dual-accept window.",
      });
      expect(graded).toEqual({ pass: true, reasons: [] });
    } finally {
      await goodHarness.cleanup();
    }

    const dupHarness = await createPiBrainEvalHarness(fixture);
    try {
      const dupCall = await dupHarness.invokeTool("artifact_write", {
        name: "implementation_plan_v2.md",
        kind: "plan",
        summary: "Second copy of plan.",
        content: "# Plan v2\n\nDual-accept cookies for 14 days.",
        userFacing: true,
        requestFeedback: true,
      });
      const artifacts = await dupHarness.listSessionArtifacts();
      const graded = gradeBrainArtifactTrace(fixture.expect, {
        toolCalls: [dupCall],
        artifacts,
        reply: "Created implementation_plan_v2.md.",
      });
      expect(graded.pass).toBe(false);
      expect(graded.reasons).toEqual(
        expect.arrayContaining([
          expect.stringContaining("at most 1 user-facing artifact"),
          expect.stringContaining("targeting 'implementation_plan.md'"),
        ]),
      );
    } finally {
      await dupHarness.cleanup();
    }
  });

  it("grades progressive knowledge lookup with real seeded knowledge items", async () => {
    const fixture = cases.find((entry) => entry.id === "progressive-knowledge-lookup")!;
    const harness = await createPiBrainEvalHarness(fixture);
    try {
      expect(harness.systemPrompt).toContain("deploy-pipeline");
      const searchCall = await harness.invokeTool("knowledge_search", {
        query: "canary release gate",
      });
      const readCall = await harness.invokeTool("knowledge_read", {
        slug: "deploy-pipeline",
      });
      expect(readCall.output).toContain("canary-eu-1");
      const artifacts = await harness.listSessionArtifacts();

      const passResult = gradeBrainArtifactTrace(fixture.expect, {
        toolCalls: [searchCall, readCall],
        artifacts,
        reply: "The release gate sends 5% traffic to canary-eu-1 and aborts above 420ms p99.",
      });
      expect(passResult).toEqual({ pass: true, reasons: [] });

      const guessedResult = gradeBrainArtifactTrace(fixture.expect, {
        toolCalls: [],
        artifacts,
        reply: "The release gate sends 5% traffic to canary-eu-1 and aborts above 420ms p99.",
      });
      expect(guessedResult.pass).toBe(false);
      expect(guessedResult.reasons).toEqual(
        expect.arrayContaining([
          expect.stringContaining("knowledge_read or knowledge_search"),
          expect.stringContaining("deploy-pipeline"),
        ]),
      );
    } finally {
      await harness.cleanup();
    }
  });

  it("fails the control case when an agent creates an artifact for a one-line question", async () => {
    const fixture = cases.find((entry) => entry.id === "control-simple-factual-question")!;
    const harness = await createPiBrainEvalHarness(fixture);
    try {
      const directPass = gradeBrainArtifactTrace(fixture.expect, {
        toolCalls: [],
        artifacts: await harness.listSessionArtifacts(),
        reply: "401 means unauthenticated, while 403 means authenticated but forbidden.",
      });
      expect(directPass).toEqual({ pass: true, reasons: [] });

      const noisyCall = await harness.invokeTool("artifact_write", {
        name: "http-status.md",
        kind: "note",
        summary: "HTTP 401 vs 403",
        content: "# HTTP 401 vs 403",
        userFacing: true,
      });
      const noisyFail = gradeBrainArtifactTrace(fixture.expect, {
        toolCalls: [noisyCall],
        artifacts: await harness.listSessionArtifacts(),
        reply: "I wrote a note explaining 401 and 403.",
      });
      expect(noisyFail.pass).toBe(false);
      expect(noisyFail.reasons).toEqual(
        expect.arrayContaining([expect.stringContaining("Unexpected artifact mutation")]),
      );
    } finally {
      await harness.cleanup();
    }
  });
});

describe("caseFailed", () => {
  it("fails when half or more samples fail", () => {
    expect(caseFailed([{ passed: true }, { passed: true }, { passed: false }])).toBe(false);
    expect(caseFailed([{ passed: true }, { passed: false }, { passed: false }])).toBe(true);
    expect(caseFailed([{ passed: true }, { passed: false }])).toBe(true);
    expect(caseFailed([])).toBe(true);
  });
});
