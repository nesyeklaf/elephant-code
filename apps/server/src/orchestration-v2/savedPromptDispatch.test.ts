import { SavedPromptName, type SavedPrompts } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveSavedPromptsAndSkillsForProvider } from "./savedPromptDispatch.ts";

const PROMPTS: SavedPrompts = {
  [SavedPromptName.make("review")]: {
    title: "PR Review",
    description: "Check regressions",
    body: "Inspect the diff for bugs and missing tests.",
    updatedAt: "2026-12-21T00:00:00.000Z",
  },
  [SavedPromptName.make("concise")]: {
    title: "Concise Reply",
    body: "Answer in 3 bullet points.",
    updatedAt: "2026-12-21T00:00:00.000Z",
  },
};

describe("resolveSavedPromptsAndSkillsForProvider", () => {
  it("expands $prompt:<name> and normalizes $skill:<name> in the same turn without collision", () => {
    const output = resolveSavedPromptsAndSkillsForProvider(
      "Run $prompt:review alongside $skill:review and $skill:pdf:pdf",
      PROMPTS,
    );

    expect(output).toBe(
      [
        "Run $prompt:review alongside $review and $pdf:pdf",
        "",
        "The user invoked these saved prompts. Follow their instructions:",
        "",
        '<user_prompt name="review" title="PR Review">',
        "Inspect the diff for bugs and missing tests.",
        "</user_prompt>",
      ].join("\n"),
    );
  });

  it("deduplicates repeated prompt mentions and preserves order of first appearance", () => {
    const output = resolveSavedPromptsAndSkillsForProvider(
      "$prompt:concise then $prompt:review and $prompt:concise again",
      PROMPTS,
    );

    expect(output.indexOf('name="concise"')).toBeGreaterThan(0);
    expect(output.indexOf('name="review"')).toBeGreaterThan(output.indexOf('name="concise"'));
    expect(output.match(/<user_prompt /g)?.length).toBe(2);
  });

  it("leaves code spans, fenced code blocks, legacy skills, and unknown prompts untouched", () => {
    const text = [
      "Keep `$prompt:review` and `$skill:review` literal.",
      "```ts",
      'const x = "$prompt:review $skill:review";',
      "```",
      "Also keep $prompt:deleted and $legacy-skill untouched.",
    ].join("\n");

    expect(resolveSavedPromptsAndSkillsForProvider(text, PROMPTS)).toBe(text);
  });
});
