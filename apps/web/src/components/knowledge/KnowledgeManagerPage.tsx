import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  KnowledgeArtifactFileName,
  KnowledgeSlug,
  ProjectId,
  type KnowledgeItem,
  type KnowledgeItemId,
  type KnowledgeScope,
  type ThreadId,
} from "@t3tools/contracts";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  BookOpenIcon,
  BookPlusIcon,
  EyeIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  MessageSquareIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { isElectron } from "~/env";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  brainArtifactsEnvironment,
  useCanReadKnowledge,
  useCanWriteKnowledge,
} from "~/state/brainArtifacts";
import { useProjects, useThreadShell, useVisibleThreadShells } from "~/state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "~/textDirection";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "~/timestampFormat";

import ChatMarkdown from "../ChatMarkdown";
import { getAppModalReturnThreadTarget } from "../sidebar/mainAppLocation";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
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
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

export type KnowledgeScopeFilter = "all" | "project" | "global" | "archived";

export interface KnowledgePageSearch {
  readonly env?: string | undefined;
  readonly scope?: KnowledgeScopeFilter | undefined;
  readonly project?: string | undefined;
  readonly item?: string | undefined;
}

const SOFT_ACTIVE_ITEMS_WARNING_THRESHOLD = 30;
const ALL_PROJECTS_VALUE = "__all__";
const decodeSlug = Schema.decodeUnknownOption(KnowledgeSlug);
const decodeFileName = Schema.decodeUnknownOption(KnowledgeArtifactFileName);

function slugifyTitle(title: string): string {
  const normalized = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return normalized || "knowledge-item";
}

function SourceThreadLinkChip({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const shell = useThreadShell(scopeThreadRef(environmentId, threadId));
  const label = shell?.title?.trim() || threadId;

  return (
    <SharedTooltipTrigger
      label={gt`Open source thread`}
      render={
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId }}
          className="inline-flex max-w-64 items-center gap-1.5 rounded-md border border-border/80 bg-card px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
    >
      <MessageSquareIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 truncate" dir={textDirection(label)}>
        {label}
      </span>
    </SharedTooltipTrigger>
  );
}

