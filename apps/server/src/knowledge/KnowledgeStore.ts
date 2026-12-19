import {
  KnowledgeError,
  KnowledgeItem,
  type KnowledgeArtifactFileName,
  KnowledgeItemId,
  type KnowledgeListInput,
  type KnowledgeReadInput,
  type KnowledgeReadResult,
  type KnowledgeScope,
  type KnowledgeSearchInput,
  type KnowledgeUpdateMetaInput,
  type KnowledgeWriteInput,
  type ProjectId,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";

// The folders on disk are the source of truth, in the layout pi-brain reads and writes:
// `<root>/global/<slug>/` and `<root>/project/<projectKey>/<slug>/`, each with `metadata.json`
// and `artifacts/*`. Agents write there directly, so list and search rescan the folders first.

export const DEFAULT_KNOWLEDGE_FILE_NAME = "overview.md";
const SAFE_SLUG = /^[a-z0-9][a-z0-9_-]{0,95}$/u;
const SAFE_KEY = /^(?!\.\.?$)[A-Za-z0-9._-]{1,120}$/u;
const SAFE_FILE = /^(?!\.)[\w.-]{1,255}$/u;
const SEARCH_TEXT_MAX_LENGTH = 200_000;
const DEFAULT_SEARCH_LIMIT = 20;

/** The folder name of a project's items; pi-brain gets the same key. */
export const knowledgeProjectKey = (projectId: string): string => {
  const cleaned = projectId
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/gu, "-")
    .replace(/^\.+/u, "")
    .replace(/-+/gu, "-")
    .replace(/^-|-$/gu, "")
    .slice(0, 120);
  return cleaned.length === 0 ? "default" : cleaned;
};

interface ItemLocation {
  readonly scope: KnowledgeScope;
  readonly projectKey: string | null;
  readonly slug: string;
}

const knowledgeIdOf = (location: ItemLocation): string =>
  location.scope === "global"
    ? `global:${location.slug}`
    : `project:${location.projectKey ?? "default"}:${location.slug}`;

/** The id an item gets from its scope, project and slug, as `write` assigns it. */
export const knowledgeItemIdFor = (input: {
  readonly scope: KnowledgeScope;
  readonly projectId?: string | null | undefined;
  readonly slug: string;
}): KnowledgeItemId =>
  KnowledgeItemId.make(
    knowledgeIdOf({
      scope: input.scope,
      projectKey:
        input.scope === "project" ? knowledgeProjectKey(input.projectId ?? "default") : null,
      slug: input.slug,
    }),
  );

// A token is about four characters of English prose.
const CHARS_PER_TOKEN = 4;

/** One line per item, as agents and the distiller see the index. */
export const knowledgeIndexLine = (item: KnowledgeItem): string => {
  const summary = item.summary.replace(/\s+/gu, " ").trim();
  return `- [${item.scope}/${item.slug}] ${item.title}${item.pinned ? " (pinned)" : ""}${
    summary.length === 0 ? "" : `: ${summary}`
  }`;
};

/**
 * Project items before global ones, pinned before the rest, newest first, cut to the budget.
 * The last line says how many were left out, so an agent knows to search.
 */
export const formatKnowledgeIndex = (
  items: ReadonlyArray<KnowledgeItem>,
  tokenBudget: number,
): string => {
  const maxChars = Math.max(0, Math.floor(tokenBudget)) * CHARS_PER_TOKEN;
  if (maxChars === 0) return "";
  const rank = (item: KnowledgeItem) => (item.scope === "project" ? 0 : 2) + (item.pinned ? 0 : 1);
  const ordered = items
    .filter((item) => !item.archived)
    .toSorted(
      (a, b) =>
        rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt) || a.slug.localeCompare(b.slug),
    );
  const lines: Array<string> = [];
  let length = 0;
  for (const item of ordered) {
    const line = knowledgeIndexLine(item);
    if (length + line.length + 1 > maxChars) break;
    lines.push(line);
    length += line.length + 1;
  }
  const omitted = ordered.length - lines.length;
  if (omitted > 0) lines.push(`- (${omitted} more not listed)`);
  return lines.join("\n");
};

