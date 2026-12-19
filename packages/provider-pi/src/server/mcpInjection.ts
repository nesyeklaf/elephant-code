import {
  PI_BRAIN_EXTENSION_FILENAME,
  T3_KNOWLEDGE_DIR_ENV,
  T3_KNOWLEDGE_ENABLED_ENV,
  T3_KNOWLEDGE_PROJECT_KEY_ENV,
  T3_KNOWLEDGE_PROMPT_BUDGET_ENV,
  T3_PI_BRAIN_SESSION_ID_ENV,
  buildStandalonePiBrainBundle,
} from "@t3tools/pi-brain";
import { trimUnescapedCliArgEdges } from "@t3tools/contracts";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import {
  PI_T3_MCP_EXTENSION_FILENAME,
  PI_T3_MCP_EXTENSION_SOURCE,
  T3_MCP_BEARER_ENV,
  T3_MCP_BROWSER_TOOLS_ENV,
  T3_MCP_URL_ENV,
  T3_PI_RUNTIME_MODE_ENV,
  T3_PI_MCP_EXTENSION_PATH_ENV,
} from "./mcpExtensionSource.ts";

const RESERVED_PI_LAUNCH_ARGUMENTS = new Set([
  "--continue",
  "-c",
  "--export",
  "--fork",
  "--help",
  "-h",
  "--list-models",
  "--mode",
  "--no-session",
  "--print",
  "-p",
  "--resume",
  "-r",
  "--session",
  "--session-id",
  "--version",
  "-v",
]);

export const PI_ARGUMENTS_WITH_VALUES = new Set([
  "--api-key",
  "--append-system-prompt",
  "--exclude-tools",
  "-xt",
  "--extension",
  "-e",
  "--model",
  "--models",
  "--name",
  "-n",
  "--prompt-template",
  "--provider",
  "--session-dir",
  "--skill",
  "--system-prompt",
  "--theme",
  "--thinking",
  "--tools",
  "-t",
  "--tui-mode",
  "--use-theme",
]);

const PI_ARGUMENTS_WITHOUT_VALUES = new Set([
  "--approve",
  "-a",
  "--no-approve",
  "-na",
  "--no-builtin-tools",
  "-nbt",
  "--no-context-files",
  "-nc",
  "--no-extensions",
  "-ne",
  "--no-mcp",
  "--no-prompt-templates",
  "-np",
  "--no-skills",
  "-ns",
  "--no-themes",
  "--no-tools",
  "-nt",
  "--offline",
  "--verbose",
]);

export type PiLaunchArgsResolution =
  | { readonly ok: true; readonly args: ReadonlyArray<string> }
  | { readonly ok: false; readonly message: string };

function reservedPiArgument(arg: string): string | undefined {
  for (const reserved of RESERVED_PI_LAUNCH_ARGUMENTS) {
    if (arg === reserved || (reserved.startsWith("--") && arg.startsWith(`${reserved}=`))) {
      return reserved;
    }
  }
  return undefined;
}

function normalizePiBuiltInEqualsArguments(args: ReadonlyArray<string>): ReadonlyArray<string> {
  return args.flatMap((arg) => {
    const equalsIndex = arg.indexOf("=");
    if (equalsIndex <= 0) return [arg];
    const option = arg.slice(0, equalsIndex);
    return PI_ARGUMENTS_WITH_VALUES.has(option) ? [option, arg.slice(equalsIndex + 1)] : [arg];
  });
}

export function resolvePiLaunchArgs(launchArgs: string): PiLaunchArgsResolution {
  // Pi treats equals-form tokens as extension flags; split only known built-ins.
  const args = normalizePiBuiltInEqualsArguments(
    tokenizeCliArgs(trimUnescapedCliArgEdges(launchArgs)),
  );
  let hasProvider = false;
  let hasModel = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    const reserved = reservedPiArgument(arg);
    if (reserved !== undefined) {
      return {
        ok: false,
        message: `Pi launch argument '${reserved}' is controlled by T3 Code and cannot be overridden.`,
      };
    }
    if (arg === "--") {
      return {
        ok: false,
        message: "Pi launch arguments cannot include positional prompts.",
      };
    }
    if (PI_ARGUMENTS_WITH_VALUES.has(arg)) {
      const value = args[index + 1];
      if (value === undefined) {
        return { ok: false, message: `Pi launch argument '${arg}' requires a value.` };
      }
      if (arg === "--provider") hasProvider = true;
      if (arg === "--model") hasModel = true;
      index += 1;
      continue;
    }
    if (PI_ARGUMENTS_WITHOUT_VALUES.has(arg) || (arg.startsWith("--") && arg.includes("="))) {
      continue;
    }
    if (arg.startsWith("--")) {
      // Arbitrary extension flags may consume one following non-flag token.
      if (
        args[index + 1] !== undefined &&
        !args[index + 1]!.startsWith("-") &&
        !args[index + 1]!.startsWith("@")
      ) {
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      return { ok: false, message: `Pi launch argument '${arg}' is not supported by T3 Code.` };
    }
    return {
      ok: false,
      message: `Pi launch arguments cannot include positional prompt '${arg}'.`,
    };
  }
  if (hasProvider && !hasModel) {
    return { ok: false, message: "Pi launch argument '--provider' requires '--model'." };
  }
  return { ok: true, args };
}

