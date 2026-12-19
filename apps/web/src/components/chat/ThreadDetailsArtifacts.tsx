import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { FileTextIcon } from "lucide-react";

import { useRightPanelStore } from "~/rightPanelStore";
import { useThreadArtifacts } from "~/state/brainArtifacts";
import { textDirection } from "~/textDirection";

import { Badge } from "../ui/badge";
import { artifactKindLabel, artifactStatusBadge } from "./artifactPresentation";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

export function ThreadDetailsArtifacts({
  environmentId,
  threadId,
  compact,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const threadRef = { environmentId, threadId };
  const artifacts = useThreadArtifacts(threadRef).filter((artifact) => artifact.userFacing);

  if (artifacts.length === 0) return null;

  const sorted = [...artifacts].sort((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );

  return (
    <ThreadDetailsSection
      headingId="thread-details-artifacts-heading"
      title={gt`Artifacts`}
      showHeading={!compact}
      data-thread-details-compact-rows={compact ? "" : undefined}
    >
      <ul data-thread-details-artifact-list className="flex max-h-48 flex-col overflow-y-auto">
        {sorted.map((artifact) => {
          const kindLabel = artifactKindLabel(artifact.kind, messages);
          const statusBadge = artifactStatusBadge(
            { status: artifact.status, requestFeedback: artifact.requestFeedback },
            messages,
          );
          return (
            <li key={artifact.id}>
              <ThreadDetailsControl
                size="xs"
                variant="ghost"
                part="row"
                panel
                onClick={() =>
                  useRightPanelStore.getState().openArtifact(threadRef, {
                    threadId: artifact.threadId,
                    artifactId: artifact.id,
                    name: artifact.name,
                    title: artifact.title,
                  })
                }
              >
                <FileTextIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden="true" />
                <Badge variant="secondary" size="sm">
                  {kindLabel}
                </Badge>
                <span
                  className={THREAD_DETAILS_PANEL_LABEL_CLASS}
                  dir={textDirection(artifact.title)}
                >
                  {artifact.title}
                </span>
                {artifact.revision > 1 ? (
                  <Badge variant="outline" size="sm">
                    v{artifact.revision}
                  </Badge>
                ) : null}
                {statusBadge ? (
                  <Badge variant={statusBadge.variant} size="sm">
                    {statusBadge.label}
                  </Badge>
                ) : null}
              </ThreadDetailsControl>
            </li>
          );
        })}
      </ul>
    </ThreadDetailsSection>
  );
}
