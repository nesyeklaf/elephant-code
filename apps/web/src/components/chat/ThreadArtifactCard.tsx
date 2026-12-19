import type { ThreadFeedArtifact } from "@t3tools/client-runtime/work-log/thread-feed";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { ArrowUpRightIcon, FileTextIcon } from "lucide-react";
import { memo } from "react";

import { useRightPanelStore } from "~/rightPanelStore";
import { useThreadArtifacts } from "~/state/brainArtifacts";
import { textDirection } from "~/textDirection";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { artifactKindLabel, artifactStatusBadge } from "./artifactPresentation";

export const ThreadArtifactCard = memo(function ThreadArtifactCard({
  artifact,
  sourceThreadId,
  threadRef,
}: {
  readonly artifact: ThreadFeedArtifact;
  readonly sourceThreadId: ThreadId;
  readonly threadRef: ScopedThreadRef | null;
}) {
  const messages = useMessages();
  const liveArtifacts = useThreadArtifacts(threadRef);
  const live = liveArtifacts.find((entry) => entry.id === artifact.artifactId) ?? null;

  const kind = live?.kind ?? artifact.kind;
  const title = live?.title ?? artifact.title;
  const name = live?.name ?? artifact.name;
  const summary = live?.summary ?? artifact.summary;
  const revision = live?.revision ?? artifact.revision;
  const status = live?.status ?? artifact.artifactStatus;
  const requestFeedback = live?.requestFeedback ?? artifact.requestFeedback;

  const kindLabel = artifactKindLabel(kind, messages);
  const statusBadge = artifactStatusBadge({ status, requestFeedback }, messages);

  const handleOpen = () => {
    if (!threadRef) return;
    useRightPanelStore.getState().openArtifact(threadRef, {
      threadId: sourceThreadId,
      artifactId: artifact.artifactId,
      name,
      title,
    });
  };

  return (
    <div
      data-testid="thread-artifact-card"
      data-artifact-id={artifact.artifactId}
      className="flex items-start justify-between gap-3 rounded-xl border border-border/80 bg-card/70 px-3.5 py-2.5"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background text-muted-foreground">
          <FileTextIcon className="size-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" size="sm">
              {kindLabel}
            </Badge>
            <h3
              data-thread-find-text="true"
              className="min-w-0 truncate text-sm font-medium text-foreground"
              dir={textDirection(title)}
            >
              {title}
            </h3>
            {revision > 1 ? (
              <Badge variant="outline" size="sm">
                v{revision}
              </Badge>
            ) : null}
            {statusBadge ? (
              <Badge variant={statusBadge.variant} size="sm">
                {statusBadge.label}
              </Badge>
            ) : null}
          </div>
          {summary.trim().length > 0 ? (
            <p
              data-thread-find-text="true"
              className="mt-1 line-clamp-2 text-xs text-muted-foreground"
              dir={textDirection(summary)}
            >
              {summary}
            </p>
          ) : null}
        </div>
      </div>
      <div className="shrink-0 self-center">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!threadRef}
          onClick={handleOpen}
        >
          <T>Open</T>
          <ArrowUpRightIcon className="size-3" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
});
