import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * An index of the knowledge folders on disk, which stay the source of truth.
 * Trigrams match 3+ character substrings, ignoring case and accents; without them search scans.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS knowledge_items (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      scope TEXT NOT NULL,
      project_id TEXT,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      pinned INTEGER NOT NULL,
      archived INTEGER NOT NULL,
      source_thread_ids_json TEXT NOT NULL,
      artifact_files_json TEXT NOT NULL,
      search_text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS knowledge_items_scope_project_slug_idx
    ON knowledge_items (scope, COALESCE(project_id, ''), slug)
  `;

  // Older system SQLite builds may lack these FTS5 options; only SQLITE_ERROR signals that.
  // Disk and I/O failures must fail the migration so the next startup retries it.
  yield* sql`
    CREATE VIRTUAL TABLE knowledge_items_search USING fts5(
      search_text,
      content = '',
      contentless_delete = 1,
      tokenize = 'trigram remove_diacritics 1'
    )
  `.pipe(
    Effect.catchIf(
      (cause) =>
        Predicate.hasProperty(cause.reason.cause, "errcode") && cause.reason.cause.errcode === 1,
      (cause) =>
        Effect.logWarning("Knowledge search index unavailable; search will scan items.", cause),
    ),
  );
});
