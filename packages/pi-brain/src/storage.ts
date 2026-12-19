import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Standalone Pi package has zero Effect dependencies.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Standalone Pi package has zero Effect dependencies.
import * as NodePath from "node:path";

import {
  CHARS_PER_TOKEN_ESTIMATE,
  DEFAULT_KNOWLEDGE_FILE,
  DEFAULT_KNOWLEDGE_PROMPT_TOKEN_BUDGET,
  DEFAULT_KNOWLEDGE_SEARCH_LIMIT,
  MAX_KNOWLEDGE_SEARCH_LIMIT,
  MAX_T3_ARTIFACT_DETAILS_BYTES,
  PI_CODING_AGENT_DIR_ENV,
  T3_KNOWLEDGE_DIR_ENV,
  T3_KNOWLEDGE_PROJECT_KEY_ENV,
  T3_KNOWLEDGE_PROMPT_BUDGET_ENV,
  T3_PI_BRAIN_DIR_ENV,
  T3_PI_BRAIN_SESSION_ID_ENV,
  isArtifactKind,
  isKnowledgeScope,
  type ArtifactEditInput,
  type ArtifactKind,
  type ArtifactSidecarMetadata,
  type ArtifactWriteInput,
  type KnowledgeArtifactFileEntry,
  type KnowledgeItemMetadata,
  type KnowledgeReadInput,
  type KnowledgeScope,
  type KnowledgeSearchInput,
  type KnowledgeSearchScope,
  type KnowledgeWriteInput,
  type T3ArtifactDetails,
} from "./schema.ts";

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export interface BrainPathOptions {
  readonly env?: EnvRecord | undefined;
  readonly sessionId?: string | undefined;
  readonly cwd?: string | undefined;
}

export interface KnowledgePathOptions {
  readonly env?: EnvRecord | undefined;
  readonly cwd?: string | undefined;
  readonly knowledgeRoot?: string | undefined;
  readonly projectKey?: string | undefined;
}

export interface StoredArtifactRecord {
  readonly name: string;
  readonly hostPath: string;
  readonly sidecarPath: string;
  readonly metadata: ArtifactSidecarMetadata;
  readonly bytes: number;
}

export interface ReadArtifactResult {
  readonly name: string;
  readonly hostPath: string;
  readonly content: string;
  readonly metadata: ArtifactSidecarMetadata | undefined;
}

export interface CopySessionBrainResult {
  readonly copiedFiles: number;
  readonly targetDir: string;
}

export interface StoredKnowledgeItem {
  readonly metadata: KnowledgeItemMetadata;
  readonly itemDir: string;
}

export interface KnowledgeWriteResult {
  readonly metadata: KnowledgeItemMetadata;
  readonly itemDir: string;
  readonly file: string;
  readonly filePath: string;
}

export interface KnowledgeReadResult {
  readonly metadata: KnowledgeItemMetadata;
  readonly file: string;
  readonly filePath: string;
  readonly content: string;
  readonly availableFiles: readonly string[];
}

export interface KnowledgeSearchMatch {
  readonly metadata: KnowledgeItemMetadata;
  readonly score: number;
  readonly matchedFile?: string;
  readonly snippet?: string;
}

const WINDOWS_RESERVED_NAME_PATTERN = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const INVALID_SEGMENT_CHAR_PATTERN = /[<>:"|?*\\]/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const DRIVE_LETTER_PATTERN = /^[a-z]:/i;
const SAFE_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,95}$/;

let atomicWriteCounter = 0;

