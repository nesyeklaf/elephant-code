import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Artifact bodies stay in the provider's brain folder; this holds only their metadata.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_projection_artifacts (
      artifact_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_artifacts_thread_status_idx
    ON orchestration_v2_projection_artifacts (thread_id, status)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_artifacts_thread_name_idx
    ON orchestration_v2_projection_artifacts (thread_id, name)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_artifacts_run_idx
    ON orchestration_v2_projection_artifacts (run_id)
  `;
});