export function KnowledgeManagerPage() {
  const search = useSearch({ from: "/_chat/knowledge" });
  const navigate = useNavigate();
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const projects = useProjects();
  const threadShells = useVisibleThreadShells();

  const connectedEnvironments = environments.filter((entry) =>
    connectedIds.includes(entry.environmentId),
  );
  const askedEnvironmentId = search.env ? EnvironmentId.make(search.env) : null;
  const environmentId =
    askedEnvironmentId !== null
      ? (connectedEnvironments.find((entry) => entry.environmentId === askedEnvironmentId)
          ?.environmentId ?? null)
      : (connectedEnvironments.find((entry) => entry.environmentId === primaryEnvironmentId)
          ?.environmentId ??
        connectedEnvironments[0]?.environmentId ??
        null);

  const environmentProjects = projects.filter(
    (project) => environmentId !== null && project.environmentId === environmentId,
  );
  const returnThreadTarget = getAppModalReturnThreadTarget();
  const returnThreadShell = useThreadShell(
    returnThreadTarget?.kind === "server" &&
      environmentId !== null &&
      returnThreadTarget.threadRef.environmentId === environmentId
      ? returnThreadTarget.threadRef
      : null,
  );
  const environmentThreads = threadShells.filter(
    (thread) => environmentId !== null && thread.environmentId === environmentId,
  );
  const activeDistillThread = returnThreadShell ?? environmentThreads[0] ?? null;

  const scopeFilter: KnowledgeScopeFilter = search.scope ?? "all";
  const defaultProjectId = returnThreadShell?.projectId ?? environmentProjects[0]?.id ?? undefined;
  const selectedProjectParam = search.project;
  const selectedProjectId: ProjectId | null =
    selectedProjectParam === ALL_PROJECTS_VALUE
      ? null
      : selectedProjectParam
        ? ProjectId.make(selectedProjectParam)
        : scopeFilter === "project" && defaultProjectId
          ? defaultProjectId
          : null;

  const canRead = useCanReadKnowledge(environmentId);
  const canWrite = useCanWriteKnowledge(environmentId);

  const listKnowledge = useAtomCommand(brainArtifactsEnvironment.listKnowledge, {
    reportFailure: false,
  });
  const searchKnowledge = useAtomCommand(brainArtifactsEnvironment.searchKnowledge, {
    reportFailure: false,
  });
  const readKnowledge = useAtomCommand(brainArtifactsEnvironment.readKnowledge, {
    reportFailure: false,
  });
  const writeKnowledge = useAtomCommand(brainArtifactsEnvironment.writeKnowledge, {
    reportFailure: false,
  });
  const updateKnowledgeMeta = useAtomCommand(brainArtifactsEnvironment.updateKnowledgeMeta, {
    reportFailure: false,
  });
  const deleteKnowledge = useAtomCommand(brainArtifactsEnvironment.deleteKnowledge, {
    reportFailure: false,
  });
  const distillKnowledgeNow = useAtomCommand(brainArtifactsEnvironment.distillKnowledgeNow, {
    reportFailure: false,
  });

  const [queryInput, setQueryInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [listState, setListState] = useState<{
    readonly key: string;
    readonly items: ReadonlyArray<KnowledgeItem>;
    readonly error: string | null;
  } | null>(null);

  const [selectedItemId, setSelectedItemId] = useState<KnowledgeItemId | null>(
    search.item ? (search.item as KnowledgeItemId) : null,
  );
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [fileState, setFileState] = useState<{
    readonly key: string;
    readonly content: string | null;
    readonly error: string | null;
  } | null>(null);

  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editSummary, setEditSummary] = useState("");
  const [editFileName, setEditFileName] = useState("");
  const [editContent, setEditContent] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const [mutatingMetaId, setMutatingMetaId] = useState<KnowledgeItemId | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [distilling, setDistilling] = useState(false);

  const updateSearch = (patch: Partial<KnowledgePageSearch>) => {
    void navigate({
      to: "/knowledge",
      search: {
        ...search,
        ...patch,
      },
      replace: true,
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces FTS5 search queries before dispatching RPC requests
  useEffect(() => {
    const trimmed = queryInput.trim();
    if (trimmed === debouncedQuery) return;
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 180);
    return () => window.clearTimeout(timer);
  }, [queryInput, debouncedQuery]);

  const listRequestKey =
    environmentId !== null && canRead
      ? JSON.stringify([environmentId, scopeFilter, selectedProjectId, debouncedQuery, refreshTick])
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches or searches knowledge items when environment, filter, project, or search query changes
  useEffect(() => {
    if (environmentId === null || !canRead || listRequestKey === null) return;
    let cancelled = false;
    const rpcScope: KnowledgeScope | undefined =
      scopeFilter === "project" || scopeFilter === "global" ? scopeFilter : undefined;
    const includeArchived = scopeFilter === "archived";
    const projectFilter = rpcScope === "global" ? undefined : (selectedProjectId ?? undefined);

    const request =
      debouncedQuery.length > 0
        ? searchKnowledge({
            environmentId,
            input: {
              query: debouncedQuery,
              ...(rpcScope ? { scope: rpcScope } : {}),
              ...(projectFilter ? { projectId: projectFilter } : {}),
              includeArchived,
            },
          })
        : listKnowledge({
            environmentId,
            input: {
              ...(rpcScope ? { scope: rpcScope } : {}),
              ...(projectFilter ? { projectId: projectFilter } : {}),
              includeArchived,
            },
          });

    void request.then((result) => {
      if (cancelled) return;
      if (result._tag === "Success") {
        const filtered =
          scopeFilter === "archived"
            ? result.value.items.filter((item) => item.archived)
            : result.value.items.filter((item) => !item.archived);
        setListState({ key: listRequestKey, items: filtered, error: null });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setListState({
          key: listRequestKey,
          items: [],
          error:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`Could not load knowledge items.`,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    canRead,
    debouncedQuery,
    environmentId,
    gt,
    listKnowledge,
    listRequestKey,
    messages,
    scopeFilter,
    searchKnowledge,
    selectedProjectId,
  ]);

  const items = listRequestKey !== null ? (listState?.items ?? []) : [];
  const listLoading = listRequestKey !== null && listState?.key !== listRequestKey;
  const listError =
    listRequestKey !== null && listState?.key === listRequestKey ? listState.error : null;

  const selectedItem = items.find((item) => item.id === selectedItemId) ?? items[0] ?? null;
  const activeFileName =
    selectedItem === null
      ? null
      : selectedFileName !== null &&
          selectedItem.artifactFiles.some((file) => file.name === selectedFileName)
        ? selectedFileName
        : (selectedItem.artifactFiles[0]?.name ?? null);

  const fileRequestKey =
    environmentId !== null && selectedItem !== null && activeFileName !== null && canRead
      ? JSON.stringify([environmentId, selectedItem.id, activeFileName, refreshTick])
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected knowledge item's active markdown file over RPC
  useEffect(() => {
    if (
      environmentId === null ||
      selectedItem === null ||
      activeFileName === null ||
      !canRead ||
      fileRequestKey === null
    ) {
      return;
    }
    let cancelled = false;
    const parsedFileName = decodeFileName(activeFileName);
    void readKnowledge({
      environmentId,
      input: {
        knowledgeId: selectedItem.id,
        ...(Option.isSome(parsedFileName) ? { fileName: parsedFileName.value } : {}),
      },
    }).then((result) => {
      if (cancelled) return;
      if (result._tag === "Success") {
        setFileState({ key: fileRequestKey, content: result.value.content, error: null });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setFileState({
          key: fileRequestKey,
          content: null,
          error:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`Could not read knowledge file.`,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    activeFileName,
    canRead,
    environmentId,
    fileRequestKey,
    gt,
    messages,
    readKnowledge,
    selectedItem,
  ]);

  const fileContent =
    fileRequestKey !== null && fileState?.key === fileRequestKey ? fileState.content : null;
  const fileLoading = fileRequestKey !== null && fileState?.key !== fileRequestKey;
  const fileError =
    fileRequestKey !== null && fileState?.key === fileRequestKey ? fileState.error : null;

  const activeItemCount = items.filter((item) => !item.archived).length;
  const showSizeWarning =
    scopeFilter !== "archived" &&
    debouncedQuery.length === 0 &&
    activeItemCount > SOFT_ACTIVE_ITEMS_WARNING_THRESHOLD;

  const projectNameById = new Map(
    environmentProjects.map((project) => [project.id, project.title]),
  );

  const selectItem = (item: KnowledgeItem) => {
    setSelectedItemId(item.id);
    setSelectedFileName(item.artifactFiles[0]?.name ?? null);
    setIsEditing(false);
    updateSearch({ item: item.id });
  };

  const beginEditing = () => {
    if (!selectedItem) return;
    setEditTitle(selectedItem.title);
    setEditSummary(selectedItem.summary);
    setEditFileName(activeFileName ?? "overview.md");
    setEditContent(fileContent ?? "");
    setIsEditing(true);
  };

  const handleSaveEdit = () => {
    if (!environmentId || !selectedItem || !canWrite || savingEdit) return;
    const trimmedTitle = editTitle.trim();
    const parsedFileName = decodeFileName(editFileName.trim());
    if (!trimmedTitle) {
      toastManager.add({ type: "warning", title: gt`Enter a title` });
      return;
    }
    if (Option.isNone(parsedFileName)) {
      toastManager.add({
        type: "warning",
        title: gt`Invalid file name`,
        description: gt`Use a plain filename such as overview.md without slashes.`,
      });
      return;
    }
    setSavingEdit(true);
    void writeKnowledge({
      environmentId,
      input: {
        scope: selectedItem.scope,
        ...(selectedItem.projectId ? { projectId: selectedItem.projectId } : {}),
        slug: selectedItem.slug,
        title: trimmedTitle,
        summary: editSummary.trim(),
        fileName: parsedFileName.value,
        content: editContent,
        pinned: selectedItem.pinned,
      },
    }).then((result) => {
      setSavingEdit(false);
      if (result._tag === "Success") {
        setIsEditing(false);
        setSelectedItemId(result.value.item.id);
        setSelectedFileName(parsedFileName.value);
        setRefreshTick((tick) => tick + 1);
        toastManager.add({ type: "success", title: gt`Knowledge item saved` });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not save knowledge item`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`An error occurred while saving.`,
        });
      }
    });
  };

  const handleTogglePin = (item: KnowledgeItem) => {
    if (!environmentId || !canWrite || mutatingMetaId !== null) return;
    setMutatingMetaId(item.id);
    void updateKnowledgeMeta({
      environmentId,
      input: {
        knowledgeId: item.id,
        pinned: !item.pinned,
      },
    }).then((result) => {
      setMutatingMetaId(null);
      if (result._tag === "Success") {
        setListState((current) =>
          current
            ? {
                ...current,
                items: current.items.map((entry) =>
                  entry.id === item.id ? result.value.item : entry,
                ),
              }
            : current,
        );
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not update pin state`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`An error occurred.`,
        });
      }
    });
  };

  const handleToggleArchive = (item: KnowledgeItem) => {
    if (!environmentId || !canWrite || mutatingMetaId !== null) return;
    setMutatingMetaId(item.id);
    void updateKnowledgeMeta({
      environmentId,
      input: {
        knowledgeId: item.id,
        archived: !item.archived,
      },
    }).then((result) => {
      setMutatingMetaId(null);
      if (result._tag === "Success") {
        setRefreshTick((tick) => tick + 1);
        toastManager.add({
          type: "success",
          title: result.value.item.archived
            ? gt`Knowledge item archived`
            : gt`Knowledge item restored`,
        });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not update archive state`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`An error occurred.`,
        });
      }
    });
  };

  const handleConfirmDelete = () => {
    if (!environmentId || !deleteTarget || !canWrite || deleting) return;
    const target = deleteTarget;
    setDeleting(true);
    void deleteKnowledge({
      environmentId,
      input: { knowledgeId: target.id },
    }).then((result) => {
      setDeleting(false);
      if (result._tag === "Success") {
        setDeleteTarget(null);
        if (selectedItemId === target.id) {
          setSelectedItemId(null);
          setSelectedFileName(null);
          setIsEditing(false);
        }
        setRefreshTick((tick) => tick + 1);
        toastManager.add({ type: "success", title: gt`Knowledge item deleted` });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not delete knowledge item`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`An error occurred.`,
        });
      }
    });
  };

  const handleDistillNow = () => {
    if (!environmentId || !activeDistillThread || !canWrite || distilling) return;
    setDistilling(true);
    void distillKnowledgeNow({
      environmentId,
      input: { threadId: activeDistillThread.id },
    }).then((result) => {
      setDistilling(false);
      if (result._tag === "Success") {
        toastManager.add({
          type: result.value.queued ? "success" : "info",
          title: result.value.queued
            ? gt`Knowledge distillation queued`
            : gt`Nothing new to distill`,
          description: activeDistillThread.title,
        });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not distill thread`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`An error occurred.`,
        });
      }
    });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("knowledge", 1, gt`Knowledge`)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Knowledge breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Knowledge</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="flex shrink-0 items-center gap-2">
            {connectedEnvironments.length > 1 && environmentId !== null ? (
              <Select
                value={environmentId}
                onValueChange={(value) => {
                  if (value !== null) {
                    setSelectedItemId(null);
                    setSelectedFileName(null);
                    setIsEditing(false);
                    updateSearch({ env: value, project: undefined, item: undefined });
                  }
                }}
              >
                <SelectTrigger size="sm" className="w-auto max-w-52" aria-label={gt`Environment`}>
                  <SelectValue>
                    {connectedEnvironments.find((entry) => entry.environmentId === environmentId)
                      ?.label ?? environmentId}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  {connectedEnvironments.map((entry) => (
                    <SelectItem key={entry.environmentId} value={entry.environmentId}>
                      {entry.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            <SharedTooltipTrigger
              label={
                activeDistillThread
                  ? gt`Distill "${{ title: activeDistillThread.title }}" into knowledge`
                  : gt`No thread available to distill`
              }
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!environmentId || !activeDistillThread || !canWrite || distilling}
                  onClick={handleDistillNow}
                />
              }
            >
              {distilling ? (
                <Spinner className="size-3" />
              ) : (
                <BookPlusIcon className="size-3.5" aria-hidden="true" />
              )}
              <span className="max-sm:hidden">
                <T>Distill active thread</T>
              </span>
            </SharedTooltipTrigger>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={!environmentId || !canWrite}
              onClick={() => setCreateDialogOpen(true)}
            >
              <PlusIcon className="size-3.5" aria-hidden="true" />
              <span>
                <T>New item</T>
              </span>
            </Button>
          </div>
        </WorkspacePageHeader>

        {environmentId === null ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BookOpenIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <T>No connected environment</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>Connect an environment to browse and edit persistent knowledge items.</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : !canRead ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BookOpenIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <T>Knowledge unavailable</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>This connection does not have permission to read knowledge items.</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/80 px-4 py-2.5">
              <ToggleGroup
                value={[scopeFilter]}
                onValueChange={(nextValues) => {
                  const nextScope = nextValues[0] as KnowledgeScopeFilter | undefined;
                  if (nextScope) {
                    updateSearch({ scope: nextScope });
                  }
                }}
                aria-label={gt`Filter knowledge scope`}
              >
                <Toggle value="all" size="sm">
                  <T>All</T>
                </Toggle>
                <Toggle value="project" size="sm">
                  <T>Project</T>
                </Toggle>
                <Toggle value="global" size="sm">
                  <T>Global</T>
                </Toggle>
                <Toggle value="archived" size="sm">
                  <T>Archived</T>
                </Toggle>
              </ToggleGroup>

              {scopeFilter !== "global" && environmentProjects.length > 0 ? (
                <div className="w-48 shrink-0">
                  <Select
                    value={selectedProjectId ?? ALL_PROJECTS_VALUE}
                    onValueChange={(value) => {
                      if (value !== null) {
                        updateSearch({ project: value });
                      }
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Project filter`}>
                      <SelectValue>
                        {selectedProjectId
                          ? (projectNameById.get(selectedProjectId) ?? selectedProjectId)
                          : gt`All projects`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start">
                      <SelectItem value={ALL_PROJECTS_VALUE}>
                        <T>All projects</T>
                      </SelectItem>
                      {environmentProjects.map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          {project.title}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}

              <div className="relative min-w-48 flex-1 sm:max-w-sm">
                <SearchIcon
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <div className="ps-6">
                  <Input
                    size="sm"
                    value={queryInput}
                    onChange={(event) => setQueryInput(event.target.value)}
                    placeholder={gt`Search knowledge (FTS5)...`}
                    aria-label={gt`Search knowledge`}
                  />
                </div>
                {queryInput.length > 0 ? (
                  <div className="absolute top-1/2 right-1 -translate-y-1/2">
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="ghost-muted"
                      aria-label={gt`Clear search`}
                      onClick={() => {
                        setQueryInput("");
                        setDebouncedQuery("");
                      }}
                    >
                      <XIcon className="size-3" aria-hidden="true" />
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className="ms-auto flex items-center gap-1">
                <SharedTooltipTrigger
                  label={gt`Refresh`}
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Refresh knowledge list`}
                      onClick={() => setRefreshTick((tick) => tick + 1)}
                    />
                  }
                >
                  <RefreshCwIcon className="size-3.5" aria-hidden="true" />
                </SharedTooltipTrigger>
              </div>
            </div>

            {showSizeWarning ? (
              <div
                role="status"
                className="flex shrink-0 items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-warning-foreground"
              >
                <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  <T>
                    This scope has <Var>{activeItemCount}</Var> active knowledge items. Archive or
                    merge older items so agent prompts stay concise.
                  </T>
                </span>
              </div>
            ) : null}

            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              <div className="flex h-64 shrink-0 flex-col border-b border-border/80 md:h-auto md:w-80 md:border-r md:border-b-0 lg:w-96">
                <ScrollArea className="min-h-0 flex-1">
                  {listLoading && items.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 p-8 text-xs text-muted-foreground">
                      <Spinner className="size-4" />
                      <span>
                        <T>Loading knowledge...</T>
                      </span>
                    </div>
                  ) : listError !== null ? (
                    <div className="flex flex-col items-center gap-2 p-6 text-center text-xs text-destructive">
                      <p>{listError}</p>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => setRefreshTick((tick) => tick + 1)}
                      >
                        <T>Try again</T>
                      </Button>
                    </div>
                  ) : items.length === 0 ? (
                    <div className="p-6">
                      <Empty>
                        <EmptyHeader>
                          <EmptyMedia variant="icon">
                            <BookOpenIcon />
                          </EmptyMedia>
                          <EmptyTitle>
                            {debouncedQuery.length > 0 ? (
                              <T>No matching items</T>
                            ) : scopeFilter === "archived" ? (
                              <T>No archived items</T>
                            ) : (
                              <T>No knowledge items yet</T>
                            )}
                          </EmptyTitle>
                          <EmptyDescription>
                            {debouncedQuery.length > 0 ? (
                              <T>Try a different search phrase or switch scopes.</T>
                            ) : (
                              <T>
                                Create a knowledge item manually, use /learn in chat, or distill a
                                thread.
                              </T>
                            )}
                          </EmptyDescription>
                        </EmptyHeader>
                        {canWrite && debouncedQuery.length === 0 && scopeFilter !== "archived" ? (
                          <EmptyContent>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => setCreateDialogOpen(true)}
                            >
                              <PlusIcon className="size-3.5" aria-hidden="true" />
                              <T>New item</T>
                            </Button>
                          </EmptyContent>
                        ) : null}
                      </Empty>
                    </div>
                  ) : (
                    <ul
                      className="divide-y divide-border/60"
                      role="listbox"
                      aria-label={gt`Knowledge items`}
                    >
                      {items.map((item) => {
                        const isSelected = selectedItem?.id === item.id;
                        const projectName = item.projectId
                          ? projectNameById.get(item.projectId)
                          : undefined;
                        return (
                          <li key={item.id} role="option" aria-selected={isSelected}>
                            <button
                              type="button"
                              onClick={() => selectItem(item)}
                              className={cn(
                                "flex w-full cursor-pointer flex-col gap-1 px-3.5 py-3 text-left transition-colors hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                isSelected && "bg-accent/70",
                              )}
                            >
                              <div className="flex items-center gap-1.5">
                                {item.pinned ? (
                                  <Badge variant="info" size="sm">
                                    <PinIcon className="size-2.5" aria-hidden="true" />
                                    <T>Pinned</T>
                                  </Badge>
                                ) : null}
                                <Badge variant="secondary" size="sm">
                                  {item.scope === "project" ? (
                                    <>
                                      <FolderIcon className="size-2.5" aria-hidden="true" />
                                      {projectName ?? gt`Project`}
                                    </>
                                  ) : (
                                    <>
                                      <GlobeIcon className="size-2.5" aria-hidden="true" />
                                      <T>Global</T>
                                    </>
                                  )}
                                </Badge>
                                {item.archived ? (
                                  <Badge variant="outline" size="sm">
                                    <T>Archived</T>
                                  </Badge>
                                ) : null}
                              </div>
                              <div
                                className="truncate text-sm font-medium text-foreground"
                                dir={textDirection(item.title)}
                              >
                                {item.title}
                              </div>
                              {item.summary.trim().length > 0 ? (
                                <p
                                  className="line-clamp-2 text-xs text-muted-foreground"
                                  dir={textDirection(item.summary)}
                                >
                                  {item.summary}
                                </p>
                              ) : null}
                              <div className="mt-0.5 flex items-center justify-between gap-2 text-2xs text-muted-foreground tabular-nums">
                                <span>
                                  {gt`${plural(
                                    { count: item.artifactFiles.length },
                                    {
                                      one: part`${{ count: item.artifactFiles.length }} file`,
                                      other: part`${{ count: item.artifactFiles.length }} files`,
                                    },
                                  )}`}
                                </span>
                                <SharedTooltipTrigger
                                  render={<span />}
                                  label={formatChatTimestampTooltip(
                                    item.updatedAt,
                                    timestampFormat,
                                    messages,
                                  )}
                                >
                                  {formatDayAwareTimestamp(
                                    item.updatedAt,
                                    timestampFormat,
                                    undefined,
                                    undefined,
                                    messages,
                                  )}
                                </SharedTooltipTrigger>
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </ScrollArea>
              </div>

              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {selectedItem === null ? (
                  <div className="flex flex-1 items-center justify-center p-6">
                    <Empty>
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <FileTextIcon />
                        </EmptyMedia>
                        <EmptyTitle>
                          <T>Select a knowledge item</T>
                        </EmptyTitle>
                        <EmptyDescription>
                          <T>Choose an item from the list to preview or edit its markdown files.</T>
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  </div>
                ) : (
                  <>
                    <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-border/80 px-5 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h2
                            className="truncate text-base font-medium text-foreground"
                            dir={textDirection(selectedItem.title)}
                          >
                            {selectedItem.title}
                          </h2>
                          <Badge variant="outline" size="sm">
                            <span className="font-mono">{selectedItem.slug}</span>
                          </Badge>
                          {selectedItem.pinned ? (
                            <Badge variant="info" size="sm">
                              <T>Pinned</T>
                            </Badge>
                          ) : null}
                          {selectedItem.archived ? (
                            <Badge variant="secondary" size="sm">
                              <T>Archived</T>
                            </Badge>
                          ) : null}
                        </div>
                        {selectedItem.summary.trim().length > 0 ? (
                          <p
                            className="mt-1 text-xs text-muted-foreground"
                            dir={textDirection(selectedItem.summary)}
                          >
                            {selectedItem.summary}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {canWrite ? (
                          isEditing ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => setIsEditing(false)}
                              disabled={savingEdit}
                            >
                              <EyeIcon className="size-3.5" aria-hidden="true" />
                              <T>Preview</T>
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={beginEditing}
                            >
                              <PencilIcon className="size-3.5" aria-hidden="true" />
                              <T>Edit</T>
                            </Button>
                          )
                        ) : null}
                        {canWrite ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={mutatingMetaId === selectedItem.id}
                            onClick={() => handleTogglePin(selectedItem)}
                          >
                            {selectedItem.pinned ? (
                              <>
                                <PinOffIcon className="size-3.5" aria-hidden="true" />
                                <T>Unpin</T>
                              </>
                            ) : (
                              <>
                                <PinIcon className="size-3.5" aria-hidden="true" />
                                <T>Pin</T>
                              </>
                            )}
                          </Button>
                        ) : null}
                        {canWrite ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={mutatingMetaId === selectedItem.id}
                            onClick={() => handleToggleArchive(selectedItem)}
                          >
                            {selectedItem.archived ? (
                              <>
                                <ArchiveRestoreIcon className="size-3.5" aria-hidden="true" />
                                <T>Restore</T>
                              </>
                            ) : (
                              <>
                                <ArchiveIcon className="size-3.5" aria-hidden="true" />
                                <T>Archive</T>
                              </>
                            )}
                          </Button>
                        ) : null}
                        {canWrite ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="destructive-outline"
                            onClick={() => setDeleteTarget(selectedItem)}
                          >
                            <Trash2Icon className="size-3.5" aria-hidden="true" />
                            <T>Delete</T>
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {selectedItem.artifactFiles.length > 1 ? (
                      <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border/60 px-5 py-2">
                        {selectedItem.artifactFiles.map((file) => {
                          const active = file.name === activeFileName;
                          return (
                            <Button
                              key={file.name}
                              type="button"
                              size="xs"
                              variant={active ? "secondary" : "ghost"}
                              onClick={() => {
                                setSelectedFileName(file.name);
                                setIsEditing(false);
                              }}
                            >
                              <FileTextIcon className="size-3" aria-hidden="true" />
                              <span className="font-mono">{file.name}</span>
                            </Button>
                          );
                        })}
                      </div>
                    ) : null}

                    <ScrollArea className="min-h-0 flex-1">
                      <div className="mx-auto max-w-4xl space-y-5 p-5">
                        {isEditing ? (
                          <div className="space-y-4">
                            <div className="grid gap-3 sm:grid-cols-2">
                              <div className="grid gap-1.5">
                                <Label htmlFor="ki-edit-title">
                                  <T>Title</T>
                                </Label>
                                <Input
                                  id="ki-edit-title"
                                  value={editTitle}
                                  onChange={(event) => setEditTitle(event.target.value)}
                                  disabled={savingEdit}
                                />
                              </div>
                              <div className="grid gap-1.5">
                                <Label htmlFor="ki-edit-filename">
                                  <T>File name</T>
                                </Label>
                                <Input
                                  id="ki-edit-filename"
                                  value={editFileName}
                                  onChange={(event) => setEditFileName(event.target.value)}
                                  spellCheck={false}
                                  disabled={savingEdit}
                                />
                              </div>
                            </div>
                            <div className="grid gap-1.5">
                              <Label htmlFor="ki-edit-summary">
                                <T>Summary</T>
                              </Label>
                              <Input
                                id="ki-edit-summary"
                                value={editSummary}
                                onChange={(event) => setEditSummary(event.target.value)}
                                disabled={savingEdit}
                              />
                            </div>
                            <div className="grid gap-1.5">
                              <Label htmlFor="ki-edit-content">
                                <T>Markdown content</T>
                              </Label>
                              <Textarea
                                id="ki-edit-content"
                                rows={16}
                                value={editContent}
                                onChange={(event) => setEditContent(event.target.value)}
                                disabled={savingEdit}
                              />
                            </div>
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setIsEditing(false)}
                                disabled={savingEdit}
                              >
                                <T>Cancel</T>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                disabled={savingEdit}
                                onClick={handleSaveEdit}
                              >
                                {savingEdit ? <Spinner className="size-3.5" /> : null}
                                {savingEdit ? gt`Saving...` : gt`Save changes`}
                              </Button>
                            </div>
                          </div>
                        ) : fileLoading ? (
                          <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
                            <Spinner className="size-4" />
                            <span>
                              <T>Loading content...</T>
                            </span>
                          </div>
                        ) : fileError !== null ? (
                          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-xs text-destructive">
                            {fileError}
                          </div>
                        ) : fileContent !== null ? (
                          <ChatMarkdown
                            text={fileContent}
                            cwd={undefined}
                            environmentId={environmentId}
                            isStreaming={false}
                            headingLevelOffset={1}
                            resolveRelativeImageAsset={(relativePath) => {
                              const parsed = decodeFileName(relativePath);
                              return Option.isSome(parsed)
                                ? {
                                    _tag: "knowledge-artifact",
                                    knowledgeId: selectedItem.id,
                                    fileName: parsed.value,
                                  }
                                : null;
                            }}
                          />
                        ) : null}

                        {selectedItem.sourceThreadIds.length > 0 ? (
                          <div className="border-t border-border/60 pt-4">
                            <h3 className="mb-2 text-xs font-medium text-muted-foreground">
                              <T>Source threads</T>
                            </h3>
                            <div className="flex flex-wrap gap-1.5">
                              {selectedItem.sourceThreadIds.map((sourceThreadId) => (
                                <SourceThreadLinkChip
                                  key={sourceThreadId}
                                  environmentId={environmentId}
                                  threadId={sourceThreadId}
                                />
                              ))}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </ScrollArea>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {environmentId !== null ? (
        <NewKnowledgeItemDialog
          open={createDialogOpen}
          environmentId={environmentId}
          defaultScope={scopeFilter === "global" ? "global" : "project"}
          defaultProjectId={selectedProjectId ?? defaultProjectId ?? null}
          projects={environmentProjects}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={(item) => {
            setCreateDialogOpen(false);
            setSelectedItemId(item.id);
            setSelectedFileName(item.artifactFiles[0]?.name ?? null);
            setIsEditing(false);
            setRefreshTick((tick) => tick + 1);
            updateSearch({ item: item.id });
          }}
        />
      ) : null}

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Delete <Var>{deleteTarget?.title ?? ""}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This permanently removes the knowledge item folder and all of its markdown files
                from this environment.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={deleting} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button variant="destructive" disabled={deleting} onClick={handleConfirmDelete}>
              {deleting ? gt`Deleting...` : gt`Delete`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SidebarInset>
  );
}

function NewKnowledgeItemDialog({
  open,
  environmentId,
  defaultScope,
  defaultProjectId,
  projects,
  onClose,
  onCreated,
}: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly defaultScope: KnowledgeScope;
  readonly defaultProjectId: ProjectId | null;
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly onClose: () => void;
  readonly onCreated: (item: KnowledgeItem) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const titleId = useId();
  const slugId = useId();
  const summaryId = useId();
  const fileNameId = useId();
  const contentId = useId();

  const [scope, setScope] = useState<KnowledgeScope>(
    defaultScope === "project" && projects.length > 0 ? "project" : "global",
  );
  const [projectId, setProjectId] = useState<ProjectId | null>(
    defaultProjectId ?? projects[0]?.id ?? null,
  );
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [summary, setSummary] = useState("");
  const [fileName, setFileName] = useState("overview.md");
  const [content, setContent] = useState("");
  const [pinned, setPinned] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const writeKnowledge = useAtomCommand(brainArtifactsEnvironment.writeKnowledge, {
    reportFailure: false,
  });

  const effectiveSlug = slugTouched ? slug.trim() : slugifyTitle(title);

  const handleSubmit = () => {
    if (submitting) return;
    const trimmedTitle = title.trim();
    const parsedSlug = decodeSlug(effectiveSlug);
    const parsedFileName = decodeFileName(fileName.trim());
    if (!trimmedTitle) {
      toastManager.add({ type: "warning", title: gt`Enter a title` });
      return;
    }
    if (Option.isNone(parsedSlug)) {
      toastManager.add({
        type: "warning",
        title: gt`Invalid slug`,
        description: gt`Use lowercase letters, numbers, hyphens, or underscores.`,
      });
      return;
    }
    if (Option.isNone(parsedFileName)) {
      toastManager.add({
        type: "warning",
        title: gt`Invalid file name`,
        description: gt`Use a plain filename such as overview.md.`,
      });
      return;
    }
    if (scope === "project" && projectId === null) {
      toastManager.add({ type: "warning", title: gt`Select a project` });
      return;
    }

    setSubmitting(true);
    void writeKnowledge({
      environmentId,
      input: {
        scope,
        ...(scope === "project" && projectId !== null ? { projectId } : {}),
        slug: parsedSlug.value,
        title: trimmedTitle,
        summary: summary.trim(),
        fileName: parsedFileName.value,
        content,
        pinned,
      },
    }).then((result) => {
      setSubmitting(false);
      if (result._tag === "Success") {
        setTitle("");
        setSlug("");
        setSlugTouched(false);
        setSummary("");
        setFileName("overview.md");
        setContent("");
        setPinned(false);
        toastManager.add({ type: "success", title: gt`Knowledge item created` });
        onCreated(result.value.item);
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not create knowledge item`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`An error occurred.`,
        });
      }
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            handleSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>New knowledge item</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Save durable conventions, architecture notes, or workflows that agents can reuse
                across threads.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label>
                    <T>Scope</T>
                  </Label>
                  <Select
                    value={scope}
                    onValueChange={(value) => {
                      if (value === "project" || value === "global") setScope(value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Knowledge scope`}>
                      <SelectValue>{scope === "project" ? gt`Project` : gt`Global`}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="project" disabled={projects.length === 0}>
                        <T>Project</T>
                      </SelectItem>
                      <SelectItem value="global">
                        <T>Global</T>
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
                {scope === "project" ? (
                  <div className="grid gap-1.5">
                    <Label>
                      <T>Project</T>
                    </Label>
                    <Select
                      value={projectId ?? ""}
                      onValueChange={(value) => {
                        if (value) setProjectId(ProjectId.make(value));
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`Project`}>
                        <SelectValue>
                          {projects.find((entry) => entry.id === projectId)?.title ??
                            gt`Select project`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {projects.map((project) => (
                          <SelectItem key={project.id} value={project.id}>
                            {project.title}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor={titleId}>
                    <T>Title</T>
                  </Label>
                  <Input
                    id={titleId}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder={gt`e.g. Release checklist`}
                    disabled={submitting}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={slugId}>
                    <T>Slug</T>
                  </Label>
                  <Input
                    id={slugId}
                    value={effectiveSlug}
                    onChange={(event) => {
                      setSlugTouched(true);
                      setSlug(event.target.value);
                    }}
                    placeholder="release-checklist"
                    spellCheck={false}
                    disabled={submitting}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor={summaryId}>
                    <T>Summary</T>
                  </Label>
                  <Input
                    id={summaryId}
                    value={summary}
                    onChange={(event) => setSummary(event.target.value)}
                    placeholder={gt`Short summary shown in agent prompts`}
                    disabled={submitting}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={fileNameId}>
                    <T>File name</T>
                  </Label>
                  <Input
                    id={fileNameId}
                    value={fileName}
                    onChange={(event) => setFileName(event.target.value)}
                    spellCheck={false}
                    disabled={submitting}
                  />
                </div>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor={contentId}>
                  <T>Markdown content</T>
                </Label>
                <Textarea
                  id={contentId}
                  rows={8}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder={gt`Write markdown notes, architecture rules, or step-by-step conventions...`}
                  disabled={submitting}
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="grid gap-0.5">
                  <span className="text-sm font-medium">
                    <T>Pin item</T>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    <T>Pinned items stay prioritized in the agent knowledge index.</T>
                  </span>
                </div>
                <Switch
                  checked={pinned}
                  onCheckedChange={(checked) => setPinned(Boolean(checked))}
                  aria-label={gt`Pin item`}
                />
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={submitting}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? gt`Creating...` : gt`Create`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