function readEnv(env: EnvRecord | undefined, key: string): string | undefined {
  const value = (env ?? process.env)[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function expandHomePrefix(rawPath: string): string {
  if (rawPath === "~") return NodeOS.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return NodePath.join(NodeOS.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function defaultNowIso(): string {
  // oxlint-disable-next-line effecttsgo/global-date -- Standalone Pi package has no Effect runtime.
  return new Date().toISOString();
}

export function sanitizePathToken(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^\.+/, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 120);
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  return WINDOWS_RESERVED_NAME_PATTERN.test(cleaned) ? `_${cleaned}` : cleaned;
}

export function resolvePiAgentDir(env?: EnvRecord): string {
  const configured = readEnv(env, PI_CODING_AGENT_DIR_ENV);
  if (configured !== undefined) {
    return NodePath.resolve(expandHomePrefix(configured));
  }
  return NodePath.join(NodeOS.homedir(), ".pi", "agent");
}

export function resolvePiBrainRoot(env?: EnvRecord): string {
  const configured = readEnv(env, T3_PI_BRAIN_DIR_ENV);
  if (configured !== undefined) {
    return NodePath.resolve(expandHomePrefix(configured));
  }
  return NodePath.join(resolvePiAgentDir(env), "brain");
}

export function resolveSessionKey(options: BrainPathOptions = {}): string {
  const fromEnv = readEnv(options.env, T3_PI_BRAIN_SESSION_ID_ENV);
  if (fromEnv !== undefined) {
    return sanitizePathToken(fromEnv, "session-default");
  }
  if (typeof options.sessionId === "string" && options.sessionId.trim().length > 0) {
    return sanitizePathToken(options.sessionId, "session-default");
  }
  const seed = (options.cwd ?? "default").replace(/\\/g, "/");
  const digest = NodeCrypto.createHash("sha256").update(seed).digest("hex").slice(0, 12);
  return `session-${digest}`;
}

export function resolveSessionBrainDir(options: BrainPathOptions = {}): string {
  return NodePath.join(resolvePiBrainRoot(options.env), resolveSessionKey(options));
}

export function resolveKnowledgeRoot(options: KnowledgePathOptions = {}): string {
  if (typeof options.knowledgeRoot === "string" && options.knowledgeRoot.trim().length > 0) {
    return NodePath.resolve(expandHomePrefix(options.knowledgeRoot.trim()));
  }
  const configured = readEnv(options.env, T3_KNOWLEDGE_DIR_ENV);
  if (configured !== undefined) {
    return NodePath.resolve(expandHomePrefix(configured));
  }
  return NodePath.join(resolvePiAgentDir(options.env), "knowledge");
}

export function resolveProjectKey(options: KnowledgePathOptions = {}): string {
  if (typeof options.projectKey === "string" && options.projectKey.trim().length > 0) {
    return sanitizePathToken(options.projectKey, "default");
  }
  const configured = readEnv(options.env, T3_KNOWLEDGE_PROJECT_KEY_ENV);
  if (configured !== undefined) {
    return sanitizePathToken(configured, "default");
  }
  const cwd = options.cwd?.trim();
  if (!cwd) return "default";
  const normalized = NodePath.resolve(cwd).replace(/\\/g, "/").replace(/\/+$/, "");
  const base = sanitizePathToken(
    NodePath.posix.basename(normalized).toLowerCase(),
    "project",
  ).slice(0, 40);
  const digest = NodeCrypto.createHash("sha256")
    .update(normalized.toLowerCase())
    .digest("hex")
    .slice(0, 8);
  return `${base}-${digest}`;
}

export function normalizeRelativePosixPath(raw: string, label: string): string {
  if (typeof raw !== "string") {
    throw new Error(`${label} must be a non-empty relative path.`);
  }
  const value = raw.trim();
  if (value.length === 0) {
    throw new Error(`${label} must be a non-empty relative path.`);
  }
  if (CONTROL_CHAR_PATTERN.test(value)) {
    throw new Error(`${label} contains control characters or null bytes.`);
  }
  if (value.includes("\\")) {
    throw new Error(`${label} must use forward slashes ('/') without backslashes.`);
  }
  if (value.startsWith("/") || value.startsWith("~") || DRIVE_LETTER_PATTERN.test(value)) {
    throw new Error(`${label} must be a relative path without leading '/' or drive letters.`);
  }
  if (value.endsWith("/")) {
    throw new Error(`${label} must name a file, not a directory.`);
  }

  const segments = value.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new Error(`${label} cannot contain '.', '..', or empty path segments.`);
    }
    if (INVALID_SEGMENT_CHAR_PATTERN.test(segment) || /[. ]$/.test(segment)) {
      throw new Error(`${label} contains an invalid path segment '${segment}'.`);
    }
    if (WINDOWS_RESERVED_NAME_PATTERN.test(segment)) {
      throw new Error(`${label} uses reserved file name '${segment}'.`);
    }
  }
  return segments.join("/");
}

export function normalizeArtifactName(raw: string): string {
  const normalized = normalizeRelativePosixPath(raw, "Artifact name");
  if (normalized.endsWith(".metadata.json")) {
    throw new Error("Artifact name cannot end with '.metadata.json' (reserved for sidecars).");
  }
  return normalized;
}

export function isScratchArtifact(normalizedName: string): boolean {
  return normalizedName.startsWith("scratch/");
}

export function normalizeKnowledgeSlug(raw: string): string {
  if (typeof raw !== "string") {
    throw new Error("Knowledge slug must be a non-empty string.");
  }
  const value = raw.trim().toLowerCase();
  if (
    value.length === 0 ||
    CONTROL_CHAR_PATTERN.test(value) ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("..") ||
    value.includes(":")
  ) {
    throw new Error(
      "Knowledge slug must be a single safe segment without path separators, '..', or drive letters.",
    );
  }
  if (!SAFE_SLUG_PATTERN.test(value) || WINDOWS_RESERVED_NAME_PATTERN.test(value)) {
    throw new Error(
      "Knowledge slug must start with an alphanumeric character and use only lowercase letters, digits, '-' or '_'.",
    );
  }
  return value;
}

export function normalizeKnowledgeFileName(raw?: string): string {
  const candidate = raw === undefined || raw.trim().length === 0 ? DEFAULT_KNOWLEDGE_FILE : raw;
  const normalized = normalizeRelativePosixPath(candidate, "Knowledge file");
  if (normalized === "metadata.json" || normalized.endsWith(".metadata.json")) {
    throw new Error("Knowledge file cannot overwrite metadata.json.");
  }
  return normalized;
}

function ensureInsideRoot(rootDir: string, targetPath: string): string {
  const resolvedRoot = NodePath.resolve(rootDir);
  const resolvedTarget = NodePath.resolve(targetPath);
  const rel = NodePath.relative(resolvedRoot, resolvedTarget);
  if (rel.length === 0 || rel.startsWith("..") || NodePath.isAbsolute(rel)) {
    throw new Error("Resolved path escapes its storage root.");
  }
  return resolvedTarget;
}

export function artifactSidecarPath(artifactHostPath: string): string {
  return `${artifactHostPath}.metadata.json`;
}

export async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const dir = NodePath.dirname(filePath);
  await NodeFSP.mkdir(dir, { recursive: true });
  atomicWriteCounter += 1;
  const suffix = `${process.pid}.${atomicWriteCounter}.${NodeCrypto.randomBytes(6).toString("hex")}`;
  const tempPath = `${filePath}.${suffix}.tmp`;
  try {
    await NodeFSP.writeFile(tempPath, content, "utf8");
    await NodeFSP.rename(tempPath, filePath);
  } catch (error) {
    await NodeFSP.unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

function inferTitleFromContent(content: string, artifactName: string): string {
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*#\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  const base = NodePath.posix.basename(artifactName).replace(/\.[^.]+$/, "");
  const words = base
    .split(/[-_]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1));
  return words.length > 0 ? words.join(" ") : artifactName;
}

function parseArtifactSidecar(
  raw: unknown,
  fallbackName: string,
): ArtifactSidecarMetadata | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const summary = typeof record.summary === "string" ? record.summary : "";
  const updatedAt = typeof record.updatedAt === "string" ? record.updatedAt : "";
  if (updatedAt.length === 0) return undefined;
  const createdAt =
    typeof record.createdAt === "string" && record.createdAt.length > 0
      ? record.createdAt
      : undefined;
  const kind: ArtifactKind = isArtifactKind(record.kind) ? record.kind : "note";
  const title =
    typeof record.title === "string" && record.title.trim().length > 0
      ? record.title.trim()
      : inferTitleFromContent("", fallbackName);
  const revision =
    typeof record.revision === "number" && Number.isInteger(record.revision) && record.revision >= 1
      ? record.revision
      : 1;
  const scratch = isScratchArtifact(fallbackName);
  const userFacing = scratch
    ? false
    : typeof record.userFacing === "boolean"
      ? record.userFacing
      : true;
  const requestFeedback = scratch
    ? false
    : typeof record.requestFeedback === "boolean"
      ? record.requestFeedback
      : false;
  return {
    summary,
    updatedAt,
    ...(createdAt !== undefined ? { createdAt } : {}),
    requestFeedback,
    userFacing,
    kind,
    title,
    revision,
  };
}

