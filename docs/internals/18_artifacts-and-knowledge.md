# Artifacts and persistent knowledge

This document records the boundaries, storage ownership, security invariants, and provider quirks behind thread artifacts and knowledge items. Read the linked source files for exact schemas and handlers.

## Two separate layers

Thread artifacts and knowledge items solve different lifecycle problems and do not share a table or folder tree.

Thread artifacts use four kinds: `plan`, `walkthrough`, `report`, and `note`. Each artifact belongs to one thread and stays inside the provider's own brain folder. T3 Code stores only compact metadata in `orchestration_v2_projection_artifacts` ([`155_ThreadArtifacts.ts`](../../apps/server/src/persistence/Migrations/155_ThreadArtifacts.ts)) and emits metadata-only `artifact.updated` events ([`brainArtifacts.ts`](../../packages/contracts/src/brainArtifacts.ts)).

Knowledge items use two scopes, `project` and `global`, and outlive individual threads. Disk folders under `<knowledgeDir>` are the source of truth, mirrored into SQLite for fast listing and search ([`156_KnowledgeItems.ts`](../../apps/server/src/persistence/Migrations/156_KnowledgeItems.ts), [`KnowledgeStore.ts`](../../apps/server/src/knowledge/KnowledgeStore.ts)).

Both coexist beside `ProposedPlan` and `html_render` without replacing them. Keeping them separate avoids coupling provider-native plan mode or sandboxed HTML previews to artifact file lifecycle.

## Wire budget and on-demand asset access

Thread snapshots and live `artifact.updated` events must never carry Markdown bodies or embedded images. Keeping bodies off the orchestration stream protects the thread transfer wire budget in [16_performance-regressions.md](./16_performance-regressions.md). In `@t3tools/pi-brain`, `buildT3ArtifactDetails` caps the serialized `t3Artifact` tool-detail payload strictly below 4096 bytes by truncating `summary` and then `title` if needed ([`storage.ts`](../../packages/pi-brain/src/storage.ts)).

Clients fetch artifact bodies and relative images on demand through signed `/api/assets` URLs with claim kinds `thread-artifact` and `knowledge-artifact` ([`AssetAccess.ts`](../../apps/server/src/assets/AssetAccess.ts)). Three security invariants govern every request:

1. Every request resolves the record live from `ProjectionStoreV2` or `KnowledgeStore`. A rolled-back artifact or deleted knowledge item stops serving even before its signed URL expires.
2. `canonicalFileInside` resolves symlinks on both the target file and its containing brain or `artifacts/` directory, enforces `isWithinRoot`, rejects dot-prefixed segments and `..` traversal, and passes through the server-internal path denylist (`makeIsServerInternalPath`).
3. `brainFileMimeType` permits only Markdown, plain text, and raster image MIME types. It explicitly rejects `image/svg+xml`, HTML, and scripts so nothing inside a brain folder can execute as an active document.

Approving an artifact via [`ThreadArtifactService.ts`](../../apps/server/src/orchestration-v2/ThreadArtifactService.ts) rejects `superseded` artifacts and records the status transition through `EventSinkV2`. Checkpoint rollback in [`CheckpointRollbackService.ts`](../../apps/server/src/orchestration-v2/CheckpointRollbackService.ts) marks discarded artifacts as `superseded` so they drop out of active review flows.

## Disk as source of truth and FTS5 fallback

External processes write directly into `<knowledgeDir>`: standalone Pi runs `@t3tools/pi-brain` outside the T3 server, and users can edit Markdown files in place. Because of that, [`KnowledgeStore.ts`](../../apps/server/src/knowledge/KnowledgeStore.ts) treats `<knowledgeDir>/<scope>/...` as authoritative rather than SQLite.

Before `list` or `search` queries SQLite, `KnowledgeStore` acquires its semaphore, walks the `global/` and `project/<projectKey>/` folders, and reindexes only items whose `updatedAt` changed while removing rows whose folders disappeared. Both `KnowledgeStore` and `@t3tools/pi-brain` share the same directory layout (`metadata.json` plus `artifacts/*.md`) and the same `projectKey` sanitization rules so cross-process writes stay interoperable without a daemon lock.

SQLite FTS5 trigram indexing in [`156_KnowledgeItems.ts`](../../apps/server/src/persistence/Migrations/156_KnowledgeItems.ts) uses `tokenize = 'trigram remove_diacritics 1'`. System SQLite builds without those FTS5 options fail with `SQLITE_ERROR` and `errcode === 1`, because T3 opens SQLite with extension loading disabled. The migration catches only `errcode === 1` and logs a warning so real disk or I/O failures still abort startup. At query time, `KnowledgeStore.search` sends 3+ character tokens to `knowledge_items_search MATCH` when FTS5 exists and applies escaped `LIKE` filters for 1 to 2 character tokens or when FTS5 is absent.