const parseKnowledgeId = (id: string): ItemLocation | undefined => {
  const [scope, first, second, ...rest] = id.split(":");
  if (rest.length > 0 || first === undefined) return undefined;
  if (scope === "global" && second === undefined && SAFE_SLUG.test(first)) {
    return { scope: "global", projectKey: null, slug: first };
  }
  if (
    scope === "project" &&
    second !== undefined &&
    SAFE_KEY.test(first) &&
    SAFE_SLUG.test(second)
  ) {
    return { scope: "project", projectKey: first, slug: second };
  }
  return undefined;
};

const decodeItem = Schema.decodeUnknownEffect(KnowledgeItem);

const KnowledgeItemRow = Schema.Struct({
  ...KnowledgeItem.fields,
  sourceThreadIds: Schema.fromJsonString(KnowledgeItem.fields.sourceThreadIds),
  artifactFiles: Schema.fromJsonString(KnowledgeItem.fields.artifactFiles),
});
const decodeRow = Schema.decodeUnknownEffect(KnowledgeItemRow);
const encodeRow = Schema.encodeEffect(KnowledgeItemRow);
const MetadataJson = Schema.fromJsonString(Schema.Unknown);
const decodeMetadataJson = Schema.decodeUnknownEffect(MetadataJson);

interface ItemRow {
  readonly pinned: number;
  readonly archived: number;
  readonly [column: string]: unknown;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

/** Reads metadata.json leniently, as pi-brain does; files the contracts cannot name are left out. */
const itemInputFromMetadata = (raw: unknown, location: ItemLocation, now: string) => {
  const meta = record(raw);
  const title = text(meta?.title);
  if (meta === undefined || title === undefined) return undefined;
  const updatedAt = text(meta.updatedAt) ?? now;
  const artifactFiles = (Array.isArray(meta.artifactFiles) ? meta.artifactFiles : []).flatMap(
    (entry) => {
      const file = record(entry);
      const name = text(file?.name);
      if (file === undefined || name === undefined || !SAFE_FILE.test(name)) return [];
      return [
        {
          name,
          relativePath: text(file.relativePath) ?? `artifacts/${name}`,
          ...(typeof file.summary === "string" ? { summary: file.summary } : {}),
          updatedAt: text(file.updatedAt) ?? updatedAt,
        },
      ];
    },
  );
  return {
    id: knowledgeIdOf(location),
    slug: location.slug,
    scope: location.scope,
    projectId: location.scope === "project" ? (text(meta.projectId) ?? location.projectKey) : null,
    title: title.slice(0, 200),
    summary: (typeof meta.summary === "string" ? meta.summary.trim() : "").slice(0, 2000),
    pinned: meta.pinned === true,
    archived: meta.archived === true,
    sourceThreadIds: (Array.isArray(meta.sourceThreadIds) ? meta.sourceThreadIds : []).filter(
      (value): value is string => typeof value === "string" && value.trim().length > 0,
    ),
    artifactFiles,
    createdAt: text(meta.createdAt) ?? updatedAt,
    updatedAt,
  };
};

const metadataFile = (item: KnowledgeItem, projectKey: string | null) => ({
  id: item.id,
  slug: item.slug,
  scope: item.scope,
  ...(projectKey === null ? {} : { projectKey }),
  ...(item.projectId === null ? {} : { projectId: item.projectId }),
  title: item.title,
  summary: item.summary,
  pinned: item.pinned,
  archived: item.archived,
  sourceThreadIds: item.sourceThreadIds,
  artifactFiles: item.artifactFiles,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});
const encodeMetadataFile = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/** FTS5 phrases for tokens of 3+ characters; shorter ones fall back to a substring match. */
const searchTokens = (query: string) => {
  const tokens = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((token) => token.length > 0);
  return {
    phrases: tokens.filter((token) => token.length >= 3),
    short: tokens.filter((token) => token.length < 3),
  };
};

const escapeLike = (value: string) => value.replace(/[\\%_]/gu, (match) => `\\${match}`);

const isKnowledgeError = Schema.is(KnowledgeError);

export interface KnowledgeStoreShape {
  readonly list: (
    input: KnowledgeListInput,
  ) => Effect.Effect<ReadonlyArray<KnowledgeItem>, KnowledgeError>;
  readonly read: (input: KnowledgeReadInput) => Effect.Effect<KnowledgeReadResult, KnowledgeError>;
  readonly write: (input: KnowledgeWriteInput) => Effect.Effect<KnowledgeItem, KnowledgeError>;
  readonly updateMeta: (
    input: KnowledgeUpdateMetaInput,
  ) => Effect.Effect<KnowledgeItem, KnowledgeError>;
  /** Removes the item's folder; false when it did not exist. */
  readonly delete: (knowledgeId: KnowledgeItemId) => Effect.Effect<boolean, KnowledgeError>;
  readonly search: (
    input: KnowledgeSearchInput,
  ) => Effect.Effect<ReadonlyArray<KnowledgeItem>, KnowledgeError>;
  /**
   * The compact index agents get in their prompt: the project's items and the global ones, without
   * archived items, within about `tokenBudget` tokens. Empty when there is nothing to list.
   */
  readonly buildPromptIndex: (input: {
    readonly projectId: ProjectId | null;
    readonly tokenBudget: number;
  }) => Effect.Effect<string, KnowledgeError>;
  /** The absolute path of one of an item's artifact files, or undefined when it lists none by that name. */
  readonly resolveArtifactPath: (
    knowledgeId: KnowledgeItemId,
    fileName: KnowledgeArtifactFileName,
  ) => Effect.Effect<string | undefined, KnowledgeError>;
}

export class KnowledgeStore extends Context.Service<KnowledgeStore, KnowledgeStoreShape>()(
  "t3/knowledge/KnowledgeStore",
) {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettingsService;
  const lock = yield* Semaphore.make(1);
  const ftsRows = yield* sql<{ readonly found: number }>`
    SELECT COUNT(*) AS found FROM sqlite_master WHERE name = 'knowledge_items_search'
  `.pipe(Effect.orDie);
  const hasFts = (ftsRows[0]?.found ?? 0) > 0;

  const toKnowledgeError =
    (message: string, knowledgeId?: KnowledgeItemId) =>
    (cause: unknown): KnowledgeError =>
      isKnowledgeError(cause)
        ? cause
        : new KnowledgeError({
            message,
            ...(knowledgeId === undefined ? {} : { knowledgeId }),
            cause,
          });
  const unknownItem = (knowledgeId: KnowledgeItemId) =>
    new KnowledgeError({ message: "Unknown knowledge item.", knowledgeId });

  const writeAtomically = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const rootDir = Effect.gen(function* () {
    const configured = (yield* settings.getSettings).knowledgeDirectory;
    if (configured === null || configured === undefined) return config.knowledgeDir;
    return path.resolve(expandHomePath(configured, yield* HostProcess.HomeDirectory));
  });

  const itemDir = (root: string, location: ItemLocation) =>
    location.scope === "global"
      ? path.join(root, "global", location.slug)
      : path.join(root, "project", location.projectKey ?? "default", location.slug);
  const artifactPath = (root: string, location: ItemLocation, fileName: string) =>
    path.join(itemDir(root, location), "artifacts", fileName);

  const readMetadata = Effect.fnUntraced(function* (root: string, location: ItemLocation) {
    const contents = yield* fs
      .readFileString(path.join(itemDir(root, location), "metadata.json"))
      .pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.undefined,
        ),
      );
    if (contents === undefined) return undefined;
    const raw = yield* decodeMetadataJson(contents).pipe(Effect.orElseSucceed(() => undefined));
    const input = itemInputFromMetadata(raw, location, DateTime.formatIso(yield* DateTime.now));
    if (input === undefined) return undefined;
    return yield* decodeItem(input).pipe(Effect.orElseSucceed(() => undefined));
  });

  const searchTextOf = Effect.fnUntraced(function* (
    root: string,
    location: ItemLocation,
    item: KnowledgeItem,
  ) {
    const parts = [item.title, item.summary];
    let length = item.title.length + item.summary.length;
    for (const file of item.artifactFiles) {
      if (length >= SEARCH_TEXT_MAX_LENGTH) break;
      const contents = yield* fs
        .readFileString(artifactPath(root, location, file.name))
        .pipe(Effect.orElseSucceed(() => ""));
      parts.push(contents.slice(0, SEARCH_TEXT_MAX_LENGTH - length));
      length += contents.length;
    }
    return parts.join("\n");
  });

  const indexItem = Effect.fnUntraced(function* (
    root: string,
    location: ItemLocation,
    item: KnowledgeItem,
  ) {
    const searchText = yield* searchTextOf(root, location, item);
    const row = yield* encodeRow(item);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO knowledge_items (
            id, slug, scope, project_id, title, summary, pinned, archived,
            source_thread_ids_json, artifact_files_json, search_text, created_at, updated_at
          ) VALUES (
            ${row.id}, ${row.slug}, ${row.scope}, ${row.projectId}, ${row.title},
            ${row.summary}, ${row.pinned ? 1 : 0}, ${row.archived ? 1 : 0},
            ${row.sourceThreadIds}, ${row.artifactFiles}, ${searchText},
            ${row.createdAt}, ${row.updatedAt}
          )
          ON CONFLICT (id) DO UPDATE SET
            slug = excluded.slug, scope = excluded.scope, project_id = excluded.project_id,
            title = excluded.title, summary = excluded.summary, pinned = excluded.pinned,
            archived = excluded.archived, source_thread_ids_json = excluded.source_thread_ids_json,
            artifact_files_json = excluded.artifact_files_json, search_text = excluded.search_text,
            created_at = excluded.created_at, updated_at = excluded.updated_at
        `;
        if (!hasFts) return;
        const rows = yield* sql<{ readonly rowid: number }>`
          SELECT rowid FROM knowledge_items WHERE id = ${row.id}
        `;
        const rowid = rows[0]?.rowid;
        if (rowid === undefined) return;
        yield* sql`DELETE FROM knowledge_items_search WHERE rowid = ${rowid}`;
        yield* sql`
          INSERT INTO knowledge_items_search (rowid, search_text) VALUES (${rowid}, ${searchText})
        `;
      }),
    );
  });

  const unindex = (ids: ReadonlyArray<string>) =>
    ids.length === 0
      ? Effect.void
      : sql.withTransaction(
          Effect.gen(function* () {
            if (hasFts) {
              yield* sql`
                DELETE FROM knowledge_items_search WHERE rowid IN (
                  SELECT rowid FROM knowledge_items WHERE ${sql.in("id", ids)}
                )
              `;
            }
            yield* sql`DELETE FROM knowledge_items WHERE ${sql.in("id", ids)}`;
          }),
        );

  const childDirectories = (dir: string) =>
    fs.readDirectoryEntries(dir).pipe(
      Effect.map((entries) =>
        entries.filter((entry) => entry.type === "Directory").map((entry) => entry.name),
      ),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed<ReadonlyArray<string>>([]),
      ),
    );

  /** Brings the index in line with the folders, rereading only items whose updatedAt changed. */
  const sync = Effect.fnUntraced(function* (root: string) {
    const locations: Array<ItemLocation> = [];
    for (const slug of yield* childDirectories(path.join(root, "global"))) {
      if (SAFE_SLUG.test(slug)) locations.push({ scope: "global", projectKey: null, slug });
    }
    for (const projectKey of yield* childDirectories(path.join(root, "project"))) {
      if (!SAFE_KEY.test(projectKey)) continue;
      for (const slug of yield* childDirectories(path.join(root, "project", projectKey))) {
        if (SAFE_SLUG.test(slug)) locations.push({ scope: "project", projectKey, slug });
      }
    }
    const indexed = new Map(
      (yield* sql<{ readonly id: string; readonly updatedAt: string }>`
        SELECT id, updated_at AS "updatedAt" FROM knowledge_items
      `).map((row) => [row.id, row.updatedAt]),
    );
    const seen = new Set<string>();
    for (const location of locations) {
      const item = yield* readMetadata(root, location);
      if (item === undefined) continue;
      seen.add(item.id);
      if (indexed.get(item.id) === item.updatedAt) continue;
      yield* indexItem(root, location, item);
    }
    yield* unindex([...indexed.keys()].filter((id) => !seen.has(id)));
  });

  const selectItems = Effect.fnUntraced(function* (
    conditions: ReadonlyArray<Statement.Fragment>,
    limit?: number,
  ) {
    const root = yield* rootDir;
    yield* sync(root);
    const rows = yield* sql<ItemRow>`
      SELECT id, slug, scope, project_id AS "projectId", title, summary, pinned, archived,
        source_thread_ids_json AS "sourceThreadIds", artifact_files_json AS "artifactFiles",
        created_at AS "createdAt", updated_at AS "updatedAt"
      FROM knowledge_items
      WHERE ${sql.and(conditions)}
      ORDER BY pinned DESC, updated_at DESC, slug ASC
      ${limit === undefined ? sql`` : sql`LIMIT ${limit}`}
    `;
    return yield* Effect.forEach(rows, (row) =>
      decodeRow({ ...row, pinned: row.pinned === 1, archived: row.archived === 1 }),
    );
  });

  const filters = (input: {
    readonly scope?: KnowledgeScope;
    readonly projectId?: ProjectId;
    readonly includeArchived?: boolean;
  }) => [
    ...(input.scope === undefined ? [] : [sql`scope = ${input.scope}`]),
    // A project sees its own items and the global ones.
    ...(input.projectId === undefined
      ? []
      : [sql`(scope = 'global' OR project_id = ${input.projectId})`]),
    ...(input.includeArchived === true ? [] : [sql`archived = 0`]),
  ];

  const list = Effect.fn("KnowledgeStore.list")(
    function* (input: KnowledgeListInput) {
      return yield* selectItems(filters(input));
    },
    (effect) =>
      effect.pipe(
        lock.withPermits(1),
        Effect.mapError(toKnowledgeError("Could not list knowledge items.")),
      ),
  );

  const search = Effect.fn("KnowledgeStore.search")(
    function* (input: KnowledgeSearchInput) {
      const { phrases, short } = searchTokens(input.query);
      const match = phrases.map((token) => `"${token.replaceAll('"', '""')}"`).join(" ");
      return yield* selectItems(
        [
          ...filters(input),
          ...(hasFts && phrases.length > 0
            ? [
                sql`rowid IN (SELECT rowid FROM knowledge_items_search WHERE knowledge_items_search MATCH ${match})`,
              ]
            : []),
          ...(hasFts ? short : [...phrases, ...short]).map(
            (token) => sql`lower(search_text) LIKE ${`%${escapeLike(token)}%`} ESCAPE '\\'`,
          ),
        ],
        input.limit ?? DEFAULT_SEARCH_LIMIT,
      );
    },
    (effect) =>
      effect.pipe(
        lock.withPermits(1),
        Effect.mapError(toKnowledgeError("Could not search knowledge items.")),
      ),
  );

  const requireItem = Effect.fnUntraced(function* (root: string, knowledgeId: KnowledgeItemId) {
    const location = parseKnowledgeId(knowledgeId);
    const item = location === undefined ? undefined : yield* readMetadata(root, location);
    if (location === undefined || item === undefined) return yield* unknownItem(knowledgeId);
    return { location, item };
  });

  const read = Effect.fn("KnowledgeStore.read")(
    function* (input: KnowledgeReadInput) {
      const root = yield* rootDir;
      const { location, item } = yield* requireItem(root, input.knowledgeId);
      const file = item.artifactFiles.find(
        (entry) => input.fileName === undefined || entry.name === input.fileName,
      );
      if (file === undefined) {
        return yield* new KnowledgeError({
          message: "The knowledge item has no such file.",
          knowledgeId: input.knowledgeId,
        });
      }
      const content = yield* fs.readFileString(artifactPath(root, location, file.name));
      return { item, fileName: file.name, content } satisfies KnowledgeReadResult;
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(toKnowledgeError("Could not read the knowledge item.", input.knowledgeId)),
      ),
  );

  const save = Effect.fnUntraced(function* (
    root: string,
    location: ItemLocation,
    item: KnowledgeItem,
  ) {
    yield* writeAtomically(
      path.join(itemDir(root, location), "metadata.json"),
      `${yield* encodeMetadataFile(metadataFile(item, location.projectKey))}\n`,
    );
    yield* indexItem(root, location, item);
    return item;
  });

  const write = Effect.fn("KnowledgeStore.write")(
    function* (input: KnowledgeWriteInput) {
      const location: ItemLocation = {
        scope: input.scope,
        projectKey:
          input.scope === "project" ? knowledgeProjectKey(input.projectId ?? "default") : null,
        slug: input.slug,
      };
      const root = yield* rootDir;
      const now = DateTime.formatIso(yield* DateTime.now);
      const existing = yield* readMetadata(root, location);
      const fileName = input.fileName ?? DEFAULT_KNOWLEDGE_FILE_NAME;
      yield* writeAtomically(artifactPath(root, location, fileName), input.content);
      const files = new Map((existing?.artifactFiles ?? []).map((file) => [file.name, file]));
      files.set(fileName, {
        name: fileName,
        relativePath: `artifacts/${fileName}`,
        updatedAt: now,
      });
      const sources = new Set(existing?.sourceThreadIds ?? []);
      if (input.sourceThreadId !== undefined) sources.add(input.sourceThreadId);
      const item = yield* decodeItem({
        id: knowledgeIdOf(location),
        slug: input.slug,
        scope: input.scope,
        projectId: input.scope === "project" ? (input.projectId ?? null) : null,
        title: input.title,
        summary: input.summary,
        pinned: input.pinned ?? existing?.pinned ?? false,
        archived: existing?.archived ?? false,
        sourceThreadIds: [...sources],
        artifactFiles: [...files.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      return yield* save(root, location, item);
    },
    (effect) =>
      effect.pipe(
        lock.withPermits(1),
        Effect.mapError(toKnowledgeError("Could not write the knowledge item.")),
      ),
  );

  const updateMeta = Effect.fn("KnowledgeStore.updateMeta")(
    function* (input: KnowledgeUpdateMetaInput) {
      const root = yield* rootDir;
      const { location, item } = yield* requireItem(root, input.knowledgeId);
      return yield* save(root, location, {
        ...item,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.summary === undefined ? {} : { summary: input.summary }),
        ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
        ...(input.archived === undefined ? {} : { archived: input.archived }),
        updatedAt: DateTime.formatIso(yield* DateTime.now),
      });
    },
    (effect, input) =>
      effect.pipe(
        lock.withPermits(1),
        Effect.mapError(
          toKnowledgeError("Could not update the knowledge item.", input.knowledgeId),
        ),
      ),
  );

  const remove = Effect.fn("KnowledgeStore.delete")(
    function* (knowledgeId: KnowledgeItemId) {
      const location = parseKnowledgeId(knowledgeId);
      if (location === undefined) return yield* unknownItem(knowledgeId);
      const dir = itemDir(yield* rootDir, location);
      const existed = yield* fs.exists(dir);
      if (existed) yield* fs.remove(dir, { recursive: true });
      yield* unindex([knowledgeId]);
      return existed;
    },
    (effect, knowledgeId) =>
      effect.pipe(
        lock.withPermits(1),
        Effect.mapError(toKnowledgeError("Could not delete the knowledge item.", knowledgeId)),
      ),
  );

  const resolveArtifactPath = Effect.fn("KnowledgeStore.resolveArtifactPath")(
    function* (knowledgeId: KnowledgeItemId, fileName: KnowledgeArtifactFileName) {
      const location = parseKnowledgeId(knowledgeId);
      if (location === undefined || !SAFE_FILE.test(fileName)) return undefined;
      const root = yield* rootDir;
      const item = yield* readMetadata(root, location);
      if (item === undefined || !item.artifactFiles.some((file) => file.name === fileName)) {
        return undefined;
      }
      return artifactPath(root, location, fileName);
    },
    (effect, knowledgeId) =>
      effect.pipe(
        Effect.mapError(toKnowledgeError("Could not resolve the knowledge file.", knowledgeId)),
      ),
  );

  const buildPromptIndex: KnowledgeStoreShape["buildPromptIndex"] = Effect.fn(
    "KnowledgeStore.buildPromptIndex",
  )(function* (input) {
    if (input.tokenBudget <= 0) return "";
    const items = yield* list(
      input.projectId === null ? { scope: "global" } : { projectId: input.projectId },
    );
    return formatKnowledgeIndex(items, input.tokenBudget);
  });

  return KnowledgeStore.of({
    list,
    read,
    write,
    updateMeta,
    delete: remove,
    search,
    buildPromptIndex,
    resolveArtifactPath,
  });
});

export const layer = Layer.effect(KnowledgeStore, make);
