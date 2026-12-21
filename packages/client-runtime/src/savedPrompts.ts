import {
  isValidSavedPromptName,
  MAX_SAVED_PROMPT_BODY_CHARS,
  MAX_SAVED_PROMPT_DESCRIPTION_CHARS,
  MAX_SAVED_PROMPT_TITLE_CHARS,
  MAX_SAVED_PROMPTS,
  type SavedPrompt,
  type SavedPromptEntry,
  type SavedPromptName,
  type SavedPrompts,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { formatSavedPromptDisplayName } from "@t3tools/shared/inlineSkills";
import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
} from "@t3tools/shared/searchRanking";

import { providerSkillSearchText } from "./providerSkills.ts";

export type ComposerDollarScope = "all" | "prompt" | "skill";

export interface ParsedComposerDollarQuery {
  readonly scope: ComposerDollarScope;
  readonly query: string;
}

/**
 * Splits a `$` or `:` trigger query into its optional namespace (`prompt:` / `skill:`) and search text.
 * Typing `$prompt:` narrows to saved prompts; `$skill:` narrows to provider skills; everything else searches both.
 */
export function parseComposerDollarQuery(rawQuery: string): ParsedComposerDollarQuery {
  const trimmed = rawQuery.replace(/^[\p{Sc}:]+/u, "");
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("prompt:")) {
    return { scope: "prompt", query: trimmed.slice("prompt:".length) };
  }
  if (lower.startsWith("skill:")) {
    return { scope: "skill", query: trimmed.slice("skill:".length) };
  }
  return { scope: "all", query: trimmed };
}

export function savedPromptEntries(
  savedPrompts: SavedPrompts | null | undefined,
): SavedPromptEntry[] {
  if (!savedPrompts) return [];
  return Object.entries(savedPrompts)
    .map(([name, prompt]) => ({
      name: name as SavedPromptName,
      ...prompt,
    }))
    .sort((left, right) => {
      const leftLabel = formatSavedPromptDisplayName(left).toLowerCase();
      const rightLabel = formatSavedPromptDisplayName(right).toLowerCase();
      return leftLabel.localeCompare(rightLabel) || left.name.localeCompare(right.name);
    });
}

export function scoreSavedPrompt(prompt: SavedPromptEntry, rawQuery: string): number | null {
  const query = providerSkillSearchText(rawQuery);
  const normalizedName = providerSkillSearchText(prompt.name);
  const normalizedTitle = providerSkillSearchText(formatSavedPromptDisplayName(prompt));
  const normalizedDescription = providerSkillSearchText(prompt.description);

  const scores = [
    scoreQueryMatch({
      value: normalizedName,
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ["-", "_"],
    }),
    scoreQueryMatch({
      value: normalizedTitle,
      query,
      exactBase: 1,
      prefixBase: 3,
      boundaryBase: 5,
      includesBase: 7,
      fuzzyBase: 110,
    }),
    scoreQueryMatch({
      value: normalizedDescription,
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
  ].filter((score): score is number => score !== null);

  return scores.length === 0 ? null : Math.min(...scores);
}

export function searchSavedPrompts(
  prompts: ReadonlyArray<SavedPromptEntry>,
  query: string,
  limit = Number.POSITIVE_INFINITY,
): SavedPromptEntry[] {
  const normalizedQuery = normalizeSearchQuery(query, { trimLeadingPattern: /^[\p{Sc}:]+/u });
  if (!normalizedQuery) {
    return [...prompts].slice(0, limit);
  }
  const ranked: Array<{ item: SavedPromptEntry; score: number; tieBreaker: string }> = [];
  for (const prompt of prompts) {
    const score = scoreSavedPrompt(prompt, normalizedQuery);
    if (score === null) continue;
    insertRankedSearchResult(
      ranked,
      {
        item: prompt,
        score,
        tieBreaker: `${formatSavedPromptDisplayName(prompt).toLowerCase()}\u0000${prompt.name}`,
      },
      limit,
    );
  }
  return ranked.map((entry) => entry.item);
}

export type SavedPromptValidationError =
  | "name_required"
  | "name_invalid"
  | "name_duplicate"
  | "title_required"
  | "title_too_long"
  | "description_too_long"
  | "body_required"
  | "body_too_long"
  | "limit_reached";

export function validateSavedPromptDraft(input: {
  readonly previousName?: string | null;
  readonly name: string;
  readonly title: string;
  readonly description?: string;
  readonly body: string;
  readonly existing: SavedPrompts | null | undefined;
}): SavedPromptValidationError | null {
  const name = input.name.trim();
  const title = input.title.trim();
  const description = (input.description ?? "").trim();
  const body = input.body.trim();

  if (name.length === 0) return "name_required";
  if (!isValidSavedPromptName(name)) return "name_invalid";
  const previousName = input.previousName?.trim() || null;
  const existing = input.existing ?? {};
  const isRenameOrCreate = previousName === null || previousName !== name;
  if (isRenameOrCreate && Object.hasOwn(existing, name)) {
    return "name_duplicate";
  }
  if (previousName === null && Object.keys(existing).length >= MAX_SAVED_PROMPTS) {
    return "limit_reached";
  }
  if (title.length === 0) return "title_required";
  if (title.length > MAX_SAVED_PROMPT_TITLE_CHARS) return "title_too_long";
  if (description.length > MAX_SAVED_PROMPT_DESCRIPTION_CHARS) return "description_too_long";
  if (body.length === 0) return "body_required";
  if (body.length > MAX_SAVED_PROMPT_BODY_CHARS) return "body_too_long";
  return null;
}

export function buildSavedPromptSavePatch(input: {
  readonly previousName?: SavedPromptName | null;
  readonly name: SavedPromptName;
  readonly title: string;
  readonly description?: string;
  readonly body: string;
  readonly updatedAt: string;
}): ServerSettingsPatch {
  const description = input.description?.trim();
  const prompt: SavedPrompt = {
    title: input.title.trim(),
    ...(description ? { description } : {}),
    body: input.body.trim(),
    updatedAt: input.updatedAt,
  };
  const savedPrompts: Record<string, SavedPrompt | null> = {
    [input.name]: prompt,
  };
  if (input.previousName && input.previousName !== input.name) {
    savedPrompts[input.previousName] = null;
  }
  return {
    savedPrompts: savedPrompts as NonNullable<ServerSettingsPatch["savedPrompts"]>,
  };
}

export function buildSavedPromptDeletePatch(name: SavedPromptName): ServerSettingsPatch {
  return {
    savedPrompts: { [name]: null } as NonNullable<ServerSettingsPatch["savedPrompts"]>,
  };
}
