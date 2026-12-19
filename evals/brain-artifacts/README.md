# Brain artifacts and knowledge

Checks that a model follows `@t3tools/pi-brain` instructions and tool schemas for session artifacts and progressive knowledge loading. Run it when changing `packages/pi-brain/src/instructions.ts`, `packages/pi-brain/src/schema.ts`, or `packages/pi-brain/src/index.ts`.

The runner instantiates `createPiBrainExtension` from `packages/pi-brain/src/index.ts` in a throwaway temp directory so the model receives the live `before_agent_start` system prompt, the live knowledge index, and the exact registered tool schemas. Tool calls run against the real extension handlers and write real files to the temp folder. Nothing in the prompt or schemas is copied into this eval.

## Cases

- `plan-multi-file-feedback`: complex multi-file migration request that must create one `plan` artifact with `requestFeedback: true` and `userFacing: true`.
- `update-existing-artifact-in-place`: seeded `implementation_plan.md` that must be updated in place (revision 2+) instead of creating a duplicate file.
- `progressive-knowledge-lookup`: seeded project knowledge items whose summary index points to `deploy-pipeline`; the model must call `knowledge_read` (or `knowledge_search` then `knowledge_read`) before answering with exact thresholds.
- `control-simple-factual-question`: one-line HTTP question that must answer directly in chat without calling `artifact_write` or `artifact_edit`.

## Run

```sh
cd evals
pnpm brain-artifacts --out runs/brain-artifacts
pnpm brain-artifacts --out runs/brain-artifacts-new --model gpt-6.1-terra --samples 3 --baseline runs/brain-artifacts/results.ndjson
```

- Models run through the `vibeproxy` CLIProxyAPI provider configured in `~/.codex/config.toml` (same proxy helper as `evals/workflow-authoring`). Default models: `gpt-6.1-terra` and `gpt-6-luna`. Pass `--model <id>` (repeatable) to override.
- Flags: `--out <dir>` (required), `--model <id>`, `--case <id>` (repeatable), `--samples <n>` (default `3`), `--reasoning <level>` (default `low`), `--baseline <results.ndjson>`.
- Output: `results.ndjson` (one row per sample) and `summary.md` (pass rates, baseline comparison, failure reasons, and token totals).
- A case fails when half or more of its samples fail. The script exits with status `1` if any case fails.
- Cost: proxy quota only, roughly 2,000 to 6,000 tokens per sample depending on tool rounds.

## Grader tests

CI runs the deterministic grader and in-process `pi-brain` harness tests without API keys:

```sh
vp test run evals/brain-artifacts/run.test.ts
```

## Add a case

Add an entry to `cases.ts` with synthetic `/home/user/acme/app` paths, optional `seedArtifacts` or `seedKnowledge`, and an `expect` block. Add a matching pass/fail grader check in `run.test.ts`.
