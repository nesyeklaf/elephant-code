import { useAtomValue } from "@effect/atom-react";
import { normalizeLineBreaks, type FileContents } from "@pierre/diffs";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import type { EnvironmentId, SharedSkill, SharedSkillFile } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useBlocker } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useTheme } from "../../hooks/useTheme";
import { useDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { cn, isMacPlatform } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { sharedSkillsEnvironment } from "../../state/sharedSkills";
import { useAtomCommand } from "../../state/use-atom-command";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { useEditableAfterHighlight } from "../files/useEditableAfterHighlight";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { isSaveChord } from "../workflows/WorkflowDefinitionEditor.logic";
import { SkillAutoLoadSwitch } from "./SkillAutoLoadSwitch";
import { isSharedSkillError, useSharedSkillErrorMessage } from "./SkillDialog";

const SKILL_MD = "SKILL.md";
/** The files the auto-load switch writes; an unsaved older text of one would undo it. */
const AUTO_LOAD_FILES = [SKILL_MD, "agents/openai.yaml"];

const createEditor: EditorFactory<undefined, undefined> = (editorType, options, editStateKey) =>
  new Editor(editorType, options, editStateKey);

type FileText = NonNullable<SharedSkillFile["text"]>;

/** Unsaved text, and the version of the file it started from. */
interface Draft {
  readonly base: FileText;
  readonly text: string;
}

/** Files by folder, those next to SKILL.md first. */
function filesByFolder(files: ReadonlyArray<string>) {
  const folders = new Map<string, Array<string>>([["", []]]);
  for (const file of files) {
    const folder = file.slice(0, file.lastIndexOf("/") + 1);
    const entries = folders.get(folder) ?? [];
    entries.push(file);
    folders.set(folder, entries);
  }
  return [...folders].filter(([, entries]) => entries.length > 0);
}

/** All files of a skill: SKILL.md first, and every text file can be edited. */
export default function SkillFilesDialog({
  environmentId,
  skill: target,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly skill: SharedSkill;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const errorMessage = useSharedSkillErrorMessage();
  const canWrite = useAtomValue(sharedSkillsEnvironment.writeFile.permissionAtom(environmentId));
  const canSwitch = useAtomValue(sharedSkillsEnvironment.setAutoLoad.permissionAtom(environmentId));
  const list = useEnvironmentQuery(sharedSkillsEnvironment.list({ environmentId, input: {} }));
  const writeFile = useAtomCommand(sharedSkillsEnvironment.writeFile);
  const renameFile = useAtomCommand(sharedSkillsEnvironment.renameFile);
  const deleteFile = useAtomCommand(sharedSkillsEnvironment.deleteFile);
  const setAutoLoad = useAtomCommand(sharedSkillsEnvironment.setAutoLoad);

  const name = target.name;
  const skill = list.data?.skills.find((candidate) => candidate.name === name) ?? target;
  const hasSkillMd = skill.problem !== "missing-skill-md";
  const files = hasSkillMd ? [SKILL_MD, ...skill.files] : skill.files;

  const [path, setPath] = useState(SKILL_MD);
  const missing = path === SKILL_MD && !hasSkillMd;
  const query = useEnvironmentQuery(
    missing ? null : sharedSkillsEnvironment.readFile({ environmentId, input: { name, path } }),
  );
  // What the editor started from. It stays put when the query reads the file again.
  const [opened, setOpened] = useState<{
    readonly file: SharedSkillFile;
    readonly shown: FileContents;
  } | null>(null);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const [loads, setLoads] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [naming, setNaming] = useState<{ readonly rename: boolean; readonly value: string } | null>(
    null,
  );

  const draft = drafts.get(path);
  // A failed read still carries the data of the last one that worked.
  if (
    opened === null &&
    query.isSuccess &&
    !query.isPending &&
    query.data !== null &&
    query.data.path === path
  ) {
    setOpened({
      file: query.data,
      shown: {
        name: path,
        contents: draft?.text ?? query.data.text?.contents ?? "",
        cacheKey: `skill-file:${environmentId}:${name}:${path}:${query.data.text?.revision}:${loads}`,
      },
    });
    setLoads(loads + 1);
  }

  const setDraft = (file: string, next: Draft | null) =>
    setDrafts((current) => {
      const updated = new Map(current);
      if (next === null) updated.delete(file);
      else updated.set(file, next);
      return updated;
    });
  const open = (next: string) => {
    setNaming(null);
    setFailure(null);
    if (next === path) return;
    setOpened(null);
    setPath(next);
  };
  const reload = () => {
    setDraft(path, null);
    setFailure(null);
    setOpened(null);
    query.refresh();
  };
  const changedOnDisk = isSharedSkillError(failure) && failure.reason === "changed";
  const switchLocked = AUTO_LOAD_FILES.some((file) => drafts.has(file));
  const folder = skill.realPath ?? skill.path;

  const save = async (overwrite: boolean) => {
    if (draft === undefined || busy || !canWrite) return;
    setBusy(true);
    setFailure(null);
    const result = await writeFile({
      environmentId,
      input: {
        name,
        path,
        contents: draft.text,
        revision: draft.base.revision,
        ...(overwrite ? { overwrite } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) setFailure(squashAtomCommandFailure(result));
      return;
    }
    const saved = result.value;
    setOpened((current) => (current?.file.path === path ? { ...current, file: saved } : current));
    // Text typed while the save was out is still unsaved, now over the saved version.
    setDrafts((current) => {
      const updated = new Map(current);
      const latest = current.get(path);
      if (latest === undefined || latest.text === draft.text || saved.text === undefined) {
        updated.delete(path);
      } else {
        updated.set(path, { base: saved.text, text: latest.text });
      }
      return updated;
    });
  };

  const submitName = async () => {
    const value = naming?.value.trim() ?? "";
    if (naming === null || value === "" || busy) return;
    if (naming.rename && value === path) return setNaming(null);
    setBusy(true);
    setFailure(null);
    const result = naming.rename
      ? await renameFile({ environmentId, input: { name, path, newPath: value } })
      : await writeFile({ environmentId, input: { name, path: value, contents: "" } });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) setFailure(squashAtomCommandFailure(result));
      return;
    }
    if (naming.rename && draft !== undefined) {
      setDraft(path, null);
      setDraft(value, draft);
    }
    open(value);
  };

  const createSkillMd = async () => {
    setBusy(true);
    setFailure(null);
    const description = gt`What the skill does and when an agent should use it`;
    const result = await writeFile({
      environmentId,
      input: {
        name,
        path: SKILL_MD,
        contents: `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n`,
      },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setFailure(squashAtomCommandFailure(result));
    }
  };

  const confirm = (message: string) =>
    requestConfirmDialog(message, { variant: "destructive" }) ?? Promise.resolve(false);

  const removeFile = async () => {
    const file = path;
    if (!(await confirm(gt`Delete ${{ file }} from ${{ folder }} for good?`))) return;
    setBusy(true);
    setFailure(null);
    const result = await deleteFile({ environmentId, input: { name, path: file } });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) setFailure(squashAtomCommandFailure(result));
      return;
    }
    setDraft(file, null);
    open(SKILL_MD);
  };

  const switchAutoLoad = async (autoLoad: boolean) => {
    setBusy(true);
    setFailure(null);
    const result = await setAutoLoad({ environmentId, input: { name, autoLoad } });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setFailure(squashAtomCommandFailure(result));
    }
    if (AUTO_LOAD_FILES.includes(path)) {
      setOpened(null);
      query.refresh();
    }
  };

  const confirmLeave = async () =>
    drafts.size === 0 || (await confirm(gt`Close without saving? Your unsaved changes are lost.`));
  useBlocker({
    shouldBlockFn: async () => !(await confirmLeave()),
    enableBeforeUnload: () => drafts.size > 0,
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!isSaveChord(event, isMacPlatform(navigator.platform))) return;
    event.preventDefault();
    // Only the button overwrites a file that changed on disk.
    if (!event.repeat && !changedOnDisk) void save(false);
  };

  const fileText = opened?.file.text;
  const loadFailure = opened === null && !missing ? query.failure : null;
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(next, details) => {
        if (next) return;
        details.cancel();
        void confirmLeave().then((leave) => {
          if (leave) onClose();
        });
      }}
    >
      <DialogPopup className="h-[min(48rem,90dvh)] max-w-5xl" onKeyDown={onKeyDown}>
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span className="min-w-0 break-all font-mono text-xs text-muted-foreground">
              {folder}
            </span>
            <SkillAutoLoadSwitch
              skill={skill}
              disabled={!canSwitch || busy || switchLocked}
              onChange={(autoLoad) => void switchAutoLoad(autoLoad)}
            />
          </div>
        </DialogHeader>
        {canWrite && (skill.source || skill.realPath) ? (
          <div className="px-6 pb-3">
            <Alert variant="warning" size="compact">
              <AlertDescription>
                {skill.source ? (
                  <T>
                    Installed from <Var>{skill.source.name}</Var>. An update from there can
                    overwrite your changes.
                  </T>
                ) : (
                  <T>This skill is a link. Your changes are made in the folder above.</T>
                )}
              </AlertDescription>
            </Alert>
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col border-t sm:flex-row">
          <nav
            aria-label={gt`Files in this skill`}
            className="flex max-h-40 shrink-0 flex-col gap-1 overflow-y-auto border-b p-2 sm:max-h-none sm:w-56 sm:border-r sm:border-b-0"
          >
            {filesByFolder(files).map(([parent, entries]) => (
              <div key={parent}>
                {parent === "" ? null : (
                  <p className="truncate px-2 pt-1.5 pb-0.5 font-mono text-xs text-muted-foreground">
                    {parent}
                  </p>
                )}
                {entries.map((file) => (
                  <button
                    key={file}
                    type="button"
                    aria-current={file === path}
                    disabled={busy}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-1 text-start font-mono text-xs hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      parent !== "" && "ps-4",
                      file === path && "bg-accent",
                    )}
                    onClick={() => open(file)}
                  >
                    <span className="min-w-0 flex-1 truncate">{file.slice(parent.length)}</span>
                    {drafts.has(file) ? (
                      <span
                        role="img"
                        aria-label={gt`Unsaved changes`}
                        className="size-1.5 shrink-0 rounded-full bg-primary"
                      />
                    ) : null}
                  </button>
                ))}
              </div>
            ))}
            {skill.filesTruncated ? (
              <p className="px-2 text-xs text-muted-foreground">
                <T>There are more files than shown here.</T>
              </p>
            ) : null}
            {canWrite ? (
              <Button
                size="xs"
                variant="ghost"
                className="self-start"
                disabled={busy}
                onClick={() => {
                  setFailure(null);
                  setNaming({ rename: false, value: "" });
                }}
              >
                <PlusIcon aria-hidden="true" />
                <T>New file</T>
              </Button>
            ) : null}
          </nav>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {naming === null ? (
              <div className="flex min-h-10 shrink-0 items-center gap-2 border-b px-3 py-1">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{path}</span>
                {canWrite && path !== SKILL_MD ? (
                  <>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setFailure(null);
                        setNaming({ rename: true, value: path });
                      }}
                    >
                      <T>Rename</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void removeFile()}
                    >
                      <T>Delete</T>
                    </Button>
                  </>
                ) : null}
              </div>
            ) : (
              <form
                className="flex min-h-10 shrink-0 items-center gap-2 border-b px-3 py-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitName();
                }}
              >
                <Input
                  autoFocus
                  size="sm"
                  aria-label={gt`File path in this skill`}
                  placeholder="scripts/check.sh"
                  value={naming.value}
                  onChange={(event) => setNaming({ ...naming, value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.stopPropagation();
                    setFailure(null);
                    setNaming(null);
                  }}
                />
                <Button
                  size="sm"
                  type="submit"
                  variant="outline"
                  disabled={busy || naming.value.trim() === ""}
                >
                  {naming.rename ? <T>Rename</T> : <T>Create file</T>}
                </Button>
              </form>
            )}
            {failure === null && loadFailure === null ? null : (
              <p
                role="alert"
                className="shrink-0 border-b px-3 py-2 text-xs text-destructive-foreground"
              >
                {changedOnDisk ? (
                  <T>
                    This file changed on disk since you opened it. Overwrite it with your text, or
                    reload the file and lose your text.
                  </T>
                ) : (
                  errorMessage(failure ?? loadFailure)
                )}
              </p>
            )}
            {missing ? (
              <div className="space-y-3 p-4 text-sm">
                <p>
                  <T>This folder has no SKILL.md.</T>
                </p>
                {canWrite ? (
                  <Button size="sm" disabled={busy} onClick={() => void createSkillMd()}>
                    <T>Create SKILL.md</T>
                  </Button>
                ) : null}
              </div>
            ) : opened === null ? (
              loadFailure === null ? (
                <div className="p-4">
                  <Spinner />
                </div>
              ) : null
            ) : fileText === undefined ? (
              <p className="p-4 text-sm text-muted-foreground">
                <T>This file can&apos;t be edited here. It isn&apos;t text or is over 1 MB.</T>
              </p>
            ) : (
              <DiffWorkerPoolProvider>
                <FileEditor
                  key={opened.shown.cacheKey}
                  shown={opened.shown}
                  canEdit={canWrite}
                  onChange={(text) => {
                    const base = drafts.get(path)?.base ?? fileText;
                    const same = normalizeLineBreaks(text) === normalizeLineBreaks(base.contents);
                    setDraft(path, same ? null : { base, text });
                  }}
                />
              </DiffWorkerPoolProvider>
            )}
          </div>
        </div>
        <DialogFooter>
          {switchLocked && canSwitch && skill.enabled && skill.autoLoad ? (
            <p className="self-center text-xs text-muted-foreground sm:me-auto">
              <T>Save SKILL.md and agents/openai.yaml before you change auto-load.</T>
            </p>
          ) : null}
          <DialogClose render={<Button variant="outline" size="sm" />}>
            <T>Close</T>
          </DialogClose>
          {changedOnDisk ? (
            <Button variant="outline" size="sm" onClick={reload}>
              <T>Reload file</T>
            </Button>
          ) : null}
          {canWrite ? (
            <Button
              size="sm"
              variant={changedOnDisk ? "destructive" : "default"}
              disabled={busy || draft === undefined}
              onClick={() => void save(changedOnDisk)}
            >
              {changedOnDisk ? <T>Overwrite</T> : <T>Save changes</T>}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function FileEditor({
  shown,
  canEdit,
  onChange,
}: {
  readonly shown: FileContents;
  readonly canEdit: boolean;
  readonly onChange: (text: string) => void;
}) {
  const { resolvedTheme } = useTheme();
  const theme = useDiffThemeName(resolvedTheme);
  const { ready, onPostRender } = useEditableAfterHighlight(shown);
  return (
    <EditProvider createEditor={createEditor}>
      <Virtualizer
        className="min-h-0 flex-1 overflow-auto"
        config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
      >
        <File
          file={shown}
          edit={ready && canEdit}
          onEditChange={({ file }) => onChange(file.contents)}
          options={{
            disableFileHeader: true,
            overflow: "wrap",
            theme,
            preferredHighlighter: PREFERRED_HIGHLIGHTER,
            themeType: resolvedTheme,
            onPostRender: (_container, instance, phase) => onPostRender(instance.file, phase),
          }}
          className="min-h-full"
        />
      </Virtualizer>
    </EditProvider>
  );
}
