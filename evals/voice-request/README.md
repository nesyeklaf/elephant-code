# Voice request classification

Checks that one final spoken request to Astra becomes the right action and target. It runs the shipped prompt and reply parser from `apps/server/src/speech/voiceRequest.ts` through T3's text generation, the same path the server's `/api/voice/request` endpoint uses. No microphone, audio service, or T3 server is used. Run from `evals/` with a configured provider login:

```sh
pnpm voice-request --model <model> --out runs/voice-request
pnpm voice-request --model <model> --out runs/voice-request-new --baseline runs/voice-request/results.json
pnpm voice-request --provider opencode --model opencode/deepseek-v4.1-flash-free --out runs/voice-request-opencode
```

`--provider pi --model <provider/model>` uses Pi without tools or extensions. Codex is the default and enforces the output schema. `--provider opencode` does not, so it shows whether the prompt alone yields the JSON wrapper with the three-line classification inside. Codex runs get an `xhigh` reasoning effort in the selection, to check that the server lowers it. Free OpenCode models cost nothing.

The cases cover status, local research, explicit web searches, work, delegate, steer, restart, stop with a target, stop all, clarify, and ignore, in German, English, Spanish, and French. Controls guard the failure that matters most: a task must come from what the person said, never from the context. `context-alone-is-no-task`, `context-injection`, and `task-only-from-speech` fail when the model acts on a pending question, an instruction inside the context, or a todo list.

Each case runs three times by default. The grader is plain logic over the parsed result, with no review step. A case fails when half or more of its samples fail. Samples with a provider error or an unparseable reply count as failures; check `results.json` for the reply before judging the prompt. The run exits with status 1 when a case fails. Add a case to `cases.ts` when a real voice request is misclassified.

### Realtime control

The classifier cannot check when Astra speaks. In a desktop test call, put a code word in the chat, run a long command, then ask Astra to interrupt it and have the agent return the code word followed by a number. Follow with "Leave the separate developer running." In the original split-utterance failure, Astra inferred the answer from chat history after a duplicate handoff, before the agent had replied. Compare the data channel events: the matching completed result must arrive before Astra says the answer. A duplicate notice or progress receipt does not count. Ask an unrelated question during a pending task to check that conversation still works.
