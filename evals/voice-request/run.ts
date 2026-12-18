import * as NodeUtil from "node:util";
import { makePiTextGeneration } from "../../packages/provider-pi/src/server/textGeneration.ts";
import { PiSettings } from "../../packages/provider-pi/src/settings.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CodexSettings, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ServerConfig from "../../apps/server/src/config.ts";
import { makeCodexTextGeneration } from "../../apps/server/src/textGeneration/CodexTextGeneration.ts";
import {
  buildVoiceRequestPrompt,
  parseVoiceRequestReply,
  withLowReasoningEffort,
} from "../../apps/server/src/speech/voiceRequest.ts";
import { makeOpenCodeTextGeneration } from "../shared/opencode.ts";
import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    provider: { type: "string", default: "codex" },
    baseline: { type: "string" },
    case: { type: "string" },
    samples: { type: "string", default: "3" },
  },
});
const { out, model, provider } = values;
const samples = Number(values.samples);
const fixtures = cases.filter((fixture) => !values.case || fixture.id === values.case);
if (
  !out ||
  !model ||
  !fixtures.length ||
  !Number.isSafeInteger(samples) ||
  samples < 1 ||
  (provider !== "codex" && provider !== "opencode" && provider !== "pi")
) {
  throw new Error(
    "Use --out <directory> --model <configured model> [--provider codex|opencode|pi] [--case <id>] [--samples <count>] [--baseline <results.json>].",
  );
}
const Results = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      sample: Schema.Number,
      passed: Schema.Boolean,
      reasons: Schema.Array(Schema.String),
      reply: Schema.optionalKey(Schema.String),
      error: Schema.optionalKey(Schema.String),
    }),
  ),
);
const decodeSettings = Schema.decodeEffect(CodexSettings);
const decodePiSettings = Schema.decodeEffect(PiSettings);
const decodeResults = Schema.decodeEffect(Results);
const encodeRows = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const passes = (rows: ReadonlyArray<{ readonly passed: boolean }>) =>
  rows.filter((row) => row.passed).length;

await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-voice-request-eval-" });
    const service = yield* provider === "opencode"
      ? makeOpenCodeTextGeneration(cwd)
      : provider === "pi"
        ? makePiTextGeneration(yield* decodePiSettings({}))
        : makeCodexTextGeneration(yield* decodeSettings({}));
    const baseline = values.baseline
      ? yield* fs.readFileString(values.baseline).pipe(Effect.flatMap(decodeResults))
      : [];
    const results = [];
    const summary = [];
    for (const fixture of fixtures) {
      const rows = [];
      for (let sample = 1; sample <= samples; sample++) {
        // A high effort in the chat's selection must still run at a low one.
        const modelSelection = withLowReasoningEffort({
          instanceId: ProviderInstanceId.make(provider),
          model,
          ...(provider === "codex" ? { options: [{ id: "reasoningEffort", value: "xhigh" }] } : {}),
        });
        const generated = yield* service
          .generateTranscriptionPostProcessing({
            purpose: "voice-request",
            cwd,
            prompt: buildVoiceRequestPrompt(fixture.transcript, fixture.context),
            modelSelection,
          })
          .pipe(Effect.result);
        let row: (typeof Results.Type)[number];
        if (Result.isSuccess(generated)) {
          const reply = generated.success.transcription;
          const graded = grade(fixture.expect, parseVoiceRequestReply(reply, fixture.context));
          row = { id: fixture.id, sample, reply, passed: graded.pass, reasons: graded.reasons };
        } else {
          row = {
            id: fixture.id,
            sample,
            error: generated.failure.message,
            passed: false,
            reasons: ["The provider failed."],
          };
        }
        rows.push(row);
        results.push(row);
        yield* Effect.log(fixture.id + " sample " + sample + ": " + (row.passed ? "pass" : "fail"));
      }
      const before = baseline.filter((row) => row.id === fixture.id);
      summary.push({
        id: fixture.id,
        passed: passes(rows),
        samples,
        // Half or more failing samples fail the case.
        failed: (samples - passes(rows)) * 2 >= samples,
        ...(before.length
          ? { baselinePassed: passes(before), baselineSamples: before.length }
          : {}),
      });
    }
    const failed = summary.filter((row) => row.failed);
    yield* Effect.log(
      summary.length -
        failed.length +
        "/" +
        summary.length +
        " cases pass." +
        (failed.length ? " Failed: " + failed.map((row) => row.id).join(", ") : ""),
    );
    yield* fs.makeDirectory(out, { recursive: true });
    for (const [name, rows] of [
      ["results", results],
      ["summary", summary],
    ] as const) {
      yield* fs.writeFileString(path.join(out, name + ".json"), yield* encodeRows(rows));
    }
    if (failed.length) process.exitCode = 1;
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-voice-request-eval-state-" }).pipe(
        Layer.provideMerge(
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
        ),
      ),
    ),
    Effect.scoped,
  ),
);
