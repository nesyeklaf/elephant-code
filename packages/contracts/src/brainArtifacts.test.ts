import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AssetResource } from "./assets.ts";
import { KnowledgeWriteInput } from "./brainArtifacts.ts";
import { OrchestrationV2ThreadStreamItem } from "./orchestrationV2.ts";

describe("knowledge contracts", () => {
  const decodeWrite = Schema.decodeUnknownExit(KnowledgeWriteInput);
  const write = { slug: "build-setup", title: "Build setup", summary: "", content: "# Build" };

  it("needs a project for project knowledge", () => {
    expect(Exit.isSuccess(decodeWrite({ ...write, scope: "global" }))).toBe(true);
    expect(Exit.isFailure(decodeWrite({ ...write, scope: "project" }))).toBe(true);
    expect(
      Exit.isSuccess(decodeWrite({ ...write, scope: "project", projectId: "project-a" })),
    ).toBe(true);
  });

  it("keeps slugs and file names inside the knowledge directory", () => {
    for (const slug of ["../escape", "a/b", "a\\b", ".hidden", "Upper"]) {
      expect(Exit.isFailure(decodeWrite({ ...write, scope: "global", slug }))).toBe(true);
    }
    const decodeAsset = Schema.decodeUnknownExit(AssetResource);
    for (const fileName of ["../metadata.json", "nested/file.md", "..", ".env"]) {
      expect(
        Exit.isFailure(decodeAsset({ _tag: "knowledge-artifact", knowledgeId: "k1", fileName })),
      ).toBe(true);
      expect(Exit.isFailure(decodeWrite({ ...write, scope: "global", fileName }))).toBe(true);
    }
    expect(
      Exit.isSuccess(
        decodeAsset({ _tag: "knowledge-artifact", knowledgeId: "k1", fileName: "overview.md" }),
      ),
    ).toBe(true);
  });
});

describe("thread artifacts on the thread stream", () => {
  const decodeStreamItem = Schema.decodeUnknownExit(OrchestrationV2ThreadStreamItem);
  const artifact = {
    id: "artifact-1",
    threadId: "thread-1",
    runId: null,
    provider: "pi",
    name: "implementation_plan.md",
    kind: "plan",
    title: "Implementation plan",
    summary: "Steps to ship.",
    hostPath: "/home/user/.pi/agent/brain/session/implementation_plan.md",
    userFacing: true,
    requestFeedback: true,
    status: "active",
    revision: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  it("decodes artifact.updated as a known event", () => {
    const exit = decodeStreamItem({
      kind: "event",
      sequence: 4,
      event: {
        id: "event-1",
        threadId: "thread-1",
        type: "artifact.updated",
        occurredAt: "2026-01-01T00:00:00.000Z",
        payload: artifact,
      },
    });
    expect(Exit.isSuccess(exit) && exit.value.kind).toBe("event");
  });
});
