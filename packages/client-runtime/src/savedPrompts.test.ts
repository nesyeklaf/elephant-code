import { SavedPromptName } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSavedPromptDeletePatch,
  buildSavedPromptSavePatch,
  parseComposerDollarQuery,
  savedPromptEntries,
  searchSavedPrompts,
  validateSavedPromptDraft,
} from "./savedPrompts.ts";

describe("savedPrompts client helpers", () => {
  it("parses $prompt:, $skill:, and unscoped queries", () => {
    expect(parseComposerDollarQuery("prompt:rev")).toEqual({ scope: "prompt", query: "rev" });
    expect(parseComposerDollarQuery("PROMPT:")).toEqual({ scope: "prompt", query: "" });
    expect(parseComposerDollarQuery("skill:work")).toEqual({ scope: "skill", query: "work" });
    expect(parseComposerDollarQuery("review")).toEqual({ scope: "all", query: "review" });
  });

  it("ranks saved prompts by name, title, and description", () => {
    const entries = savedPromptEntries({
      [SavedPromptName.make("pr-review")]: {
        title: "PR Review",
        description: "Check diffs for regressions",
        body: "Review the diff carefully.",
        updatedAt: "2026-12-21T00:00:00.000Z",
      },
      [SavedPromptName.make("triage")]: {
        title: "Bug Triage",
        description: "Review incoming issues",
        body: "Triage this issue.",
        updatedAt: "2026-12-21T00:00:00.000Z",
      },
    });

    expect(searchSavedPrompts(entries, "review").map((entry) => entry.name)).toEqual([
      "pr-review",
      "triage",
    ]);
    expect(searchSavedPrompts(entries, "").map((entry) => entry.name)).toEqual([
      "triage",
      "pr-review",
    ]);
  });

  it("validates duplicates and builds atomic rename/delete patches", () => {
    const existing = {
      [SavedPromptName.make("review")]: {
        title: "Review",
        body: "Check code",
        updatedAt: "2026-12-21T00:00:00.000Z",
      },
    };
    expect(
      validateSavedPromptDraft({
        name: "review",
        title: "Duplicate",
        body: "Body",
        existing,
      }),
    ).toBe("name_duplicate");
    expect(
      validateSavedPromptDraft({
        previousName: "review",
        name: "review",
        title: "Updated",
        body: "Body",
        existing,
      }),
    ).toBeNull();
    expect(
      validateSavedPromptDraft({
        name: "Bad Name!",
        title: "Title",
        body: "Body",
        existing,
      }),
    ).toBe("name_invalid");

    expect(
      buildSavedPromptSavePatch({
        previousName: SavedPromptName.make("review"),
        name: SavedPromptName.make("code-review"),
        title: "Code Review",
        description: "  Focused check  ",
        body: "Inspect changes",
        updatedAt: "2026-12-21T10:00:00.000Z",
      }),
    ).toEqual({
      savedPrompts: {
        review: null,
        "code-review": {
          title: "Code Review",
          description: "Focused check",
          body: "Inspect changes",
          updatedAt: "2026-12-21T10:00:00.000Z",
        },
      },
    });

    expect(buildSavedPromptDeletePatch(SavedPromptName.make("review"))).toEqual({
      savedPrompts: { review: null },
    });
  });
});