function bearerTokenFromAuthorizationHeader(header: string): string {
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : header;
}

function normalizedPiPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "");
}

function hasExplicitExtension(args: ReadonlyArray<string>, extensionPath: string): boolean {
  const wanted = normalizedPiPath(extensionPath);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg !== "--extension" && arg !== "-e") continue;
    const configured = args[index + 1];
    if (configured !== undefined && normalizedPiPath(configured) === wanted) return true;
    index += 1;
  }
  return false;
}

function withoutExplicitExtensions(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--extension" || arg === "-e") {
      index += 1;
      continue;
    }
    if (arg.startsWith("--extension=") || arg.startsWith("-e=")) continue;
    filtered.push(arg);
  }
  return filtered;
}

function withoutToolSelectionArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--tools" || arg === "-t" || arg === "--exclude-tools" || arg === "-xt") {
      index += 1;
      continue;
    }
    if (
      arg === "--no-tools" ||
      arg === "-nt" ||
      arg === "--no-builtin-tools" ||
      arg === "-nbt" ||
      arg.startsWith("--tools=") ||
      arg.startsWith("-t=") ||
      arg.startsWith("--exclude-tools=") ||
      arg.startsWith("-xt=")
    ) {
      continue;
    }
    filtered.push(arg);
  }
  return filtered;
}

const READ_ONLY_RESEARCH_TOOLS = "read,grep,find,ls";
// Denylist on top of the allowlist: Pi keeps MCP tools unless a --tools entry starts with mcp__.
const READ_ONLY_RESEARCH_EXCLUDED_TOOLS = [
  "bash",
  "powershell",
  "edit",
  "write",
  "codemode",
  "tool_search",
  "mcp__*",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
].join(",");
const READ_ONLY_RESEARCH_VALUE_ARGUMENTS = new Set(["--skill", "--prompt-template"]);
const READ_ONLY_RESEARCH_FLAG_ARGUMENTS = new Set(["--approve", "-a", "--no-approve", "-na"]);

// A read-only launch must not inherit user resources that can add tools, commands or trust.
function withoutReadOnlyResearchOverrides(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (READ_ONLY_RESEARCH_VALUE_ARGUMENTS.has(arg)) {
      index += 1;
      continue;
    }
    if (
      READ_ONLY_RESEARCH_FLAG_ARGUMENTS.has(arg) ||
      [...READ_ONLY_RESEARCH_VALUE_ARGUMENTS].some((option) => arg.startsWith(`${option}=`))
    ) {
      continue;
    }
    filtered.push(arg);
  }
  return filtered;
}

/**
 * Pi 1.10 lists extension, skill and prompt-template commands through get_commands. A read-only
 * session must list none; otherwise this Pi ignored a flag and the launch is not read-only.
 */
export function piReadOnlyLaunchViolation(commandsData: unknown): string | undefined {
  const commands =
    typeof commandsData === "object" && commandsData !== null
      ? (commandsData as { readonly commands?: unknown }).commands
      : undefined;
  if (!Array.isArray(commands)) return "Pi did not report its commands";
  for (const command of commands) {
    const source =
      typeof command === "object" && command !== null
        ? (command as { readonly source?: unknown }).source
        : undefined;
    if (source === "extension" || source === "skill" || source === "prompt") {
      return `Pi loaded ${source} commands despite read-only research`;
    }
  }
  return undefined;
}

function piT3McpExtensionDestPath(cacheDir: string): string {
  return `${cacheDir.replace(/\\/g, "/")}/${PI_T3_MCP_EXTENSION_FILENAME}`;
}