async function readArtifactSidecar(
  sidecarPath: string,
  fallbackName: string,
): Promise<ArtifactSidecarMetadata | undefined> {
  try {
    const text = await NodeFSP.readFile(sidecarPath, "utf8");
    return parseArtifactSidecar(JSON.parse(text), fallbackName);
  } catch {
    return undefined;
  }
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const ellipsis = "...";
  const targetBytes = Math.max(0, maxBytes - Buffer.byteLength(ellipsis, "utf8"));
  let end = Math.min(text.length, targetBytes);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), "utf8") > targetBytes) {
    end -= 1;
  }
  return end > 0 ? `${text.slice(0, end).trimEnd()}${ellipsis}` : "";
}

export function buildT3ArtifactDetails(record: StoredArtifactRecord): T3ArtifactDetails {
  const base: T3ArtifactDetails = {
    name: record.name,
    kind: record.metadata.kind,
    title: record.metadata.title,
    summary: record.metadata.summary,
    hostPath: record.hostPath,
    userFacing: record.metadata.userFacing,
    requestFeedback: record.metadata.requestFeedback,
    revision: record.metadata.revision,
    updatedAt: record.metadata.updatedAt,
  };
  const serializedSize = (details: T3ArtifactDetails) =>
    Buffer.byteLength(JSON.stringify({ t3Artifact: details }), "utf8");
  if (serializedSize(base) < MAX_T3_ARTIFACT_DETAILS_BYTES) {
    return base;
  }
  // Cap summary first so tool details always remain strictly below the 4 KiB budget.
  const withoutSummary = serializedSize({ ...base, summary: "" });
  const summaryBudget = Math.max(0, MAX_T3_ARTIFACT_DETAILS_BYTES - withoutSummary - 32);
  let next: T3ArtifactDetails = {
    ...base,
    summary: truncateUtf8(base.summary, summaryBudget),
  };
  if (serializedSize(next) < MAX_T3_ARTIFACT_DETAILS_BYTES) {
    return next;
  }
  const withoutTitle = serializedSize({ ...next, title: "" });
  const titleBudget = Math.max(0, MAX_T3_ARTIFACT_DETAILS_BYTES - withoutTitle - 32);
  next = {
    ...next,
    title: truncateUtf8(next.title, titleBudget),
  };
  return next;
}

