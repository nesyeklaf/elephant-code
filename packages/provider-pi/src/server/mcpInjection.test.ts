import { assert, describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Schema from "effect/Schema";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";

import {
  T3_MCP_BEARER_ENV,
  T3_MCP_BROWSER_TOOLS_ENV,
  T3_MCP_URL_ENV,
  T3_PI_RUNTIME_MODE_ENV,
  T3_PI_MCP_EXTENSION_PATH_ENV,
} from "./mcpExtensionSource.ts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as NodePath from "effect/Path";
import * as NodeFS from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  PI_BRAIN_EXTENSION_FILENAME,
  T3_KNOWLEDGE_DIR_ENV,
  T3_KNOWLEDGE_ENABLED_ENV,
  T3_KNOWLEDGE_PROJECT_KEY_ENV,
  T3_KNOWLEDGE_PROMPT_BUDGET_ENV,
  T3_PI_BRAIN_SESSION_ID_ENV,
  buildStandalonePiBrainBundle,
} from "@t3tools/pi-brain";
import {
  buildPiRpcLaunch,
  materializePiBrainExtension,
  materializePiT3McpExtension,
  piReadOnlyLaunchViolation,
  resolvePiLaunchArgs,
} from "./mcpInjection.ts";
import { PI_INSTANCE_ID, makeFakePi, makeFakePiAdapter } from "./fakePi.testkit.ts";
import { PI_T3_MCP_EXTENSION_SOURCE } from "./mcpExtensionSource.ts";
const threadId = ThreadId.make("thread-pi-t3-mcp");
const isProtocolError = Schema.is(ProviderAdapter.ProviderAdapterProtocolError);

const mcpSession = {
  environmentId: EnvironmentId.make("environment-pi-t3-mcp"),
  threadId,
  providerSessionId: "mcp-session-pi",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: "Bearer secret-pi-token",
  browserToolsAvailable: true,
};

describe("pi T3 MCP injection", () => {
  it("always adds the permission bridge and configures MCP when available", () => {
    const resolvedArgs = resolvePiLaunchArgs(
      "--extension=/home/user/.pi/agent/extensions/demo.ts --session-dir=/tmp/pi-sessions --provider=anthropic --model=claude-sonnet --tools='' --name=-review --extension-flag=kept",
    );
    assert.isTrue(resolvedArgs.ok);
    if (!resolvedArgs.ok) return;
    const launch = buildPiRpcLaunch({
      launchArgs: resolvedArgs.args,
      environment: { PATH: "/usr/bin" },
      mcpSession,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      runtimeMode: "approval-required",
    });
    assert.deepEqual(launch.args, [
      "--mode",
      "rpc",
      "--extension",
      "/home/user/.pi/agent/extensions/demo.ts",
      "--session-dir",
      "/tmp/pi-sessions",
      "--provider",
      "anthropic",
      "--model",
      "claude-sonnet",
      "--tools",
      "",
      "--name",
      "-review",
      "--extension-flag=kept",
      "--extension",
      "/tmp/cache/pi-t3-mcp-extension.ts",
    ]);
    assert.notInclude(launch.args, "--no-extensions");
    assert.equal(launch.env[T3_MCP_URL_ENV], "http://127.0.0.1:43123/mcp");
    assert.equal(launch.env[T3_MCP_BEARER_ENV], "secret-pi-token");
    for (const preview of [false, true]) {
      const gated = buildPiRpcLaunch({
        launchArgs: [],
        environment: {},
        extensionPath: "/tmp/extension.ts",
        mcpSession: { ...mcpSession, capabilities: new Set(preview ? ["preview" as const] : []) },
      });
      assert.equal(gated.env[T3_MCP_BROWSER_TOOLS_ENV], preview ? "1" : "0");
    }
    assert.equal(launch.env[T3_PI_RUNTIME_MODE_ENV], "approval-required");
    assert.equal(launch.env[T3_PI_MCP_EXTENSION_PATH_ENV], "/tmp/cache/pi-t3-mcp-extension.ts");

    const permissionOnly = buildPiRpcLaunch({
      launchArgs: [],
      environment: {
        [T3_MCP_URL_ENV]: "http://127.0.0.1:9999/stale",
        [T3_MCP_BEARER_ENV]: "stale-token",
        [T3_MCP_BROWSER_TOOLS_ENV]: "1",
        [T3_PI_MCP_EXTENSION_PATH_ENV]: "/stale/extension.ts",
      },
      mcpSession: undefined,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      runtimeMode: "auto-accept-edits",
    });
    assert.deepEqual(permissionOnly.args, [
      "--mode",
      "rpc",
      "--extension",
      "/tmp/cache/pi-t3-mcp-extension.ts",
    ]);
    assert.isUndefined(permissionOnly.env[T3_MCP_URL_ENV]);
    assert.isUndefined(permissionOnly.env[T3_MCP_BEARER_ENV]);
    assert.isUndefined(permissionOnly.env[T3_MCP_BROWSER_TOOLS_ENV]);
    assert.equal(permissionOnly.env[T3_PI_RUNTIME_MODE_ENV], "auto-accept-edits");
    assert.equal(
      permissionOnly.env[T3_PI_MCP_EXTENSION_PATH_ENV],
      "/tmp/cache/pi-t3-mcp-extension.ts",
    );
  });

  it("forces tools and user extensions off for unattended text generation", () => {
    const launch = buildPiRpcLaunch({
      launchArgs: [
        "--tools",
        "read,write",
        "--extension",
        "/home/user/.pi/agent/extensions/demo.ts",
        "--extension=./second.ts",
        "--provider",
        "anthropic",
      ],
      environment: {},
      mcpSession,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      sessionPath: "/fake/persisted.jsonl",
      ephemeral: true,
      shortLived: true,
      disableExtensions: true,
      disableTools: true,
    });
    assert.deepEqual(launch.args, [
      "--mode",
      "rpc",
      "--no-session",
      "--provider",
      "anthropic",
      "--offline",
      "--no-extensions",
      "--no-tools",
    ]);
    const alreadyOffline = buildPiRpcLaunch({
      launchArgs: ["--offline"],
      environment: {},
      mcpSession: undefined,
      extensionPath: undefined,
      ephemeral: true,
      shortLived: true,
    });
    assert.deepEqual(alreadyOffline.args, ["--mode", "rpc", "--no-session", "--offline"]);
    assert.deepInclude(resolvePiLaunchArgs("--mode text"), {
      ok: false,
      message: "Pi launch argument '--mode' is controlled by T3 Code and cannot be overridden.",
    });
    assert.deepInclude(resolvePiLaunchArgs("--session old.jsonl"), { ok: false });
    assert.deepInclude(resolvePiLaunchArgs("prompt pi immediately"), { ok: false });
    assert.deepInclude(resolvePiLaunchArgs("--plan @instructions.md"), { ok: false });
  });
});