function piBrainExtensionDestPath(cacheDir: string): string {
  return `${cacheDir.replace(/\\/g, "/")}/${PI_BRAIN_EXTENSION_FILENAME}`;
}

let cachedPiBrainBundle: string | undefined;

function readPiBrainExtensionBundle(): string {
  cachedPiBrainBundle ??= buildStandalonePiBrainBundle();
  return cachedPiBrainBundle;
}

export interface PiBrainLaunchEnv {
  readonly knowledgeDir?: string | undefined;
  readonly knowledgeProjectKey?: string | undefined;
  readonly knowledgePromptBudget?: number | undefined;
  readonly knowledgeEnabled?: boolean | undefined;
  readonly sessionId?: string | undefined;
}

const materializePiExtensionFile = Effect.fn("materializePiExtensionFile")(function* (
  cacheDir: string,
  fileName: string,
  dest: string,
  source: string,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(cacheDir, { recursive: true });
  const existing = yield* fs.readFileString(dest).pipe(Effect.orElseSucceed(() => ""));
  if (existing !== source) {
    // Concurrent pi launches read this file: stage it in a per-call directory
    // and rename so readers and other writers never see a partial file.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const stagingDir = yield* fs.makeTempDirectoryScoped({ directory: cacheDir });
        const staging = `${stagingDir.replace(/\\/g, "/")}/${fileName}`;
        yield* fs.writeFileString(staging, source);
        yield* fs.rename(staging, dest).pipe(
          Effect.catch((error) =>
            fs.readFileString(dest).pipe(
              Effect.orElseSucceed(() => ""),
              Effect.flatMap((current) => (current === source ? Effect.void : Effect.fail(error))),
            ),
          ),
          Effect.retry({ times: 10 }),
        );
      }),
    );
  }
  return dest;
});

export const materializePiT3McpExtension = Effect.fn("materializePiT3McpExtension")(function* (
  cacheDir: string,
) {
  return yield* materializePiExtensionFile(
    cacheDir,
    PI_T3_MCP_EXTENSION_FILENAME,
    piT3McpExtensionDestPath(cacheDir),
    PI_T3_MCP_EXTENSION_SOURCE,
  );
});

export const materializePiBrainExtension = Effect.fn("materializePiBrainExtension")(function* (
  cacheDir: string,
) {
  const source = yield* Effect.sync(readPiBrainExtensionBundle);
  return yield* materializePiExtensionFile(
    cacheDir,
    PI_BRAIN_EXTENSION_FILENAME,
    piBrainExtensionDestPath(cacheDir),
    source,
  );
});

