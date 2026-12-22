# Thread artifacts and persistent knowledge

T3 Code Elephant separates working documents tied to one thread from durable notes shared across threads. Thread artifacts stay attached to a single conversation, while knowledge items persist across conversations for a project or an entire environment. Both open in the same Markdown viewer.

## Thread artifacts and knowledge items

Thread artifacts hold structured documents that an agent writes while solving a task. Each artifact has one of four kinds: plan, walkthrough, report, or note. Files written under `scratch/` stay hidden from artifact cards and hold intermediate agent notes.

Knowledge items store reusable conventions, architecture decisions, test commands, and recurring fixes that outlive individual threads. Each knowledge item belongs to either a project scope or a global scope. Project items appear in prompts for that project alongside global items. Global items apply to every project in the environment.

Both systems stay separate from proposed plans and inline HTML renders. Proposed plans follow a provider's native plan mode, and HTML renders embed standalone visual pages in chat replies.

## Working with thread artifacts

When an agent writes or updates a user-facing artifact, T3 Code adds a compact card to the thread timeline. The card shows the artifact kind, title, summary, revision badge after the first revision, status badge, and an "Open" button.

Clicking "Open" loads the artifact body on demand in the right panel. The right panel renders Markdown, Mermaid diagrams, and relative images saved inside the same session brain folder. The toolbar at the top of the panel provides four controls:

- Toggle between rendered Markdown and read-only Markdown source.
- Copy the Markdown body to the clipboard.
- Open the actions menu to download the file as Markdown, save a copy into the thread's workspace, or reload the file from disk.
- Approve or send review comments when the artifact requests feedback.

### Reviewing and approving artifacts

When an agent sets `requestFeedback: true` on an active artifact, the timeline card shows a "Review requested" badge and the right panel displays a review bar. If auto-open is enabled in settings, T3 Code opens the right panel automatically once per new revision.

Select any rendered text inside the right panel to attach inline comments to the composer. From the review bar, choose one of two actions:

- "Send comments" submits your inline comments and any draft text in the composer so the agent can revise the artifact.
- "Approve & continue" marks the artifact as approved and sends an approval message so the agent continues with the next step.

### Revisions, thread details, forks, and rollbacks

Every update to the same artifact file increments its revision counter in place rather than creating a second card. The Artifacts section in the thread details panel lists every user-facing artifact for the thread, sorted by most recent update, so you can reopen any document without scrolling the timeline.

Forking a Pi thread copies the session brain directory into the new session so the fork starts with the same artifact files. Rolling back a thread to an earlier checkpoint marks artifacts created in discarded turns as superseded. Superseded artifacts cannot be approved, and their asset URLs stop serving once the turn is rolled back.

## Working with knowledge items

Open the Knowledge Manager at `/knowledge` from the sidebar or by running "Open knowledge" in the command palette. If you are connected to multiple environments, pick the target environment from the header selector.

### Browsing, searching, and editing

Filter the list by All, Project, Global, or Archived, and narrow project items with the project selector. The search box queries titles, summaries, slugs, and Markdown bodies through SQLite FTS5 search.

Select an item to preview its Markdown files. Click the edit button to update the title, summary, file name, or Markdown content, or click "New item" in the header to create an item manually. Each item stores its files inside an `artifacts/` folder, with `overview.md` as the default entry file.

Every item records the threads that created or updated it. Click any chip under "Source threads" to jump directly back to that conversation.

### Pinning, archiving, and size hygiene

T3 Code never deletes knowledge items silently. Instead, use two explicit lifecycle controls:

- Pin an item to keep it sorted first in listings and prioritized inside the agent prompt index.
- Archive an item to exclude it from active listings, default searches, and agent prompts without removing its files from disk. You can restore any archived item from the Archived filter.

If you want to remove an item permanently, click Delete and confirm the dialog. Deletion removes the item folder and all of its Markdown files from disk. When an active scope grows past 30 items, the Knowledge Manager displays a banner suggesting that you archive or merge older entries so prompt indexes stay concise.

### Automatic distillation, manual runs, and `/learn`

When automatic distillation is enabled, T3 Code watches settled threads in the background. After a thread meets the minimum completed turn count and stays idle for the configured delay, the background distiller inspects the thread against the existing knowledge index. It merges updates into existing slugs when a topic already exists, creates a new item when a durable pattern is missing, or skips the thread when nothing warrants saving. Automatic distillation never modifies pinned or archived items.

You can also trigger knowledge capture directly:

- Click "Distill active thread" in `/knowledge` to queue distillation immediately for the active thread.
- Type `/learn` at the start of a chat message to instruct the agent to save or update a persistent knowledge item from the current conversation.
- Agents connected to T3's MCP server can call `t3_knowledge_search`, `t3_knowledge_read`, and `t3_knowledge_write` directly during a turn.

At thread start, T3 Code injects only a compact index of active knowledge titles and summaries within the configured token budget. Agents load full files on demand through search and read tools instead of filling every prompt with the entire knowledge store.

## Settings

Open `/settings/knowledge` to configure artifacts and persistent knowledge. Every setting below supports environment defaults and per-project overrides.

