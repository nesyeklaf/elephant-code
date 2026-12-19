/** The `appContext` key of the knowledge index in agent prompts. */
export const KNOWLEDGE_INDEX_CONTEXT_KEY = "t3_knowledge_index";

export interface KnowledgeToolNames {
  readonly search: string;
  readonly read: string;
  readonly write: string;
}

export const T3_KNOWLEDGE_TOOLS: KnowledgeToolNames = {
  search: "t3_knowledge_search",
  read: "t3_knowledge_read",
  write: "t3_knowledge_write",
};

// pi-brain registers its own tools over the same folders.
export const PI_BRAIN_KNOWLEDGE_TOOLS: KnowledgeToolNames = {
  search: "knowledge_search",
  read: "knowledge_read",
  write: "knowledge_write",
};

/** The index as an agent sees it: what it is, how to load more, then one line per item. */
export const knowledgeIndexContextText = (index: string): string =>
  [
    "Knowledge base: notes saved from earlier work in this project and across projects.",
    `Each line is [scope/slug] title: summary. Call ${T3_KNOWLEDGE_TOOLS.read} with the scope and slug before you rely on an item, ${T3_KNOWLEDGE_TOOLS.search} to find items not listed, and ${T3_KNOWLEDGE_TOOLS.write} to save a durable finding.`,
    index,
  ].join("\n");

/**
 * The note after `/learn`, empty for a bare `/learn`, or null when the message is not one.
 * Attachments make it an ordinary message.
 */
export const parseLearnCommand = (
  text: string,
  attachmentCount: number,
): { readonly note: string } | null => {
  if (attachmentCount > 0) return null;
  const match = /^\/learn(?:\s+([\s\S]*))?$/iu.exec(text.trim());
  return match === null ? null : { note: (match[1] ?? "").trim() };
};

/** What the agent receives instead of the `/learn` message the user sees. */
export const learnInstruction = (note: string, tools: KnowledgeToolNames): string =>
  note.length === 0
    ? [
        "The user asked you to save what is worth keeping from this thread to the knowledge base.",
        `Check existing items with ${tools.search} first and update a matching item (same scope and slug) instead of creating a duplicate. Save each durable lesson with ${tools.write}: decisions and their reasons, conventions, commands that worked, pitfalls and their fixes. Use scope "project" for this codebase and "global" only for facts that hold everywhere. Leave out secrets and anything the code already shows.`,
        "Then reply with the items you saved or updated, one line each. If nothing is worth keeping, say so.",
      ].join("\n\n")
    : [
        "The user asked you to save this to the knowledge base:",
        "<note>",
        note,
        "</note>",
        `Check existing items with ${tools.search} first and update a matching item (same scope and slug) instead of creating a duplicate; otherwise create one with ${tools.write}. Add the context from this thread that makes the note useful later. Use scope "project" unless the note holds in any project.`,
        "Then reply with the item you saved, in one line.",
      ].join("\n");
