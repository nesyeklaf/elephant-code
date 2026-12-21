import type { SavedPrompt, SavedPrompts } from "@t3tools/contracts";
import { isInsideMarkdownCode } from "@t3tools/shared/composerContextReferences";
import { SKILL_MENTION_PATTERN } from "@t3tools/shared/composerInlineTokens";
import { parseDollarMentionTarget } from "@t3tools/shared/inlineSkills";

/**
 * Expands `$prompt:<name>` from saved prompts and normalizes `$skill:<name>` to `$<name>`
 * before provider adapters run, leaving persisted chat messages untouched.
 */
export function resolveSavedPromptsAndSkillsForProvider(
  text: string,
  savedPrompts: SavedPrompts | null | undefined,
): string {
  if (!text || !/\p{Sc}/u.test(text)) return text;

  const invokedPrompts: Array<{ readonly name: string; readonly prompt: SavedPrompt }> = [];
  const seenPrompts = new Set<string>();
  let transformed = "";
  let cursor = 0;
  let changed = false;

  for (const match of text.matchAll(SKILL_MENTION_PATTERN)) {
    const matchIndex = match.index ?? 0;
    const prefix = match[1] ?? "";
    const rawValue = match[2] ?? "";
    const tokenStart = matchIndex + prefix.length;
    const tokenEnd = matchIndex + match[0].length;

    if (isInsideMarkdownCode(text, tokenStart)) {
      continue;
    }

    const target = parseDollarMentionTarget(rawValue);
    if (!target) continue;

    if (target.kind === "prompt") {
      if (savedPrompts && Object.hasOwn(savedPrompts, target.name)) {
        const prompt = savedPrompts[target.name as keyof SavedPrompts];
        if (prompt && !seenPrompts.has(target.name)) {
          seenPrompts.add(target.name);
          invokedPrompts.push({ name: target.name, prompt });
        }
      }
      continue;
    }

    if (target.explicit) {
      transformed += `${text.slice(cursor, tokenStart)}$${target.name}`;
      cursor = tokenEnd;
      changed = true;
    }
  }

  const normalizedText = changed ? `${transformed}${text.slice(cursor)}` : text;
  if (invokedPrompts.length === 0) {
    return normalizedText;
  }

  const blocks = invokedPrompts.map(({ name, prompt }) => {
    const titleAttr = prompt.title.replaceAll('"', "&quot;");
    return `<user_prompt name="${name}" title="${titleAttr}">\n${prompt.body.trim()}\n</user_prompt>`;
  });

  return `${normalizedText}\n\nThe user invoked these saved prompts. Follow their instructions:\n\n${blocks.join("\n\n")}`;
}
