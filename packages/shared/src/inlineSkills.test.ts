import { describe, expect, it } from "vite-plus/test";
import {
  formatPromptMentionToken,
  formatSkillMentionToken,
  matchInlineSavedPrompts,
  matchInlineSkills,
  parseDollarMentionTarget,
} from "./inlineSkills.ts";

describe("matchInlineSkills", () => {
  it("preserves offsets, skill identity, first-name precedence, and unknown tokens", () => {
    const first = { name: "design", displayName: "Design" };
    const duplicate = { name: "design", displayName: "Other design" };
    const namespaced = { name: "pdf:pdf" };
    const matches = [
      ...matchInlineSkills("Use $design then $missing and $pdf:pdf, $pdf:pdf $design", [
        first,
        duplicate,
        namespaced,
      ]),
    ];
    expect(matches).toEqual([
      { start: 4, end: 11, skill: first, rawText: "$design" },
      { start: 30, end: 38, skill: namespaced, rawText: "$pdf:pdf" },
      { start: 40, end: 48, skill: namespaced, rawText: "$pdf:pdf" },
      { start: 49, end: 56, skill: first, rawText: "$design" },
    ]);
    expect(matches[0]?.skill).toBe(first);
    expect(matches[1]?.skill).toBe(namespaced);
    expect(matches[2]?.skill).toBe(namespaced);
    expect(matches[3]?.skill).toBe(first);
  });

  it("separates $skill: and $prompt: namespaces without collisions", () => {
    const skill = { name: "review", displayName: "Review" };
    const pluginSkill = { name: "pdf:pdf" };
    const prompt = { name: "review", title: "My Review Prompt" };
    const text = "Run $prompt:review with $skill:review and $skill:pdf:pdf";

    expect([...matchInlineSkills(text, [skill, pluginSkill])]).toEqual([
      { start: 24, end: 37, skill, rawText: "$skill:review" },
      { start: 42, end: 56, skill: pluginSkill, rawText: "$skill:pdf:pdf" },
    ]);
    expect([...matchInlineSavedPrompts(text, [prompt])]).toEqual([
      { start: 4, end: 18, prompt, rawText: "$prompt:review" },
    ]);
    expect(formatSkillMentionToken("review")).toBe("$skill:review");
    expect(formatPromptMentionToken("review")).toBe("$prompt:review");
    expect(parseDollarMentionTarget("prompt:review")).toEqual({ kind: "prompt", name: "review" });
    expect(parseDollarMentionTarget("skill:pdf:pdf")).toEqual({
      kind: "skill",
      name: "pdf:pdf",
      explicit: true,
    });
  });
});