export function buildPiRpcLaunch(input: {
  readonly launchArgs: ReadonlyArray<string>;
  readonly environment: NodeJS.ProcessEnv;
  readonly mcpSession: McpProviderSessionConfig | undefined;
  readonly extensionPath: string | undefined;
  readonly brainExtensionPath?: string | undefined;
  readonly brainEnv?: PiBrainLaunchEnv | undefined;
  readonly sessionPath?: string | undefined;
  readonly ephemeral?: boolean;
  // T3 stops these processes as soon as they answer. They run --offline because Pi's startup
  // catalog refresh renews expired OAuth tokens, and a stop mid-request loses the rotated one.
  readonly shortLived?: boolean;
  readonly disableExtensions?: boolean;
  readonly disableTools?: boolean;
  readonly readOnlyResearch?: "files" | { readonly webSearchExtension: string } | undefined;
  readonly runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
}): {
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
} {
  const readOnlyResearch = input.readOnlyResearch;
  const web =
    typeof readOnlyResearch === "object" ? readOnlyResearch.webSearchExtension : undefined;
  const hasT3Extension =
    input.disableExtensions !== true && !readOnlyResearch && input.extensionPath !== undefined;
  const hasBrainExtension =
    input.disableExtensions !== true && !readOnlyResearch && input.brainExtensionPath !== undefined;
  const hasT3Mcp = hasT3Extension && input.mcpSession !== undefined;
  const extensionSafeArgs =
    input.disableExtensions === true || readOnlyResearch
      ? withoutExplicitExtensions(input.launchArgs)
      : input.launchArgs;
  const toolSafeArgs =
    input.disableTools === true || readOnlyResearch
      ? withoutToolSelectionArgs(extensionSafeArgs)
      : extensionSafeArgs;
  const launchArgs = readOnlyResearch
    ? withoutReadOnlyResearchOverrides(toolSafeArgs)
    : toolSafeArgs;
  const args = [
    "--mode",
    "rpc",
    ...(input.ephemeral === true
      ? ["--no-session"]
      : input.sessionPath !== undefined
        ? ["--session", input.sessionPath]
        : []),
    ...launchArgs,
    ...(input.shortLived === true && !launchArgs.includes("--offline") ? ["--offline"] : []),
    // Restrictions must follow launch args so user flags cannot re-enable unattended tools/extensions.
    ...(input.disableExtensions === true ? ["--no-extensions"] : []),
    ...(input.disableTools === true ? ["--no-tools"] : []),
    ...(readOnlyResearch
      ? [
          "--no-extensions",
          "--no-mcp",
          "--no-skills",
          "--no-prompt-templates",
          "--no-approve",
          ...(web === undefined ? [] : ["--no-context-files", "--extension", web]),
          "--tools",
          web === undefined ? READ_ONLY_RESEARCH_TOOLS : "web_search",
          "--exclude-tools",
          web === undefined
            ? READ_ONLY_RESEARCH_EXCLUDED_TOOLS
            : [READ_ONLY_RESEARCH_TOOLS, "url_context", READ_ONLY_RESEARCH_EXCLUDED_TOOLS].join(
                ",",
              ),
        ]
      : []),
  ];
  if (
    hasT3Extension &&
    input.extensionPath !== undefined &&
    !hasExplicitExtension(args, input.extensionPath)
  ) {
    args.push("--extension", input.extensionPath);
  }
  if (
    hasBrainExtension &&
    input.brainExtensionPath !== undefined &&
    !hasExplicitExtension(args, input.brainExtensionPath)
  ) {
    args.push("--extension", input.brainExtensionPath);
  }
  const environment = { ...input.environment };
  // MCP and brain settings belong to this T3 session; discard inherited server/parent values.
  delete environment[T3_MCP_URL_ENV];
  delete environment[T3_MCP_BEARER_ENV];
  delete environment[T3_MCP_BROWSER_TOOLS_ENV];
  delete environment[T3_PI_MCP_EXTENSION_PATH_ENV];
  delete environment[T3_KNOWLEDGE_DIR_ENV];
  delete environment[T3_KNOWLEDGE_PROJECT_KEY_ENV];
  delete environment[T3_KNOWLEDGE_PROMPT_BUDGET_ENV];
  delete environment[T3_KNOWLEDGE_ENABLED_ENV];
  delete environment[T3_PI_BRAIN_SESSION_ID_ENV];

  return {
    args,
    env: {
      ...environment,
      ...(hasT3Extension && input.extensionPath !== undefined
        ? { [T3_PI_MCP_EXTENSION_PATH_ENV]: input.extensionPath }
        : {}),
      ...(hasT3Extension && input.runtimeMode !== undefined
        ? {
            [T3_PI_RUNTIME_MODE_ENV]:
              input.runtimeMode === "auto" ? "approval-required" : input.runtimeMode,
          }
        : {}),
      ...(hasT3Mcp && input.mcpSession !== undefined
        ? {
            [T3_MCP_URL_ENV]: input.mcpSession.endpoint,
            [T3_MCP_BROWSER_TOOLS_ENV]:
              input.mcpSession.capabilities?.has("preview") === true ? "1" : "0",
            [T3_MCP_BEARER_ENV]: bearerTokenFromAuthorizationHeader(
              input.mcpSession.authorizationHeader,
            ),
          }
        : {}),
      ...(hasBrainExtension && input.brainEnv !== undefined
        ? {
            ...(input.brainEnv.knowledgeDir !== undefined
              ? { [T3_KNOWLEDGE_DIR_ENV]: input.brainEnv.knowledgeDir }
              : {}),
            ...(input.brainEnv.knowledgeProjectKey !== undefined
              ? { [T3_KNOWLEDGE_PROJECT_KEY_ENV]: input.brainEnv.knowledgeProjectKey }
              : {}),
            ...(input.brainEnv.knowledgePromptBudget !== undefined
              ? { [T3_KNOWLEDGE_PROMPT_BUDGET_ENV]: String(input.brainEnv.knowledgePromptBudget) }
              : {}),
            ...(input.brainEnv.knowledgeEnabled !== undefined
              ? { [T3_KNOWLEDGE_ENABLED_ENV]: input.brainEnv.knowledgeEnabled ? "1" : "0" }
              : {}),
            ...(input.brainEnv.sessionId !== undefined
              ? { [T3_PI_BRAIN_SESSION_ID_ENV]: input.brainEnv.sessionId }
              : {}),
          }
        : {}),
    },
  };
}