export async function writeArtifact(
  sessionDir: string,
  input: ArtifactWriteInput,
  nowIso: string = defaultNowIso(),
): Promise<StoredArtifactRecord> {
  const name = normalizeArtifactName(input.name);
  if (!isArtifactKind(input.kind)) {
    throw new Error(`Invalid artifact kind '${String(input.kind)}'.`);
  }
  const summary = input.summary.trim();
  if (summary.length === 0) {
    throw new Error("Artifact summary must be non-empty.");
  }

  const hostPath = ensureInsideRoot(sessionDir, NodePath.join(sessionDir, ...name.split("/")));
  const sidecarPath = artifactSidecarPath(hostPath);

  const exists = await NodeFSP.stat(hostPath).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  if (exists && input.overwrite === false) {
    throw new Error(
      `Artifact '${name}' already exists. Pass overwrite: true or use artifact_edit to update it.`,
    );
  }

  const existing = await readArtifactSidecar(sidecarPath, name);
  const scratch = isScratchArtifact(name);
  const title =
    typeof input.title === "string" && input.title.trim().length > 0
      ? input.title.trim()
      : inferTitleFromContent(input.content, name);
  const metadata: ArtifactSidecarMetadata = {
    summary,
    updatedAt: nowIso,
    createdAt: existing?.createdAt ?? existing?.updatedAt ?? nowIso,
    requestFeedback: scratch ? false : (input.requestFeedback ?? false),
    userFacing: scratch ? false : (input.userFacing ?? true),
    kind: input.kind,
    title,
    revision: existing !== undefined ? existing.revision + 1 : exists ? 2 : 1,
  };

  await atomicWriteFile(hostPath, input.content);
  await atomicWriteFile(sidecarPath, `${JSON.stringify(metadata, null, 2)}\n`);

  return {
    name,
    hostPath,
    sidecarPath,
    metadata,
    bytes: Buffer.byteLength(input.content, "utf8"),
  };
}

export async function editArtifact(
  sessionDir: string,
  input: ArtifactEditInput,
  nowIso: string = defaultNowIso(),
): Promise<StoredArtifactRecord> {
  const name = normalizeArtifactName(input.name);
  if (typeof input.target !== "string" || input.target.length === 0) {
    throw new Error("Edit target must be a non-empty string.");
  }
  const hostPath = ensureInsideRoot(sessionDir, NodePath.join(sessionDir, ...name.split("/")));
  const sidecarPath = artifactSidecarPath(hostPath);

  let currentContent: string;
  try {
    currentContent = await NodeFSP.readFile(hostPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Artifact '${name}' does not exist.`, { cause: error });
    }
    throw error;
  }

  const firstIndex = currentContent.indexOf(input.target);
  if (firstIndex === -1) {
    throw new Error(`Target text was not found in artifact '${name}'.`);
  }
  const secondIndex = currentContent.indexOf(input.target, firstIndex + input.target.length);
  if (secondIndex !== -1) {
    throw new Error(
      `Target text matched multiple locations in artifact '${name}'. Include more surrounding context.`,
    );
  }

  const updatedContent =
    currentContent.slice(0, firstIndex) +
    input.replacement +
    currentContent.slice(firstIndex + input.target.length);

  const existing = await readArtifactSidecar(sidecarPath, name);
  const scratch = isScratchArtifact(name);
  const summary =
    typeof input.summary === "string" && input.summary.trim().length > 0
      ? input.summary.trim()
      : (existing?.summary ?? inferTitleFromContent(updatedContent, name));
  const metadata: ArtifactSidecarMetadata = {
    summary,
    updatedAt: nowIso,
    createdAt: existing?.createdAt ?? existing?.updatedAt ?? nowIso,
    requestFeedback: scratch
      ? false
      : (input.requestFeedback ?? existing?.requestFeedback ?? false),
    userFacing: scratch ? false : (input.userFacing ?? existing?.userFacing ?? true),
    kind: existing?.kind ?? "note",
    title: existing?.title ?? inferTitleFromContent(updatedContent, name),
    revision: (existing?.revision ?? 1) + 1,
  };

  await atomicWriteFile(hostPath, updatedContent);
  await atomicWriteFile(sidecarPath, `${JSON.stringify(metadata, null, 2)}\n`);

  return {
    name,
    hostPath,
    sidecarPath,
    metadata,
    bytes: Buffer.byteLength(updatedContent, "utf8"),
  };
}

export async function readArtifact(
  sessionDir: string,
  rawName: string,
): Promise<ReadArtifactResult> {
  const name = normalizeArtifactName(rawName);
  const hostPath = ensureInsideRoot(sessionDir, NodePath.join(sessionDir, ...name.split("/")));
  const sidecarPath = artifactSidecarPath(hostPath);
  let content: string;
  try {
    content = await NodeFSP.readFile(hostPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Artifact '${name}' does not exist.`, { cause: error });
    }
    throw error;
  }
  const metadata = await readArtifactSidecar(sidecarPath, name);
  return { name, hostPath, content, metadata };
}

