// oxlint-disable-next-line effecttsgo/node-builtin-import -- Standalone Pi package has zero Effect dependencies.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { PREBUILT_PI_BRAIN_BUNDLE } from "./bundledSource.ts";

function stripLocalImportsAndExports(source: string): {
  readonly nodeImports: readonly string[];
  readonly body: string;
} {
  const nodeImports: string[] = [];
  const lines = source.split(/\r?\n/);
  const kept: string[] = [];

  let skippingStatement = false;
  for (const line of lines) {
    if (skippingStatement) {
      if (line.includes(";")) {
        skippingStatement = false;
      }
      continue;
    }

    if (/^\s*import\s+\*\s+as\s+Node[A-Za-z0-9_]+\s+from\s+"node:[^"]+";\s*$/.test(line)) {
      if (kept.at(-1)?.trim().startsWith("// oxlint-disable-next-line")) {
        kept.pop();
      }
      nodeImports.push(line.trim());
      continue;
    }

    if (
      /^\s*(?:import|export)\b/.test(line) &&
      !/^\s*export\s+(?:default|const|let|var|function|async|interface|type|class)\b/.test(line)
    ) {
      if (line.includes(";")) {
        if (/from\s+["']\.\/[^"']+["']/.test(line)) {
          continue;
        }
      } else {
        skippingStatement = true;
        continue;
      }
    }

    kept.push(line);
  }

  return { nodeImports, body: kept.join("\n").trim() };
}

export function buildStandalonePiBrainBundle(): string {
  if (PREBUILT_PI_BRAIN_BUNDLE !== undefined) {
    return PREBUILT_PI_BRAIN_BUNDLE;
  }

  const moduleFiles = ["./schema.ts", "./storage.ts", "./instructions.ts", "./index.ts"] as const;
  const uniqueNodeImports = new Set<string>();
  const bodies: string[] = [];

  for (const relativeFile of moduleFiles) {
    const filePath = NodeURL.fileURLToPath(new URL(relativeFile, import.meta.url));
    const raw = NodeFS.readFileSync(filePath, "utf8");
    const parsed = stripLocalImportsAndExports(raw);
    for (const imp of parsed.nodeImports) {
      uniqueNodeImports.add(imp);
    }
    bodies.push(parsed.body);
  }

  return `${[...uniqueNodeImports].sort().join("\n")}\n\n${bodies.join("\n\n")}\n`;
}