| Setting                       | Default | Description                                                                                                                                      |
| ----------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `artifactsEnabled`            | `true`  | Shows thread artifact cards in the timeline and allows opening them in the right panel.                                                          |
| `artifactsAutoOpenOnFeedback` | `true`  | Opens the right panel automatically when a new artifact revision sets `requestFeedback: true`.                                                   |
| `piBrainAutoLoad`             | `true`  | Loads the bundled Pi Brain extension into Pi sessions automatically.                                                                             |
| `knowledgeEnabled`            | `true`  | Enables persistent project and global knowledge items and injects the knowledge index into agent prompts.                                        |
| `knowledgeAutoDistill`        | `true`  | Runs automatic background distillation for settled threads.                                                                                      |
| `knowledgeModelSelection`     | `null`  | Dedicated model for background distillation. When `null`, T3 Code uses `textGenerationModelSelection`.                                           |
| `knowledgeDistillIdleMinutes` | `5`     | Whole minutes a settled thread stays idle before automatic distillation runs. Valid range is 1 to 1440.                                          |
| `knowledgeDistillMinTurns`    | `2`     | Minimum completed turns required before automatic distillation considers a thread. Valid range is 1 to 1000.                                     |
| `knowledgePromptTokenBudget`  | `1500`  | Approximate token budget for the knowledge index injected at thread start. Set to `0` to omit the index from prompts. Valid range is 0 to 32000. |
| `knowledgeDirectory`          | `null`  | Custom folder path for knowledge item storage. Leave blank to use `<stateDir>/knowledge/`.                                                       |
| `knowledgeInstructions`       | `""`    | Extra guidance appended to the distiller prompt describing what to capture, ignore, or merge.                                                    |

## Provider guide

### Pi

When `piBrainAutoLoad` is enabled, T3 Code materializes the standalone `@t3tools/pi-brain` extension into its cache directory and passes it to Pi via `--extension`. The extension registers seven tools: `artifact_write`, `artifact_edit`, `artifact_read`, `artifact_list`, `knowledge_search`, `knowledge_read`, and `knowledge_write`.

T3 Code passes the active environment's settings to Pi through environment variables:

- `T3_KNOWLEDGE_DIR` sets the shared knowledge directory.
- `T3_KNOWLEDGE_PROJECT_KEY` maps the active project to its folder under `project/`.
- `T3_KNOWLEDGE_PROMPT_BUDGET` passes the prompt token budget.
- `T3_KNOWLEDGE_ENABLED` toggles prompt index injection (`1` or `0`).
- `T3_PI_BRAIN_SESSION_ID` aligns the session brain folder with the thread's Pi session.

You can also run `@t3tools/pi-brain` in standalone terminal Pi outside T3 Code:

```sh
pi --extension ./packages/pi-brain/src/index.ts
```

Or install the package into your Pi environment:

```sh
pi install ./packages/pi-brain
```

To share the same knowledge store between T3 Code Elephant and terminal Pi, set `T3_KNOWLEDGE_DIR` in your shell to match `<stateDir>/knowledge/` or your custom `knowledgeDirectory` setting. When `T3_KNOWLEDGE_DIR` is unset, standalone Pi stores knowledge items in `~/.pi/agent/knowledge/`. Set `T3_PI_BRAIN_PLAN_GATE=1` to make the extension block `write` and `edit` workspace calls while a plan artifact has `requestFeedback: true`.

### Antigravity

T3 Code detects Antigravity artifact edits automatically without an extra extension. When Antigravity writes or edits a file under the session's `brain/<sessionId>/` directory, the adapter reads inline `ArtifactMetadata` or the companion `<name>.metadata.json` sidecar file and emits a thread artifact update. Files inside `.system_generated/`, `.user_uploaded/`, and `scratch/` are ignored as user-facing artifacts.

On Windows, Antigravity reports some tool update paths with a leading slash such as `/C:/Users/...`. T3 Code normalizes those paths automatically so artifact cards and asset loading work consistently on Windows, macOS, and Linux.

Antigravity sessions read and write shared T3 knowledge items through T3's MCP server tools: `t3_knowledge_search`, `t3_knowledge_read`, and `t3_knowledge_write`.

## Storage layout and troubleshooting

Thread artifacts live in provider-managed brain directories:

- Pi writes to `~/.pi/agent/brain/<sessionId>/`. Override the root with `T3_PI_BRAIN_DIR` or `PI_CODING_AGENT_DIR`.
- Antigravity writes to `<GEMINI_HOME>/antigravity-acp/brain/<sessionId>/` by default. A [terminal instance](./providers-antigravity.md#continue-a-chat-in-the-terminal) uses `<GEMINI_HOME>/antigravity-cli/brain/<sessionId>/`.

Each artifact file has a sidecar `<name>.metadata.json` storing summary, timestamps, feedback flag, and visibility.

Knowledge items live as plain Markdown folders on disk under `<stateDir>/knowledge/` or your configured `knowledgeDirectory`:

- Global items use `<knowledgeDir>/global/<slug>/metadata.json` and `<knowledgeDir>/global/<slug>/artifacts/*.md`.
- Project items use `<knowledgeDir>/project/<projectKey>/<slug>/metadata.json` and `<knowledgeDir>/project/<projectKey>/<slug>/artifacts/*.md`.

### Common issues

- If an artifact body fails to load in the right panel, verify that the connected client has file-read permission on the environment and that the artifact did not come from a rolled-back turn. Click "Reload artifact" in the actions menu if an external process updated the file.
- If relative images do not appear inside an artifact, place the image files inside the same session brain folder and reference them with a relative path. T3 Code blocks paths outside the brain folder and does not serve SVG or HTML files from brain directories.
- If the knowledge index is missing from agent prompts, confirm `knowledgeEnabled` is on and `knowledgePromptTokenBudget` is greater than `0` in `/settings/knowledge`.
- If terminal Pi does not see T3 Code's knowledge items, export `T3_KNOWLEDGE_DIR` pointing to the same folder configured in T3 Code. T3 Code rescans the knowledge directory on list and search, so edits made in terminal Pi appear in `/knowledge` immediately.
