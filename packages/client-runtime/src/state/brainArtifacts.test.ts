import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProviderDriverKind,
  RunId,
  ThreadArtifactId,
  ThreadId,
  type ThreadArtifact,
} from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { createBrainArtifactsEnvironmentAtoms } from "./brainArtifacts.ts";
import { hasActionableThreadArtifact, threadArtifactsOf } from "./models.ts";

describe("brainArtifacts client-runtime", () => {
  it("gates artifact and knowledge RPC commands with CLIENT_GUARDED_RPC_SCOPES", () => {
    const runtime = Atom.runtime(
      Layer.empty as unknown as Layer.Layer<EnvironmentRegistry.EnvironmentRegistry>,
    );
    const atoms = createBrainArtifactsEnvironmentAtoms(runtime);

    expect(atoms.listArtifacts.requiredScopes()).toEqual([AuthOrchestrationReadScope]);
    expect(atoms.approveArtifact.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
    expect(atoms.listKnowledge.requiredScopes()).toEqual([AuthOrchestrationReadScope]);
    expect(atoms.readKnowledge.requiredScopes()).toEqual([AuthOrchestrationReadScope]);
    expect(atoms.searchKnowledge.requiredScopes()).toEqual([AuthOrchestrationReadScope]);
    expect(atoms.writeKnowledge.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
    expect(atoms.updateKnowledgeMeta.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
    expect(atoms.deleteKnowledge.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
    expect(atoms.distillKnowledgeNow.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);

    const envId = EnvironmentId.make("env-1");
    expect(atoms.approveArtifact.permissionAtom(envId)).toBeDefined();
    expect(atoms.writeKnowledge.permissionAtom(envId)).toBeDefined();
  });

  it("derives thread artifacts and actionable feedback state from projections", () => {
    expect(threadArtifactsOf(null)).toEqual([]);
    expect(hasActionableThreadArtifact(undefined)).toBe(false);

    const baseArtifact: ThreadArtifact = {
      id: ThreadArtifactId.make("art-1"),
      threadId: ThreadId.make("thread-1"),
      runId: RunId.make("run-1"),
      provider: ProviderDriverKind.make("pi"),
      name: "plan.md",
      kind: "plan",
      title: "Plan",
      summary: "Plan summary",
      hostPath: "/tmp/brain/session/plan.md",
      userFacing: true,
      requestFeedback: true,
      status: "active",
      revision: 1,
      createdAt: "2026-06-20T00:00:00.000Z",
      updatedAt: "2026-06-20T00:00:00.000Z",
    };

    expect(threadArtifactsOf({ artifacts: [baseArtifact] })).toEqual([baseArtifact]);
    expect(hasActionableThreadArtifact({ artifacts: [baseArtifact] })).toBe(true);
    expect(
      hasActionableThreadArtifact({
        artifacts: [{ ...baseArtifact, status: "approved" }],
      }),
    ).toBe(false);
    expect(
      hasActionableThreadArtifact({
        artifacts: [{ ...baseArtifact, userFacing: false }],
      }),
    ).toBe(false);
  });
});
