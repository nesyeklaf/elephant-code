import { OrchestratorMcpFailure, SavedPrompt, SavedPromptName } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    ServerSettings.ServerSettingsService,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const SavedPromptSummary = Schema.Struct({
  name: SavedPromptName,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
  updatedAt: Schema.String,
});

const PromptListTool = Tool.make("t3_prompt_list", {
  ...shared,
  description:
    "List the user's saved reusable prompts (invoked in chat as `$prompt:<name>`). Returns names, titles, and descriptions.",
  parameters: Schema.Struct({
    query: Schema.optionalKey(
      Schema.String.annotate({ description: "Optional filter over name, title, or description." }),
    ),
  }),
  success: Schema.Struct({ prompts: Schema.Array(SavedPromptSummary) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PromptSaveTool = Tool.make("t3_prompt_save", {
  ...shared,
  description:
    "Create or update a saved reusable prompt in T3 Code settings so the user can invoke it with `$prompt:<name>`. Only save when the user asks to create or refine a prompt; never save secrets.",
  parameters: Schema.Struct({
    name: SavedPromptName.annotate({
      description: "Lowercase letters, digits, - and _; invoked as `$prompt:<name>`.",
    }),
    title: SavedPrompt.fields.title,
    description: SavedPrompt.fields.description,
    body: SavedPrompt.fields.body.annotate({
      description: "The complete reusable prompt instructions.",
    }),
  }),
  success: Schema.Struct({
    prompt: SavedPromptSummary,
    created: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const SavedPromptsToolkit = Toolkit.make(PromptListTool, PromptSaveTool);
