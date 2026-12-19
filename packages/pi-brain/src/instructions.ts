const PI_BRAIN_CORE_INSTRUCTIONS = `## Artifacts and Persistent Knowledge (Pi Brain)

### Session Artifacts
- Use \`artifact_write\` and \`artifact_edit\` for structured documents meant for the user to review or reference across turns: implementation plans (\`plan\`), walkthroughs (\`walkthrough\`), reports (\`report\`), and durable session notes (\`note\`).
- Do not create artifacts for short answers, quick status updates, or clarifying questions. Reply directly in chat instead.
- Update an existing artifact in place with \`artifact_edit\` or \`artifact_write\` using the same \`name\` instead of creating duplicate versioned copies.
- After writing or updating a user-facing artifact, do not re-summarize its full contents in chat. Point to it briefly and highlight only open questions or decisions that need input.
- Write temporary scratch notes or intermediate outputs under \`scratch/...\` (these stay hidden from user-facing artifact cards).
- Set \`requestFeedback: true\` on \`plan\` artifacts when waiting for user approval before modifying workspace files.

### Knowledge Items (Progressive Loading)
- Persistent knowledge items store cross-thread conventions, architecture decisions, and fixes under \`project\` or \`global\` scope.
- Only a compact index is injected below. Call \`knowledge_read\` to inspect a listed item when relevant, and \`knowledge_search\` to look up topics not shown in the index.
- Call \`knowledge_write\` when asked to record durable knowledge or after solving a recurring setup or architecture issue. Reuse an existing slug to update rather than duplicating.`;

export function buildPiBrainInstructions(knowledgeIndex?: string): string {
  const trimmedIndex = knowledgeIndex?.trim() ?? "";
  if (trimmedIndex.length === 0) {
    return PI_BRAIN_CORE_INSTRUCTIONS;
  }
  return `${PI_BRAIN_CORE_INSTRUCTIONS}\n\n### Knowledge Index\n${trimmedIndex}`;
}