const readOnlyTail = [
  "--no-extensions",
  "--no-mcp",
  "--no-skills",
  "--no-prompt-templates",
  "--no-approve",
  "--tools",
  "read,grep,find,ls",
  "--exclude-tools",
  "bash,powershell,edit,write,codemode,tool_search,mcp__*,list_mcp_resources,list_mcp_resource_templates,read_mcp_resource",
];

describe("read-only research launch", () => {
  it("limits Pi to built-in read tools and drops every user-added resource", () => {
    const resolved = resolvePiLaunchArgs(
      "--extension=/home/user/ext.ts -e ./other.ts --tools=bash,write -xt read --no-tools --skill ./skill --prompt-template=./tpl --approve -a --provider anthropic --model claude-sonnet",
    );
    assert.isTrue(resolved.ok);
    if (!resolved.ok) return;
    const launch = buildPiRpcLaunch({
      launchArgs: resolved.args,
      environment: { PATH: "/usr/bin", [T3_MCP_URL_ENV]: "http://stale/mcp" },
      mcpSession,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      runtimeMode: "full-access",
      readOnlyResearch: "files",
    });
    assert.deepEqual(launch.args, [
      "--mode",
      "rpc",
      "--provider",
      "anthropic",
      "--model",
      "claude-sonnet",
      ...readOnlyTail,
    ]);
    assert.isUndefined(launch.env[T3_MCP_URL_ENV]);
    assert.isUndefined(launch.env[T3_MCP_BEARER_ENV]);
    assert.isUndefined(launch.env[T3_PI_MCP_EXTENSION_PATH_ENV]);
    assert.isUndefined(launch.env[T3_PI_RUNTIME_MODE_ENV]);
  });

  it("separates web search from local tools, context files and discovered extensions", () => {
    const launch = buildPiRpcLaunch({
      launchArgs: ["--extension", "./untrusted.ts", "--tools", "read,write"],
      environment: {},
      mcpSession,
      extensionPath: undefined,
      readOnlyResearch: { webSearchExtension: "/home/user/pi-web-search/src/index.ts" },
    });
    assert.deepEqual(launch.args.slice(2), [
      "--no-extensions",
      "--no-mcp",
      "--no-skills",
      "--no-prompt-templates",
      "--no-approve",
      "--no-context-files",
      "--extension",
      "/home/user/pi-web-search/src/index.ts",
      "--tools",
      "web_search",
      "--exclude-tools",
      "read,grep,find,ls,url_context," + readOnlyTail.at(-1),
    ]);
    assert.isUndefined(launch.env[T3_MCP_BEARER_ENV]);
  });

  it("keeps the full launch when the flag is off", () => {
    const launch = buildPiRpcLaunch({
      launchArgs: [],
      environment: {},
      mcpSession: undefined,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
    });
    assert.deepEqual(launch.args, [
      "--mode",
      "rpc",
      "--extension",
      "/tmp/cache/pi-t3-mcp-extension.ts",
    ]);
  });

  it("flags a Pi that still reports extension, skill or prompt commands", () => {
    assert.isUndefined(piReadOnlyLaunchViolation({ commands: [] }));
    assert.isString(piReadOnlyLaunchViolation(undefined));
    assert.isString(piReadOnlyLaunchViolation({}));
    for (const source of ["extension", "skill", "prompt"]) {
      assert.isString(piReadOnlyLaunchViolation({ commands: [{ name: "x", source }] }));
    }
  });
});