export async function listArtifacts(
  sessionDir: string,
  options: { readonly includeScratch?: boolean } = {},
): Promise<readonly StoredArtifactRecord[]> {
  const includeScratch = options.includeScratch === true;
  const results: StoredArtifactRecord[] = [];

  const walk = async (currentDir: string, prefix: string): Promise<void> => {
    let entries;
    try {
      entries = await NodeFSP.readdir(currentDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relPosix = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = NodePath.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (!includeScratch && relPosix === "scratch") continue;
        await walk(fullPath, relPosix);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith(".metadata.json") || entry.name.endsWith(".tmp")) continue;
      if (!includeScratch && isScratchArtifact(relPosix)) continue;

      const stat = await NodeFSP.stat(fullPath).catch(() => undefined);
      if (!stat?.isFile()) continue;
      const sidecarPath = artifactSidecarPath(fullPath);
      const parsedSidecar = await readArtifactSidecar(sidecarPath, relPosix);
      const scratch = isScratchArtifact(relPosix);
      const fallbackUpdatedAt = stat.mtime.toISOString();
      const metadata: ArtifactSidecarMetadata = parsedSidecar ?? {
        summary: "",
        updatedAt: fallbackUpdatedAt,
        createdAt: fallbackUpdatedAt,
        requestFeedback: false,
        userFacing: !scratch,
        kind: "note",
        title: inferTitleFromContent("", relPosix),
        revision: 1,
      };
      results.push({
        name: relPosix,
        hostPath: fullPath,
        sidecarPath,
        metadata,
        bytes: stat.size,
      });
    }
  };

  await walk(NodePath.resolve(sessionDir), "");
  results.sort((a, b) => {
    const timeCmp = b.metadata.updatedAt.localeCompare(a.metadata.updatedAt);
    return timeCmp !== 0 ? timeCmp : a.name.localeCompare(b.name);
  });
  return results;
}

export async function copySessionBrain(
  sourceSessionDir: string,
  targetSessionDir: string,
): Promise<CopySessionBrainResult> {
  const sourceRoot = NodePath.resolve(sourceSessionDir);
  const targetRoot = NodePath.resolve(targetSessionDir);
  if (sourceRoot === targetRoot) {
    return { copiedFiles: 0, targetDir: targetRoot };
  }

  let copiedFiles = 0;

  const copyDir = async (currentSource: string, currentTarget: string): Promise<void> => {
    let entries;
    try {
      entries = await NodeFSP.readdir(currentSource, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    await NodeFSP.mkdir(currentTarget, { recursive: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.endsWith(".tmp")) continue;
      const srcPath = NodePath.join(currentSource, entry.name);
      const dstPath = NodePath.join(currentTarget, entry.name);
      if (entry.isDirectory()) {
        await copyDir(srcPath, dstPath);
      } else if (entry.isFile()) {
        await NodeFSP.copyFile(srcPath, dstPath);
        copiedFiles += 1;
      }
    }
  };

  await copyDir(sourceRoot, targetRoot);
  return { copiedFiles, targetDir: targetRoot };
}

function resolveKnowledgeScopeDir(options: KnowledgePathOptions, scope: KnowledgeScope): string {
  const root = resolveKnowledgeRoot(options);
  if (scope === "project") {
    return NodePath.join(root, "project", resolveProjectKey(options));
  }
  return NodePath.join(root, "global");
}

function resolveKnowledgeItemDir(
  options: KnowledgePathOptions,
  scope: KnowledgeScope,
  slug: string,
): string {
  const scopeDir = resolveKnowledgeScopeDir(options, scope);
  return ensureInsideRoot(scopeDir, NodePath.join(scopeDir, slug));
}

function parseKnowledgeArtifactFiles(raw: unknown): readonly KnowledgeArtifactFileEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: KnowledgeArtifactFileEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record.name !== "string" ||
      typeof record.relativePath !== "string" ||
      typeof record.updatedAt !== "string"
    ) {
      continue;
    }
    entries.push({
      name: record.name,
      relativePath: record.relativePath,
      ...(typeof record.summary === "string" ? { summary: record.summary } : {}),
      updatedAt: record.updatedAt,
    });
  }
  return entries;
}

function parseKnowledgeMetadata(
  raw: unknown,
  expectedScope: KnowledgeScope,
  expectedSlug: string,
  expectedProjectKey: string | undefined,
): KnowledgeItemMetadata | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const summary = typeof record.summary === "string" ? record.summary.trim() : "";
  if (title.length === 0) return undefined;
  const scope = isKnowledgeScope(record.scope) ? record.scope : expectedScope;
  const slug =
    typeof record.slug === "string" && SAFE_SLUG_PATTERN.test(record.slug)
      ? record.slug
      : expectedSlug;
  const projectKey =
    scope === "project"
      ? typeof record.projectKey === "string" && record.projectKey.trim().length > 0
        ? record.projectKey.trim()
        : expectedProjectKey
      : undefined;
  const id =
    typeof record.id === "string" && record.id.trim().length > 0
      ? record.id.trim()
      : scope === "project"
        ? `project:${projectKey ?? "default"}:${slug}`
        : `global:${slug}`;
  const sourceThreadIds = Array.isArray(record.sourceThreadIds)
    ? record.sourceThreadIds.filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      )
    : [];
  const updatedAt =
    typeof record.updatedAt === "string" && record.updatedAt.length > 0
      ? record.updatedAt
      : defaultNowIso();
  const createdAt =
    typeof record.createdAt === "string" && record.createdAt.length > 0
      ? record.createdAt
      : updatedAt;

  return {
    id,
    slug,
    scope,
    ...(projectKey !== undefined ? { projectKey } : {}),
    title,
    summary,
    pinned: record.pinned === true,
    archived: record.archived === true,
    sourceThreadIds,
    artifactFiles: parseKnowledgeArtifactFiles(record.artifactFiles),
    createdAt,
    updatedAt,
  };
}

