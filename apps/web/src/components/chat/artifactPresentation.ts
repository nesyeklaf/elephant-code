import type { ThreadArtifactKind, ThreadArtifactStatus } from "@t3tools/contracts";
import { mSource, msg, type Msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

const KIND_LABELS: Readonly<Record<ThreadArtifactKind, string | Msg>> = {
  plan: msg({ context: "artifact kind badge" })`Plan`,
  walkthrough: msg({ context: "artifact kind badge" })`Walkthrough`,
  report: msg({ context: "artifact kind badge" })`Report`,
  note: msg({ context: "artifact kind badge" })`Note`,
};

export function artifactKindLabel(
  kind: ThreadArtifactKind,
  resolve: MessageResolver = mSource,
): string {
  return resolve(KIND_LABELS[kind]);
}

export function artifactStatusBadge(
  input: { readonly status: ThreadArtifactStatus; readonly requestFeedback: boolean },
  resolve: MessageResolver = mSource,
): { readonly label: string; readonly variant: "warning" | "success" | "secondary" } | null {
  if (input.status === "approved") {
    return {
      label: resolve(msg({ context: "artifact status badge" })`Approved`),
      variant: "success",
    };
  }
  if (input.status === "superseded") {
    return {
      label: resolve(msg({ context: "artifact status badge" })`Superseded`),
      variant: "secondary",
    };
  }
  if (input.requestFeedback) {
    return {
      label: resolve(msg({ context: "artifact status badge" })`Review requested`),
      variant: "warning",
    };
  }
  return null;
}

export function artifactDownloadFilename(name: string): string {
  const cleaned = name
    .trim()
    .replaceAll("\\", "/")
    .split("/")
    .at(-1)
    ?.replace(/[^\w.-]+/g, "-");
  if (!cleaned) return "artifact.md";
  return cleaned.includes(".") ? cleaned : `${cleaned}.md`;
}
