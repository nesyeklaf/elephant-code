import type { LegendListRef } from "@legendapp/list/react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemWriteScope,
  MessageId,
  type AssistantCitation,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadArtifact,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  EyeIcon,
  FolderDownIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import type { ShortcutMatchContext } from "~/keybindings";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { downloadPlanAsTextFile } from "~/proposedPlan";
import type { ArtifactSurface } from "~/rightPanelStore";
import {
  brainArtifactsEnvironment,
  useCanApproveArtifacts,
  useThreadArtifacts,
} from "~/state/brainArtifacts";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "~/textDirection";

import ChatMarkdown from "../ChatMarkdown";
import { ReadOnlySourcePreview } from "../files/AttachmentFilePreview";
import { FileSurfaceFailure, FileSurfaceLoading } from "../files/fileSurfaceChrome";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar";
import {
  artifactDownloadFilename,
  artifactKindLabel,
  artifactStatusBadge,
} from "./artifactPresentation";

type ArtifactBodyResult =
  | { readonly _tag: "loaded"; readonly url: string; readonly content: string }
  | { readonly _tag: "error"; readonly url: string; readonly message: string };

export function ArtifactReviewPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly surface: ArtifactSurface;
  readonly cwd: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly getShortcutContext?: ((target?: EventTarget | null) => ShortcutMatchContext) | undefined;
  readonly onCiteAssistantText?:
    | ((citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean)
    | undefined;
  readonly onApproveArtifact?:
    | ((artifact: Pick<ThreadArtifact, "id" | "title" | "name">) => void)
    | undefined;
  readonly onSendComments?: (() => void) | undefined;
}) {
  const { environmentId, threadRef, surface, cwd, workspaceRoot } = props;
  const gt = useGT();
  const messages = useMessages();
  const artifacts = useThreadArtifacts(threadRef);
  const artifact = artifacts.find((entry) => entry.id === surface.artifactId) ?? null;

  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [reloadCounter, setReloadCounter] = useState(0);
  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(null);
  const [approving, setApproving] = useState(false);
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  const [lastSavePath, setLastSavePath] = useState("");
  const [isSavingToWorkspace, setIsSavingToWorkspace] = useState(false);
  const emptyListRef = useRef<LegendListRef | null>(null);

  const canApprove = useCanApproveArtifacts(environmentId);
  const canWriteFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const approveArtifact = useAtomCommand(brainArtifactsEnvironment.approveArtifact, {
    reportFailure: false,
  });
  const writeProjectFile = useAtomCommand(projectEnvironment.writeFile, {
    reportFailure: false,
  });

  const revisionKey = `${artifact?.revision ?? 0}:${artifact?.updatedAt ?? "initial"}:${reloadCounter}`;
  const assetUrlState = useAssetUrlState(
    environmentId,
    {
      _tag: "thread-artifact",
      threadId: surface.threadId,
      artifactId: surface.artifactId,
    },
    revisionKey,
  );
  const assetUrl = assetUrlState._tag === "Success" ? assetUrlState.url : null;

  const [bodyResult, setBodyResult] = useState<ArtifactBodyResult | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the artifact markdown body whenever its signed asset URL or revision changes
  useEffect(() => {
    if (assetUrl === null) return;
    const controller = new AbortController();
    let cancelled = false;
    void fetch(assetUrl, { signal: controller.signal }).then(
      (response) => {
        if (!response.ok) {
          if (!cancelled) {
            setBodyResult({
              _tag: "error",
              url: assetUrl,
              message: `HTTP ${response.status}`,
            });
          }
          return;
        }
        return response.text().then(
          (content) => {
            if (!cancelled) {
              setBodyResult({ _tag: "loaded", url: assetUrl, content });
            }
          },
          (error: unknown) => {
            if (!cancelled && !controller.signal.aborted) {
              setBodyResult({
                _tag: "error",
                url: assetUrl,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          },
        );
      },
      (error: unknown) => {
        if (!cancelled && !controller.signal.aborted) {
          setBodyResult({
            _tag: "error",
            url: assetUrl,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [assetUrl]);

  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "artifact",
      unavailableMessage: msg("Clipboard API is unavailable while copying artifact."),
      failureMessage: msg("Failed to copy artifact to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy artifact`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`An error occurred while copying.`,
        }),
      );
    },
  });

  const title = artifact?.title ?? surface.title ?? surface.name;
  const name = artifact?.name ?? surface.name;
  const kindLabel = artifact ? artifactKindLabel(artifact.kind, messages) : null;
  const statusBadge = artifact
    ? artifactStatusBadge(
        { status: artifact.status, requestFeedback: artifact.requestFeedback },
        messages,
      )
    : null;
  const showReviewBar =
    artifact !== null && artifact.requestFeedback && artifact.status === "active";
  const currentBody =
    assetUrl !== null && bodyResult !== null && bodyResult.url === assetUrl ? bodyResult : null;
  const loadedContent = currentBody?._tag === "loaded" ? currentBody.content : null;
  const downloadFilename = artifactDownloadFilename(name);

  const handleCopy = () => {
    if (loadedContent === null) return;
    copyToClipboard(loadedContent);
  };

  const handleDownload = () => {
    if (loadedContent === null) return;
    downloadPlanAsTextFile(downloadFilename, loadedContent);
  };

  const handleOpenSaveDialog = () => {
    if (!canWriteFiles || loadedContent === null) return;
    if (!workspaceRoot) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Workspace path is unavailable`,
          description: gt`This thread does not have a workspace path to save into.`,
        }),
      );
      return;
    }
    setIsSaveDialogOpen(true);
  };

  const handleSaveToWorkspace = (savePath: string) => {
    const relativePath = savePath.trim();
    if (
      loadedContent === null ||
      !workspaceRoot ||
      !readEnvironmentScope(environmentId, AuthFilesystemWriteScope)
    ) {
      return;
    }
    if (!relativePath) {
      toastManager.add({
        type: "warning",
        title: gt`Enter a workspace path`,
      });
      return;
    }
    setLastSavePath(savePath);
    setIsSavingToWorkspace(true);
    void writeProjectFile({
      environmentId,
      input: {
        cwd: workspaceRoot,
        relativePath,
        contents: loadedContent,
      },
    }).then((result) => {
      setIsSavingToWorkspace(false);
      if (result._tag === "Success") {
        setIsSaveDialogOpen(false);
        toastManager.add({
          type: "success",
          title: gt`Artifact saved to workspace`,
          description: result.value.relativePath,
        });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not save artifact`,
            description:
              error instanceof Error ? error.message : gt`An error occurred while saving.`,
          }),
        );
      }
    });
  };

  const handleApproveAndContinue = () => {
    if (!artifact || approving || !canApprove) return;
    setApproving(true);
    void approveArtifact({
      environmentId,
      input: {
        threadId: surface.threadId,
        artifactId: surface.artifactId,
      },
    }).then((result) => {
      setApproving(false);
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title: gt`Artifact approved`,
        });
        props.onApproveArtifact?.({
          id: artifact.id,
          title: artifact.title,
          name: artifact.name,
        });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not approve artifact`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : gt`An error occurred while approving.`,
          }),
        );
      }
    });
  };

  const assetErrorMessage =
    assetUrlState._tag === "Failure"
      ? assetUrlState.reason === "missing-file-access"
        ? gt`This connection cannot read host files.`
        : gt`Could not load artifact.`
      : currentBody?._tag === "error"
        ? currentBody.message
        : null;
  const isLoading =
    assetErrorMessage === null && (assetUrlState._tag !== "Success" || currentBody === null);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/80 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {kindLabel ? (
            <Badge variant="secondary" size="sm">
              {kindLabel}
            </Badge>
          ) : null}
          <h2
            className="min-w-0 truncate text-sm font-medium text-foreground"
            dir={textDirection(title)}
          >
            {title}
          </h2>
          {artifact && artifact.revision > 1 ? (
            <Badge variant="outline" size="sm">
              v{artifact.revision}
            </Badge>
          ) : null}
          {statusBadge ? (
            <Badge variant={statusBadge.variant} size="sm">
              {statusBadge.label}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <SharedTooltipTrigger
            label={viewMode === "preview" ? gt`Show markdown source` : gt`Show rendered markdown`}
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={
                  viewMode === "preview" ? gt`Show markdown source` : gt`Show rendered markdown`
                }
                aria-pressed={viewMode === "source"}
                onClick={() => setViewMode((mode) => (mode === "preview" ? "source" : "preview"))}
              />
            }
          >
            {viewMode === "preview" ? (
              <Code2Icon className="size-3.5" aria-hidden="true" />
            ) : (
              <EyeIcon className="size-3.5" aria-hidden="true" />
            )}
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            label={isCopied ? gt`Copied!` : gt`Copy markdown`}
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={loadedContent === null}
                aria-label={gt`Copy markdown`}
                onClick={handleCopy}
              />
            }
          >
            {isCopied ? (
              <CheckIcon className="size-3.5" aria-hidden="true" />
            ) : (
              <CopyIcon className="size-3.5" aria-hidden="true" />
            )}
          </SharedTooltipTrigger>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Artifact actions`}
                />
              }
            >
              <EllipsisIcon className="size-3.5" aria-hidden="true" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem disabled={loadedContent === null} onClick={handleCopy}>
                <CopyIcon className="size-3.5" aria-hidden="true" />
                {isCopied ? gt`Copied!` : gt`Copy to clipboard`}
              </MenuItem>
              <MenuItem disabled={loadedContent === null} onClick={handleDownload}>
                <DownloadIcon className="size-3.5" aria-hidden="true" />
                <T>Download as markdown</T>
              </MenuItem>
              <MenuItem
                disabled={!canWriteFiles || !workspaceRoot || loadedContent === null}
                onClick={handleOpenSaveDialog}
              >
                <FolderDownIcon className="size-3.5" aria-hidden="true" />
                <T>Save to workspace</T>
              </MenuItem>
              <MenuItem onClick={() => setReloadCounter((count) => count + 1)}>
                <RefreshCwIcon className="size-3.5" aria-hidden="true" />
                <T>Reload artifact</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>

      {showReviewBar ? (
        <div
          data-testid="artifact-review-bar"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-card/60 px-3 py-2"
        >
          <p className="min-w-0 text-xs text-muted-foreground">
            <T>Select any text below to leave inline comments in the composer.</T>
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {props.onSendComments ? (
              <Button type="button" size="xs" variant="outline" onClick={props.onSendComments}>
                <MessageSquarePlusIcon className="size-3.5" aria-hidden="true" />
                <T>Send comments</T>
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={!canApprove || approving}
              onClick={handleApproveAndContinue}
            >
              {approving ? (
                <Spinner className="size-3" />
              ) : (
                <CheckIcon className="size-3.5" aria-hidden="true" />
              )}
              <T>Approve & continue</T>
            </Button>
          </div>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {isLoading ? (
          <FileSurfaceLoading className="p-4" />
        ) : assetErrorMessage !== null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4">
            <FileSurfaceFailure message={assetErrorMessage} />
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setReloadCounter((count) => count + 1)}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden="true" />
              <T>Try again</T>
            </Button>
          </div>
        ) : loadedContent !== null ? (
          viewMode === "source" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <ReadOnlySourcePreview name={name} text={loadedContent} />
            </div>
          ) : (
            <div
              ref={setViewportElement}
              data-assistant-citation-viewport="true"
              className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              {props.onCiteAssistantText ? (
                <AssistantSelectionToolbar
                  viewport={viewportElement}
                  isWorking={false}
                  threadRef={threadRef}
                  onCite={props.onCiteAssistantText}
                  getShortcutContext={props.getShortcutContext}
                />
              ) : null}
              <ScrollArea className="min-h-0 flex-1">
                <div className="p-4 sm:p-5">
                  <AssistantCitationSource
                    messageId={MessageId.make(`artifact:${surface.artifactId}`)}
                    threadRef={threadRef}
                    itemKey={`artifact:${surface.artifactId}`}
                    request={null}
                    listRef={emptyListRef}
                  >
                    <ChatMarkdown
                      text={loadedContent}
                      cwd={cwd}
                      environmentId={environmentId}
                      threadRef={threadRef}
                      isStreaming={false}
                      headingLevelOffset={1}
                      resolveRelativeImageAsset={(relativePath) => ({
                        _tag: "thread-artifact",
                        threadId: surface.threadId,
                        artifactId: surface.artifactId,
                        relativePath,
                      })}
                    />
                  </AssistantCitationSource>
                </div>
              </ScrollArea>
            </div>
          )
        ) : null}
      </div>

      <Dialog
        open={isSaveDialogOpen}
        onOpenChange={(open) => {
          if (!isSavingToWorkspace) setIsSaveDialogOpen(open);
        }}
      >
        <DialogPopup className="max-w-xl">
          <SaveArtifactToWorkspaceForm
            initialPath={lastSavePath || downloadFilename}
            placeholder={downloadFilename}
            workspaceRoot={workspaceRoot}
            canWriteFiles={canWriteFiles}
            saving={isSavingToWorkspace}
            onCancel={() => setIsSaveDialogOpen(false)}
            onSave={handleSaveToWorkspace}
          />
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function SaveArtifactToWorkspaceForm({
  initialPath,
  placeholder,
  workspaceRoot,
  canWriteFiles,
  saving,
  onCancel,
  onSave,
}: {
  readonly initialPath: string;
  readonly placeholder: string;
  readonly workspaceRoot: string | undefined;
  readonly canWriteFiles: boolean;
  readonly saving: boolean;
  readonly onCancel: () => void;
  readonly onSave: (path: string) => void;
}) {
  const gt = useGT();
  const [savePath, setSavePath] = useState(initialPath);
  const savePathInputId = useId();
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (canWriteFiles && !saving) onSave(savePath);
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Save artifact to workspace</T>
        </DialogTitle>
        <DialogDescription>
          {workspaceRoot !== undefined ? (
            <T>
              Enter a path relative to{" "}
              <code>
                <Var>{workspaceRoot}</Var>
              </code>
              .
            </T>
          ) : (
            <T>
              Enter a path relative to <code>the workspace</code>.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <label htmlFor={savePathInputId} className="grid gap-1.5">
          <span className="text-xs font-medium text-foreground">
            <T>Workspace path</T>
          </span>
          <Input
            id={savePathInputId}
            value={savePath}
            onChange={(event) => setSavePath(event.target.value)}
            placeholder={placeholder}
            spellCheck={false}
            disabled={saving}
          />
        </label>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={saving}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={!canWriteFiles || saving}>
          {saving ? gt`Saving...` : gt`Save`}
        </Button>
      </DialogFooter>
    </form>
  );
}
