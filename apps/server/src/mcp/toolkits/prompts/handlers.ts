import {
  MAX_SAVED_PROMPTS,
  OrchestratorMcpFailure,
  type SavedPrompt,
  type SavedPromptName,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../../../serverSettings.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SavedPromptsToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const summaryOf = (name: SavedPromptName, prompt: SavedPrompt) => ({
  name,
  title: prompt.title,
  ...(prompt.description ? { description: prompt.description } : {}),
  updatedAt: prompt.updatedAt,
});

export const layer = McpToolAccess.toLayer(SavedPromptsToolkit, {
  t3_prompt_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const settingsService = yield* ServerSettings.ServerSettingsService;
      const settings = yield* settingsService.getSettings.pipe(
        Effect.mapError(() => invalid("Could not read saved prompts from server settings.")),
      );
      const needle = input.query?.trim().toLowerCase() ?? "";
      const prompts = Object.entries(settings.savedPrompts)
        .filter(([name, prompt]) => {
          if (!needle) return true;
          return (
            name.toLowerCase().includes(needle) ||
            prompt.title.toLowerCase().includes(needle) ||
            (prompt.description?.toLowerCase().includes(needle) ?? false)
          );
        })
        .map(([name, prompt]) => summaryOf(name as SavedPromptName, prompt))
        .toSorted((left, right) => left.name.localeCompare(right.name));
      return { prompts };
    }),
  ),
  t3_prompt_save: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const settingsService = yield* ServerSettings.ServerSettingsService;
      const current = yield* settingsService.getSettings.pipe(
        Effect.mapError(() => invalid("Could not read saved prompts from server settings.")),
      );
      const exists = Object.hasOwn(current.savedPrompts, input.name);
      if (!exists && Object.keys(current.savedPrompts).length >= MAX_SAVED_PROMPTS) {
        return yield* invalid(
          `Saved prompt limit reached (${MAX_SAVED_PROMPTS}). Delete an unused prompt in Settings first.`,
        );
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const description = input.description?.trim();
      const prompt: SavedPrompt = {
        title: input.title.trim(),
        ...(description ? { description } : {}),
        body: input.body.trim(),
        updatedAt: now,
      };
      const updated = yield* settingsService
        .updateSettings({
          savedPrompts: { [input.name]: prompt } as NonNullable<
            Parameters<typeof settingsService.updateSettings>[0]["savedPrompts"]
          >,
        })
        .pipe(
          Effect.mapError((error) =>
            invalid(error.message || `Could not save prompt "$prompt:${input.name}".`),
          ),
        );
      const saved = updated.savedPrompts[input.name] ?? prompt;
      return {
        prompt: summaryOf(input.name, saved),
        created: !exists,
      };
    }),
  ),
});
