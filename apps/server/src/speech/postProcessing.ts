import {
  DEFAULT_SPEECH_POST_PROCESSING_PROMPT,
  type EnvironmentSpeechPostProcessingRequest,
  type EnvironmentVoiceRequestClassification,
  type EnvironmentVoiceRequestClassificationRequest,
  TextGenerationError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { buildTranscriptionPostProcessingPrompt } from "../textGeneration/TranscriptionPostProcessing.ts";
import { applySpeechAliases } from "./customWords.ts";
import { SpeechOperationError } from "./SpeechService.ts";
import {
  buildVoiceRequestPrompt,
  parseVoiceRequestReply,
  withLowReasoningEffort,
} from "./voiceRequest.ts";

export class SpeechPostProcessing extends Context.Service<
  SpeechPostProcessing,
  {
    readonly process: (
      input: EnvironmentSpeechPostProcessingRequest,
    ) => Effect.Effect<{ readonly text: string }, SpeechOperationError>;
    /** Classifies one spoken request with the chat's own model; it only reads the words. */
    readonly classifyRequest: (
      input: EnvironmentVoiceRequestClassificationRequest,
    ) => Effect.Effect<EnvironmentVoiceRequestClassification, SpeechOperationError>;
  }
>()("t3/speech/postProcessing/SpeechPostProcessing") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  return SpeechPostProcessing.of({
    process: Effect.fn("SpeechPostProcessing.process")(
      function* (input) {
        if (input.transcript.trim().length === 0) return { text: input.transcript };
        const settings = yield* settingsService.getSettings;
        const providers = yield* providerRegistry.getProviders;
        const { mode, customInstructions } = input.options.speechPostProcessingPrompt;
        const instructions =
          (mode === "custom" ? customInstructions.trim() : "") ||
          DEFAULT_SPEECH_POST_PROCESSING_PROMPT;
        // Providers run in a working directory; cleanup must not read a checkout.
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-voice-cleanup-" });
        const generated = yield* textGeneration.generateTranscriptionPostProcessing({
          cwd,
          prompt: buildTranscriptionPostProcessingPrompt(
            instructions,
            input.transcript,
            input.draft,
            input.options.speechCorrectionWord,
          ),
          modelSelection: resolveSpeechPostProcessingModelSelection(settings, providers),
        });
        const text = generated.transcription.trim();
        return {
          text:
            text.length > 0
              ? applySpeechAliases(text, input.options.speechCustomWords)
              : input.transcript,
        };
      },
      Effect.scoped,
      Effect.mapError((cause) => new SpeechOperationError({ operation: "post-processing", cause })),
    ),
    classifyRequest: Effect.fn("SpeechPostProcessing.classifyRequest")(
      function* (input) {
        const transcript = input.transcript.trim();
        if (transcript.length === 0) return { action: "ignore", text: "", target: 0 } as const;
        // Providers run in a working directory; classifying must not read a checkout.
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-voice-request-" });
        const generated = yield* textGeneration.generateTranscriptionPostProcessing({
          cwd,
          purpose: "voice-request",
          prompt: buildVoiceRequestPrompt(transcript, input.context),
          modelSelection: withLowReasoningEffort(input.modelSelection),
        });
        const classified = parseVoiceRequestReply(generated.transcription, input.context);
        if (classified === null) {
          return yield* new TextGenerationError({
            operation: "generateTranscriptionPostProcessing",
            detail: "The model did not return a usable voice request classification.",
          });
        }
        return classified;
      },
      Effect.scoped,
      Effect.mapError((cause) => new SpeechOperationError({ operation: "request", cause })),
    ),
  });
});

export const layer = Layer.effect(SpeechPostProcessing, make);