describe("read-only research session", () => {
  const layerTest = AdapterHarness.testLayer();
  const policy = { runtimeMode: "full-access", interactionMode: "default", cwd: null } as const;
  const selection = { instanceId: PI_INSTANCE_ID, model: "default" };
  const withCommands = (commands: ReadonlyArray<unknown>) => ({
    override: (request: Record<string, unknown>, response: Record<string, unknown>) =>
      Effect.succeed(
        request["type"] === "get_commands" ? { ...response, data: { commands } } : response,
      ),
  });
  const open = Effect.fn("PiReadOnlyTest.open")(function* (
    fake: Effect.Success<ReturnType<typeof makeFakePi>>,
    readOnlyResearch: boolean,
  ) {
    const adapter = yield* makeFakePiAdapter(fake);
    return yield* AdapterHarness.open(adapter, {
      threadId: ThreadId.make("thread-pi-read-only"),
      providerSessionId: ProviderSessionId.make("provider-session-pi-read-only"),
      modelSelection: selection,
      runtimePolicy: {
        ...policy,
        ...(readOnlyResearch ? { readOnlyResearch: "research" as const } : {}),
      },
      promptSuggestions: Effect.succeed(true),
      backgroundCompaction: Effect.succeed(true),
    });
  });

  it.effect("launches with built-in read tools only and sends no T3 extension commands", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi({ autoCompletePrompt: true, ...withCommands([]) });
      const harness = yield* open(fake, true);
      const thread = yield* harness.ensureThread();
      const args = fake.lastSpawn().args;
      assert.deepEqual(args.slice(-readOnlyTail.length), readOnlyTail);
      assert.notInclude(args, "--extension");
      const { terminal } = yield* thread.turn("Look around", {
        modelSelection: {
          ...selection,
          options: [{ id: "serviceTier", value: "priority" }],
        },
      });
      assert.equal(terminal.status, "completed");
      const prompts = fake.requestsOf("prompt").map((request) => String(request["message"]));
      assert.deepEqual(prompts, ["Look around"]);
      assert.lengthOf(fake.requestsOf("bash"), 0);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("refuses a Pi that still loads an extension command", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi(withCommands([{ name: "todos", source: "extension" }]));
      const failure = yield* open(fake, true).pipe(Effect.flip);
      assert.isTrue(isProtocolError(failure.cause));
      assert.include(String((failure.cause as { detail?: unknown }).detail), "extension command");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects a read-only turn on a session that was not launched read-only", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi({ autoCompletePrompt: true });
      const harness = yield* open(fake, false);
      const thread = yield* harness.ensureThread();
      const failure = yield* thread
        .startTurn("Research", { runtimePolicy: { readOnlyResearch: "research" } })
        .pipe(Effect.flip);
      assert.isTrue(isProtocolError(failure.cause));
      assert.include(
        String((failure.cause as { detail?: unknown }).detail),
        "not launched read-only",
      );
      assert.lengthOf(fake.requestsOf("prompt"), 0);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("materializePiT3McpExtension", () => {
  // A pi launch concurrent with the materialize reads the extension file from
  // disk; a truncate-then-write exposes an empty or partial file mid-write and
  // the launch loads a broken extension.
  it.live("never exposes a torn extension file to a concurrent reader", () =>
    Effect.gen(function* () {
      const fs = yield* NodeFS.FileSystem;
      const path = yield* NodePath.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-atomic-" });
      const anomalies: Array<string> = [];
      const stopAfter = 120;
      const writer = yield* Effect.forkChild(
        Effect.gen(function* () {
          for (let index = 0; index < stopAfter; index += 1) {
            yield* fs
              .remove(path.join(directory, "pi-t3-mcp-extension.ts"), { force: true })
              .pipe(Effect.ignore);
            yield* Effect.all(
              [materializePiT3McpExtension(directory), materializePiT3McpExtension(directory)],
              { concurrency: "unbounded" },
            );
          }
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      );
      const reader = yield* Effect.forkChild(
        Effect.forever(
          Effect.gen(function* () {
            const text = yield* fs
              .readFileString(path.join(directory, "pi-t3-mcp-extension.ts"))
              .pipe(Effect.option);
            if (Option.isNone(text)) return; // Missing between writes: legitimate.
            // A read that SUCCEEDS must return the full extension: an empty or
            // partial read means the writer truncated the file mid-write.
            if (text.value.length === 0) {
              anomalies.push("empty: truncated mid-write");
            } else if (text.value.length !== PI_T3_MCP_EXTENSION_SOURCE.length) {
              anomalies.push(
                `partial: ${text.value.length} of ${PI_T3_MCP_EXTENSION_SOURCE.length} chars`,
              );
            }
          }),
        ),
      );
      yield* Fiber.join(writer);
      yield* Fiber.interrupt(reader);
      expect(anomalies).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("pi-brain extension injection", () => {
  it("injects pi-brain extension and brain env vars while skipping read-only and disabled runs", () => {
    const enabled = buildPiRpcLaunch({
      launchArgs: [],
      environment: {
        [T3_KNOWLEDGE_DIR_ENV]: "/stale/knowledge",
        [T3_PI_BRAIN_SESSION_ID_ENV]: "stale-session",
      },
      mcpSession,
      extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
      brainExtensionPath: "/tmp/cache/pi-brain-extension.ts",
      brainEnv: {
        knowledgeDir: "/state/knowledge",
        knowledgeProjectKey: "proj-1",
        knowledgePromptBudget: 2048,
        knowledgeEnabled: true,
        sessionId: "thread-42",
      },
    });
    assert.deepEqual(enabled.args, [
      "--mode",
      "rpc",
      "--extension",
      "/tmp/cache/pi-t3-mcp-extension.ts",
      "--extension",
      "/tmp/cache/pi-brain-extension.ts",
    ]);
    assert.equal(enabled.env[T3_KNOWLEDGE_DIR_ENV], "/state/knowledge");
    assert.equal(enabled.env[T3_KNOWLEDGE_PROJECT_KEY_ENV], "proj-1");
    assert.equal(enabled.env[T3_KNOWLEDGE_PROMPT_BUDGET_ENV], "2048");
    assert.equal(enabled.env[T3_KNOWLEDGE_ENABLED_ENV], "1");
    assert.equal(enabled.env[T3_PI_BRAIN_SESSION_ID_ENV], "thread-42");

    for (const restricted of [
      { disableExtensions: true as const },
      { readOnlyResearch: "files" as const },
    ]) {
      const launch = buildPiRpcLaunch({
        launchArgs: [],
        environment: {
          [T3_KNOWLEDGE_DIR_ENV]: "/stale/knowledge",
          [T3_KNOWLEDGE_PROJECT_KEY_ENV]: "stale-project",
          [T3_KNOWLEDGE_PROMPT_BUDGET_ENV]: "999",
          [T3_KNOWLEDGE_ENABLED_ENV]: "1",
          [T3_PI_BRAIN_SESSION_ID_ENV]: "stale-session",
        },
        mcpSession,
        extensionPath: "/tmp/cache/pi-t3-mcp-extension.ts",
        brainExtensionPath: "/tmp/cache/pi-brain-extension.ts",
        brainEnv: {
          knowledgeDir: "/state/knowledge",
          sessionId: "thread-42",
        },
        ...restricted,
      });
      assert.notInclude(launch.args, "/tmp/cache/pi-brain-extension.ts");
      assert.isUndefined(launch.env[T3_KNOWLEDGE_DIR_ENV]);
      assert.isUndefined(launch.env[T3_KNOWLEDGE_PROJECT_KEY_ENV]);
      assert.isUndefined(launch.env[T3_KNOWLEDGE_PROMPT_BUDGET_ENV]);
      assert.isUndefined(launch.env[T3_KNOWLEDGE_ENABLED_ENV]);
      assert.isUndefined(launch.env[T3_PI_BRAIN_SESSION_ID_ENV]);
    }
  });

  it.effect("materializes the standalone pi-brain extension bundle atomically", () =>
    Effect.gen(function* () {
      const fs = yield* NodeFS.FileSystem;
      const path = yield* NodePath.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-brain-ext-" });
      const dest = yield* materializePiBrainExtension(dir);
      assert.isTrue(dest.endsWith(`/${PI_BRAIN_EXTENSION_FILENAME}`));
      const written = yield* fs.readFileString(path.join(dir, PI_BRAIN_EXTENSION_FILENAME));
      assert.equal(written, buildStandalonePiBrainBundle());
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