## Provider boundaries and Antigravity ACP quirks

### Pi and `@t3tools/pi-brain`

`packages/pi-brain` has zero Effect or T3 server dependencies so users can load it directly in terminal Pi via `pi --extension` or `pi install`. When `piBrainAutoLoad` is enabled, [`mcpInjection.ts`](../../packages/provider-pi/src/server/mcpInjection.ts) calls `buildStandalonePiBrainBundle` from [`index.ts`](../../packages/pi-brain/src/index.ts), stages the single-file bundle atomically into the Pi cache directory as `pi-brain-extension.ts`, and injects `--extension` plus `T3_KNOWLEDGE_*` and `T3_PI_BRAIN_SESSION_ID` into the Pi RPC process.

[`adapter.ts`](../../packages/provider-pi/src/server/adapter.ts) detects `result.details.t3Artifact` on tool completion, derives a deterministic `artifact:pi:<sha256-prefix>` identifier from `(threadId, name)`, and emits `artifact.updated`. On thread fork, the adapter copies the session brain directory via `copySessionBrain` without following symlinks or copying `.tmp` staging files.

### Antigravity ACP live-verified quirks

Live testing against `agy acp` established four behaviors that the adapter handles directly:

- `agy acp` permits writes inside `antigravity-acp/brain/<sessionId>/` internally under `default` mode without always sending `session/request_permission`. When permission is requested, [`AntigravityAcpSupport.ts`](../../apps/server/src/provider/acp/AntigravityAcpSupport.ts) checks canonical symlink containment with `realpathSync.native` up the ancestor chain and allows edit requests strictly inside that session's brain directory unless the sandbox policy is `readOnly`.
- On Windows, completed `tool_call_update` payloads report `locations[0].path` with a leading slash such as `/C:/Users/...`, whereas `rawInput.Path` keeps the native drive path `C:\Users\...`. [`AntigravityProtocol.ts`](../../apps/server/src/provider/acp/AntigravityProtocol.ts) prefers `rawInput.Path` and normalizes `/C:/...` via `normalizeAntigravityWindowsPath`.
- `agy` emits inline `rawInput.ArtifactMetadata` with `UserFacing`, `RequestFeedback`, and `Summary`, and writes a companion `<name>.metadata.json` sidecar with `summary`, `updatedAt`, `requestFeedback`, and `userFacing`. [`AntigravityAdapter.ts`](../../apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.ts) falls back to reading `<name>.metadata.json` when inline metadata is incomplete, derives deterministic `artifact:antigravity:<sha256-prefix>` identifiers, and ignores `.system_generated/`, `.user_uploaded/`, and `scratch/`.
- `@t3tools/pi-brain` writes the same `<name>.metadata.json` sidecar fields and adds `kind`, `title`, `revision`, and `createdAt` so both providers share one sidecar contract.

## Background distillation and MCP constraints

Background knowledge distillation stays off the turn-execution critical path. Distillation work runs on a dedicated non-blocking `knowledge` lane in [`EffectOutbox.ts`](../../apps/server/src/orchestration-v2/EffectOutbox.ts), debounced by `knowledgeDistillIdleMinutes` and gated by `knowledgeDistillMinTurns`. Manual triggers go through `knowledge.distillNow` in [`KnowledgeDistiller.ts`](../../apps/server/src/knowledge/KnowledgeDistiller.ts).

Model selection resolves `knowledgeModelSelection` first and falls back to `textGenerationModelSelection` when `null`. Distillation prompts compare candidate takeaways against the active knowledge index using a merge-first rule: replace content when the distiller read the existing body, append under `## From "<thread title>"` otherwise, create a new item when no matching slug exists, or skip. Automatic distillation never modifies `pinned` or `archived` items, and neither distillation nor agent tools delete items silently; pruning stays explicit through `archived` or user-confirmed deletion.

Agents without `@t3tools/pi-brain`, such as Antigravity, Claude, and Codex, access the same store through T3's MCP server ([`McpHttpServer.ts`](../../apps/server/src/mcp/McpHttpServer.ts)). `t3_knowledge_write` stays restricted to agents inside T3 threads (`hiddenFromOutsideClients`), while outside MCP callers can only search and read global items. Antigravity reaches deferred tools via `tool_call` proxy mode, configured by `deferMcpTools: "proxy"` in [`AntigravityAdapter.ts`](../../apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.ts).