async function readKnowledgeMetadataFile(
  itemDir: string,
  scope: KnowledgeScope,
  slug: string,
  projectKey: string | undefined,
): Promise<KnowledgeItemMetadata | undefined> {
  try {
    const raw = await NodeFSP.readFile(NodePath.join(itemDir, "metadata.json"), "utf8");
    return parseKnowledgeMetadata(JSON.parse(raw), scope, slug, projectKey);
  } catch {
    return undefined;
  }
}

export async function writeKnowledgeItem(
  options: KnowledgePathOptions,
  input: KnowledgeWriteInput,
  nowIso: string = defaultNowIso(),
): Promise<KnowledgeWriteResult> {
  const scope: KnowledgeScope = input.scope ?? "project";
  if (!isKnowledgeScope(scope)) {
    throw new Error(`Invalid knowledge scope '${String(scope)}'.`);
  }
  const slug = normalizeKnowledgeSlug(input.slug);
  const title = input.title.trim();
  const summary = input.summary.trim();
  if (title.length === 0) throw new Error("Knowledge title must be non-empty.");
  if (summary.length === 0) throw new Error("Knowledge summary must be non-empty.");

  const file = normalizeKnowledgeFileName(input.file);
  const projectKey = scope === "project" ? resolveProjectKey(options) : undefined;
  const itemDir = resolveKnowledgeItemDir(options, scope, slug);
  const artifactsDir = NodePath.join(itemDir, "artifacts");
  const filePath = ensureInsideRoot(artifactsDir, NodePath.join(artifactsDir, ...file.split("/")));

  const existing = await readKnowledgeMetadataFile(itemDir, scope, slug, projectKey);
  const relativePath = `artifacts/${file}`;
  const fileMap = new Map<string, KnowledgeArtifactFileEntry>();
  for (const entry of existing?.artifactFiles ?? []) {
    fileMap.set(entry.name, entry);
  }
  fileMap.set(file, {
    name: file,
    relativePath,
    updatedAt: nowIso,
  });
  const artifactFiles = [...fileMap.values()].sort((a, b) => a.name.localeCompare(b.name));

  const threadIdSet = new Set<string>(existing?.sourceThreadIds ?? []);
  if (typeof input.sourceThreadId === "string" && input.sourceThreadId.trim().length > 0) {
    threadIdSet.add(input.sourceThreadId.trim());
  }

  const metadata: KnowledgeItemMetadata = {
    id:
      existing?.id ??
      (scope === "project" ? `project:${projectKey ?? "default"}:${slug}` : `global:${slug}`),
    slug,
    scope,
    ...(projectKey !== undefined ? { projectKey } : {}),
    title,
    summary,
    pinned: input.pinned ?? existing?.pinned ?? false,
    archived: existing?.archived ?? false,
    sourceThreadIds: [...threadIdSet],
    artifactFiles,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };

  await atomicWriteFile(filePath, input.content);
  await atomicWriteFile(
    NodePath.join(itemDir, "metadata.json"),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );

  return { metadata, itemDir, file, filePath };
}

function compareKnowledgeItems(a: KnowledgeItemMetadata, b: KnowledgeItemMetadata): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.scope !== b.scope) return a.scope === "project" ? -1 : 1;
  const timeCmp = b.updatedAt.localeCompare(a.updatedAt);
  if (timeCmp !== 0) return timeCmp;
  return a.slug.localeCompare(b.slug);
}

export async function listKnowledgeItems(
  options: KnowledgePathOptions,
  filter: {
    readonly scope?: KnowledgeSearchScope;
    readonly includeArchived?: boolean;
  } = {},
): Promise<readonly StoredKnowledgeItem[]> {
  const scopeFilter = filter.scope ?? "all";
  const includeArchived = filter.includeArchived === true;
  const scopesToScan: readonly KnowledgeScope[] =
    scopeFilter === "all" ? ["project", "global"] : [scopeFilter];
  const projectKey = resolveProjectKey(options);
  const items: StoredKnowledgeItem[] = [];

  for (const scope of scopesToScan) {
    const scopeDir = resolveKnowledgeScopeDir(options, scope);
    let entries;
    try {
      entries = await NodeFSP.readdir(scopeDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (!SAFE_SLUG_PATTERN.test(entry.name)) continue;
      const itemDir = NodePath.join(scopeDir, entry.name);
      const metadata = await readKnowledgeMetadataFile(
        itemDir,
        scope,
        entry.name,
        scope === "project" ? projectKey : undefined,
      );
      if (metadata === undefined) continue;
      if (!includeArchived && metadata.archived) continue;
      items.push({ metadata, itemDir });
    }
  }

  items.sort((a, b) => compareKnowledgeItems(a.metadata, b.metadata));
  return items;
}

async function listItemArtifactFilesOnDisk(itemDir: string): Promise<readonly string[]> {
  const artifactsDir = NodePath.join(itemDir, "artifacts");
  const files: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let entries;
    try {
      entries = await NodeFSP.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.endsWith(".tmp")) continue;
      const rel = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, rel);
      } else if (entry.isFile()) {
        files.push(rel);
      }
    }
  };
  await walk(artifactsDir, "");
  files.sort((a, b) => a.localeCompare(b));
  return files;
}

