import type { SavedPromptEntry, ServerProviderSkill } from "@t3tools/contracts";
import {
  PROMPT_MENTION_PREFIX,
  SKILL_MENTION_PATTERN,
  SKILL_MENTION_PREFIX,
} from "./composerInlineTokens.ts";

export type InlineSkill = Pick<ServerProviderSkill, "name" | "displayName">;
export type InlineSavedPrompt = Pick<SavedPromptEntry, "name" | "title">;

export type DollarMentionTarget =
  | { readonly kind: "prompt"; readonly name: string }
  | { readonly kind: "skill"; readonly name: string; readonly explicit: boolean };

export function parseDollarMentionTarget(rawValue: string): DollarMentionTarget | null {
  if (
    rawValue.startsWith(PROMPT_MENTION_PREFIX) &&
    rawValue.length > PROMPT_MENTION_PREFIX.length
  ) {
    return { kind: "prompt", name: rawValue.slice(PROMPT_MENTION_PREFIX.length) };
  }
  if (rawValue.startsWith(SKILL_MENTION_PREFIX) && rawValue.length > SKILL_MENTION_PREFIX.length) {
    return { kind: "skill", name: rawValue.slice(SKILL_MENTION_PREFIX.length), explicit: true };
  }
  if (rawValue.length === 0) return null;
  return { kind: "skill", name: rawValue, explicit: false };
}

export function formatSkillMentionToken(name: string): string {
  return `$${SKILL_MENTION_PREFIX}${name}`;
}

export function formatPromptMentionToken(name: string): string {
  return `$${PROMPT_MENTION_PREFIX}${name}`;
}

export function formatProviderSkillDisplayName(
  skill: Pick<ServerProviderSkill, "name"> & { readonly displayName?: string | null | undefined },
): string {
  return skill.displayName?.trim() || skill.name;
}

export function formatSavedPromptDisplayName(
  prompt: Pick<SavedPromptEntry, "name"> & { readonly title?: string | null | undefined },
): string {
  return prompt.title?.trim() || prompt.name;
}

export function* matchInlineSkills<Skill extends InlineSkill>(
  text: string,
  skills: readonly Skill[],
) {
  const byName = new Map<string, Skill | undefined>();
  for (const match of text.matchAll(SKILL_MENTION_PATTERN)) {
    const rawValue = match[2] ?? "";
    const parsed = parseDollarMentionTarget(rawValue);
    if (!parsed || parsed.kind !== "skill") continue;
    const name = parsed.name;
    if (!byName.has(name)) {
      byName.set(
        name,
        skills.find((candidate) => candidate.name === name),
      );
    }
    const skill = byName.get(name);
    if (!skill) continue;
    const start = match.index + (match[1]?.length ?? 0);
    const end = match.index + match[0].length;
    yield { start, end, skill, rawText: text.slice(start, end) };
  }
}

export function* matchInlineSavedPrompts<Prompt extends InlineSavedPrompt>(
  text: string,
  prompts: readonly Prompt[],
) {
  const byName = new Map<string, Prompt | undefined>();
  for (const match of text.matchAll(SKILL_MENTION_PATTERN)) {
    const rawValue = match[2] ?? "";
    const parsed = parseDollarMentionTarget(rawValue);
    if (!parsed || parsed.kind !== "prompt") continue;
    const name = parsed.name;
    if (!byName.has(name)) {
      byName.set(
        name,
        prompts.find((candidate) => candidate.name === name),
      );
    }
    const prompt = byName.get(name);
    if (!prompt) continue;
    const start = match.index + (match[1]?.length ?? 0);
    const end = match.index + match[0].length;
    yield { start, end, prompt, rawText: text.slice(start, end) };
  }
}
