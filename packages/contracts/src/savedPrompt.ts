import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

export const MAX_SAVED_PROMPT_NAME_CHARS = 64;
export const MAX_SAVED_PROMPT_TITLE_CHARS = 120;
export const MAX_SAVED_PROMPT_DESCRIPTION_CHARS = 300;
export const MAX_SAVED_PROMPT_BODY_CHARS = 32_768;
export const MAX_SAVED_PROMPTS = 200;

/** Lowercase letters, digits, `-` and `_`, starting with a letter or digit: matches `$prompt:<name>`. */
export const SAVED_PROMPT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export const SavedPromptName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(MAX_SAVED_PROMPT_NAME_CHARS),
  Schema.isPattern(SAVED_PROMPT_NAME_PATTERN),
);
export type SavedPromptName = typeof SavedPromptName.Type;

export const SavedPrompt = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_SAVED_PROMPT_TITLE_CHARS)),
  description: Schema.optionalKey(
    TrimmedString.check(Schema.isMaxLength(MAX_SAVED_PROMPT_DESCRIPTION_CHARS)),
  ),
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_SAVED_PROMPT_BODY_CHARS)),
  updatedAt: Schema.String.check(Schema.isMaxLength(64)),
});
export type SavedPrompt = typeof SavedPrompt.Type;

export const SavedPrompts = Schema.Record(SavedPromptName, SavedPrompt).check(
  Schema.makeFilter((prompts: Readonly<Record<string, SavedPrompt>>) =>
    Object.keys(prompts).length <= MAX_SAVED_PROMPTS
      ? true
      : `At most ${MAX_SAVED_PROMPTS} saved prompts are allowed.`,
  ),
);
export type SavedPrompts = typeof SavedPrompts.Type;

export interface SavedPromptEntry extends SavedPrompt {
  readonly name: SavedPromptName;
}

export function isValidSavedPromptName(value: string): value is SavedPromptName {
  return (
    value.length > 0 &&
    value.length <= MAX_SAVED_PROMPT_NAME_CHARS &&
    SAVED_PROMPT_NAME_PATTERN.test(value)
  );
}

/** Turns a free-form title or draft slug into a valid saved prompt name, or empty string if none. */
export function slugifySavedPromptName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, MAX_SAVED_PROMPT_NAME_CHARS);
}