export async function readKnowledgeItem(
  options: KnowledgePathOptions,
  input: KnowledgeReadInput,
): Promise<KnowledgeReadResult> {
  const slug = normalizeKnowledgeSlug(input.slug);
  const scopes: readonly KnowledgeScope[] =
    input.scope !== undefined ? [input.scope] : ["project", "global"];
  const projectKey = resolveProjectKey(options);

  let found: StoredKnowledgeItem | undefined;
  for (const scope of scopes) {
    const itemDir = resolveKnowledgeItemDir(options, scope, slug);
    const metadata = await readKnowledgeMetadataFile(
      itemDir,
      scope,
      slug,
      scope === "project" ? projectKey : undefined,
    );
    if (metadata !== undefined) {
      found = { metadata, itemDir };
      break;
    }
  }

  if (found === undefined) {
    const scopeHint = input.scope !== undefined ? ` in scope '${input.scope}'` : "";
    throw new Error(`Knowledge item '${slug}' was not found${scopeHint}.`);
  }

  const availableFiles = await listItemArtifactFilesOnDisk(found.itemDir);
  const requestedFile =
    input.file !== undefined && input.file.trim().length > 0
      ? normalizeKnowledgeFileName(input.file)
      : availableFiles.includes(DEFAULT_KNOWLEDGE_FILE)
        ? DEFAULT_KNOWLEDGE_FILE
        : (availableFiles[0] ?? DEFAULT_KNOWLEDGE_FILE);

  const artifactsDir = NodePath.join(found.itemDir, "artifacts");
  const filePath = ensureInsideRoot(
    artifactsDir,
    NodePath.join(artifactsDir, ...requestedFile.split("/")),
  );

  let content: string;
  try {
    content = await NodeFSP.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        `Knowledge file '${requestedFile}' was not found in '${slug}'. Available files: ${availableFiles.join(", ") || "(none)"}.`,
        { cause: error },
      );
    }
    throw error;
  }

  return {
    metadata: found.metadata,
    file: requestedFile,
    filePath,
    content,
    availableFiles,
  };
}

function tokenizeQuery(query: string): readonly string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const match of query.toLowerCase().matchAll(/[a-z0-9_-]+/g)) {
    const token = match[0];
    if (token.length > 0 && !seen.has(token)) {
      seen.add(token);
      tokens.push(token);
    }
  }
  return tokens;
}

function extractSnippet(text: string, terms: readonly string[]): string | undefined {
  const lower = text.toLowerCase();
  let matchIndex = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (matchIndex === -1 || idx < matchIndex)) {
      matchIndex = idx;
    }
  }
  if (matchIndex === -1) return undefined;
  const start = Math.max(0, matchIndex - 60);
  const end = Math.min(text.length, matchIndex + 160);
  const raw = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "..." : ""}${raw}${end < text.length ? "..." : ""}`;
}

export async function searchKnowledge(
  options: KnowledgePathOptions,
  input: KnowledgeSearchInput,
): Promise<readonly KnowledgeSearchMatch[]> {
  const limit = Math.min(
    MAX_KNOWLEDGE_SEARCH_LIMIT,
    Math.max(1, Math.trunc(input.limit ?? DEFAULT_KNOWLEDGE_SEARCH_LIMIT)),
  );
  const items = await listKnowledgeItems(options, {
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
    ...(input.includeArchived !== undefined ? { includeArchived: input.includeArchived } : {}),
  });

  const normalizedQuery = input.query.trim().toLowerCase();
  const tokens = tokenizeQuery(normalizedQuery);

  if (normalizedQuery.length === 0) {
    return items.slice(0, limit).map((item) => ({
      metadata: item.metadata,
      score: item.metadata.pinned ? 2 : 1,
    }));
  }

  const matches: KnowledgeSearchMatch[] = [];

  for (const item of items) {
    const { metadata, itemDir } = item;
    const slugLower = metadata.slug.toLowerCase();
    const titleLower = metadata.title.toLowerCase();
    const summaryLower = metadata.summary.toLowerCase();

    let score = 0;
    if (slugLower === normalizedQuery) score += 80;
    else if (slugLower.includes(normalizedQuery)) score += 45;
    if (titleLower.includes(normalizedQuery)) score += 50;
    if (summaryLower.includes(normalizedQuery)) score += 30;

    for (const token of tokens) {
      if (slugLower.includes(token)) score += 16;
      if (titleLower.includes(token)) score += 14;
      if (summaryLower.includes(token)) score += 8;
    }

    let matchedFile: string | undefined;
    let snippet: string | undefined;

    const files = await listItemArtifactFilesOnDisk(itemDir);
    for (const file of files) {
      const fileLower = file.toLowerCase();
      if (fileLower.includes(normalizedQuery)) score += 12;
      for (const token of tokens) {
        if (fileLower.includes(token)) score += 5;
      }

      const filePath = NodePath.join(itemDir, "artifacts", ...file.split("/"));
      const body = await NodeFSP.readFile(filePath, "utf8").catch(() => "");
      if (body.length === 0) continue;
      const bodyLower = body.toLowerCase();
      let bodyScore = 0;
      if (bodyLower.includes(normalizedQuery)) bodyScore += 20;
      for (const token of tokens) {
        if (bodyLower.includes(token)) bodyScore += 4;
      }
      if (bodyScore > 0) {
        score += bodyScore;
        if (matchedFile === undefined) {
          matchedFile = file;
          snippet = extractSnippet(body, [normalizedQuery, ...tokens]);
        }
      }
    }

    if (score === 0) continue;
    if (metadata.scope === "project") score += 5;

    matches.push({
      metadata,
      score,
      ...(matchedFile !== undefined ? { matchedFile } : {}),
      ...(snippet !== undefined ? { snippet } : {}),
    });
  }

  matches.sort((a, b) => {
    if (a.metadata.pinned !== b.metadata.pinned) return a.metadata.pinned ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    if (a.metadata.scope !== b.metadata.scope) return a.metadata.scope === "project" ? -1 : 1;
    const timeCmp = b.metadata.updatedAt.localeCompare(a.metadata.updatedAt);
    return timeCmp !== 0 ? timeCmp : a.metadata.slug.localeCompare(b.metadata.slug);
  });

  return matches.slice(0, limit);
}

export function resolveKnowledgePromptTokenBudget(
  env?: EnvRecord,
  overrideBudget?: number,
): number {
  if (typeof overrideBudget === "number" && Number.isFinite(overrideBudget)) {
    return Math.max(0, Math.trunc(overrideBudget));
  }
  const raw = readEnv(env, T3_KNOWLEDGE_PROMPT_BUDGET_ENV);
  if (raw === undefined) return DEFAULT_KNOWLEDGE_PROMPT_TOKEN_BUDGET;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_KNOWLEDGE_PROMPT_TOKEN_BUDGET;
  return Math.max(0, parsed);
}

function comparePromptIndexPriority(a: KnowledgeItemMetadata, b: KnowledgeItemMetadata): number {
  const rank = (item: KnowledgeItemMetadata): number => {
    if (item.scope === "project" && item.pinned) return 0;
    if (item.scope === "project") return 1;
    if (item.pinned) return 2;
    return 3;
  };
  const rankCmp = rank(a) - rank(b);
  if (rankCmp !== 0) return rankCmp;
  const timeCmp = b.updatedAt.localeCompare(a.updatedAt);
  return timeCmp !== 0 ? timeCmp : a.slug.localeCompare(b.slug);
}

function formatKnowledgeIndexLine(item: KnowledgeItemMetadata): string {
  const tags = `[${item.scope}${item.pinned ? ", pinned" : ""}]`;
  const compactSummary = item.summary.replace(/\s+/g, " ").trim();
  const clippedSummary =
    compactSummary.length > 180 ? `${compactSummary.slice(0, 177).trimEnd()}...` : compactSummary;
  const files =
    item.artifactFiles.length > 1
      ? ` (files: ${item.artifactFiles.map((file) => file.name).join(", ")})`
      : "";
  return `- ${tags} \`${item.slug}\`: ${item.title}${clippedSummary.length > 0 ? `: ${clippedSummary}` : ""}${files}`;
}

export async function buildKnowledgePromptIndex(
  options: KnowledgePathOptions,
  config: { readonly tokenBudget?: number } = {},
): Promise<string> {
  const tokenBudget = resolveKnowledgePromptTokenBudget(options.env, config.tokenBudget);
  const charBudget = tokenBudget * CHARS_PER_TOKEN_ESTIMATE;
  if (charBudget <= 0) return "";

  const storedItems = await listKnowledgeItems(options, {
    scope: "all",
    includeArchived: false,
  });
  if (storedItems.length === 0) return "";

  const prioritized = storedItems.map((entry) => entry.metadata).sort(comparePromptIndexPriority);

  const lines: string[] = [];
  let usedChars = 0;
  let includedCount = 0;

  for (let index = 0; index < prioritized.length; index += 1) {
    const item = prioritized[index];
    if (item === undefined) continue;
    const line = formatKnowledgeIndexLine(item);
    const remainingAfter = prioritized.length - (index + 1);
    const footerReserve =
      remainingAfter > 0
        ? `\n- (+${remainingAfter} more knowledge items; use knowledge_search to query all)`.length
        : 0;
    const separator = lines.length > 0 ? 1 : 0;

    if (usedChars + separator + line.length + footerReserve <= charBudget) {
      lines.push(line);
      usedChars += separator + line.length;
      includedCount += 1;
      continue;
    }

    if (includedCount === 0 && charBudget > 24) {
      const available = Math.max(0, charBudget - footerReserve);
      const clipped =
        line.length > available ? `${line.slice(0, Math.max(0, available - 3))}...` : line;
      if (clipped.length > 0 && clipped.length + footerReserve <= charBudget) {
        lines.push(clipped);
        usedChars = clipped.length;
        includedCount += 1;
      }
    }
    break;
  }

  const omitted = prioritized.length - includedCount;
  if (omitted > 0) {
    const footer = `- (+${omitted} more knowledge items; use knowledge_search to query all)`;
    const separator = lines.length > 0 ? 1 : 0;
    if (usedChars + separator + footer.length <= charBudget) {
      lines.push(footer);
    }
  }

  return lines.join("\n").slice(0, charBudget);
}
