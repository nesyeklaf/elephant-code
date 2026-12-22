import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  MAX_SAVED_PROMPT_BODY_CHARS,
  MAX_SAVED_PROMPT_DESCRIPTION_CHARS,
  MAX_SAVED_PROMPT_NAME_CHARS,
  MAX_SAVED_PROMPT_TITLE_CHARS,
  MAX_SAVED_PROMPTS,
  SavedPromptName,
  slugifySavedPromptName,
  type EnvironmentId,
  type SavedPromptEntry,
} from "@t3tools/contracts";
import {
  buildSavedPromptDeletePatch,
  buildSavedPromptSavePatch,
  savedPromptEntries,
  searchSavedPrompts,
  validateSavedPromptDraft,
  type SavedPromptValidationError,
} from "@t3tools/client-runtime/saved-prompts";
import { useAtomValue } from "@effect/atom-react";
import { useLocation } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  BoxIcon,
  CopyIcon,
  MessageSquareTextIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { useManagedPolicy } from "../../state/managedPolicy";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { SkillDialog, type SharedSkillDraft } from "./SkillDialog";

interface PromptEditorState {
  readonly mode: "create" | "edit" | "view";
  readonly previousName: SavedPromptName | null;
  readonly name: string;
  readonly nameTouched: boolean;
  readonly dirty: boolean;
  readonly title: string;
  readonly description: string;
  readonly body: string;
}

function nextDuplicateName(base: string, existing: Readonly<Record<string, unknown>>): string {
  const stem = `${base}-copy`.slice(0, MAX_SAVED_PROMPT_NAME_CHARS);
  if (!Object.hasOwn(existing, stem)) return stem;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base.slice(0, MAX_SAVED_PROMPT_NAME_CHARS - String(suffix).length - 6)}-copy-${suffix}`;
    if (!Object.hasOwn(existing, candidate)) return candidate;
  }
  return stem;
}

/** A saved prompt as a new skill. Skill names take no underscores. */
function skillDraft(entry: SavedPromptEntry): SharedSkillDraft {
  return {
    name: entry.name.split(/[_-]+/).filter(Boolean).join("-"),
    description: entry.description ?? "",
    instructions: entry.body,
  };
}

export function PromptsSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection
          id="saved-prompts"
          title={gt`Prompts`}
          description={gt`Connect to an environment to create and manage reusable prompts invoked with $prompt:<name>.`}
        >
          <p className="py-3 text-sm text-secondary-label">
            <T>No environment connected.</T>
          </p>
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <PromptsEnvironmentSection
      key={environment.environmentId}
      environmentId={environment.environmentId}
    />
  );
}

function PromptsEnvironmentSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const hash = useLocation({ select: (location) => location.hash });
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const lockedByPolicy = isManagedSettingPath(managedPolicy, "savedPrompts");
  const canEdit = canWriteSettings && !lockedByPolicy;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const skillsSupported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.sharedSkills === true,
  );
  const [newSkill, setNewSkill] = useState<SharedSkillDraft | null>(null);

  const savedPromptsMap = settings?.savedPrompts ?? {};
  const allPrompts = savedPromptEntries(savedPromptsMap);
  const [searchQuery, setSearchQuery] = useState("");
  const visiblePrompts = searchSavedPrompts(allPrompts, searchQuery);
  const [editor, setEditor] = useState<PromptEditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<SavedPromptEntry | null>(null);
  const [handledHash, setHandledHash] = useState<string | null>(null);

  const hashPromptName = hash.startsWith("prompt-") ? hash.slice("prompt-".length) : null;
  if (hashPromptName && hashPromptName !== handledHash) {
    const target = allPrompts.find((entry) => entry.name === hashPromptName);
    if (target) {
      setHandledHash(hashPromptName);
      setEditor({
        mode: canEdit ? "edit" : "view",
        previousName: target.name,
        name: target.name,
        nameTouched: true,
        dirty: false,
        title: target.title,
        description: target.description ?? "",
        body: target.body,
      });
    }
  }

  const validationErrorMessage = (error: SavedPromptValidationError): string => {
    switch (error) {
      case "name_required":
        return gt`Enter a prompt name (used in $prompt:<name>).`;
      case "name_invalid":
        return gt`Use lowercase letters, digits, hyphens, or underscores, starting with a letter or digit.`;
      case "name_duplicate":
        return gt`A saved prompt with this name already exists.`;
      case "title_required":
        return gt`Enter a title for this prompt.`;
      case "title_too_long":
        return gt`Title must be at most ${{ max: MAX_SAVED_PROMPT_TITLE_CHARS }} characters.`;
      case "description_too_long":
        return gt`Description must be at most ${{ max: MAX_SAVED_PROMPT_DESCRIPTION_CHARS }} characters.`;
      case "body_required":
        return gt`Enter the prompt instructions.`;
      case "body_too_long":
        return gt`Prompt body must be at most ${{ max: MAX_SAVED_PROMPT_BODY_CHARS }} characters.`;
      case "limit_reached":
        return gt`You can save at most ${{ max: MAX_SAVED_PROMPTS }} prompts per environment.`;
    }
  };

  const editorValidationError =
    editor && editor.mode !== "view"
      ? validateSavedPromptDraft({
          previousName: editor.previousName,
          name: editor.name,
          title: editor.title,
          description: editor.description,
          body: editor.body,
          existing: savedPromptsMap,
        })
      : null;

  const openCreateDialog = () => {
    setEditor({
      mode: "create",
      previousName: null,
      name: "",
      nameTouched: false,
      dirty: false,
      title: "",
      description: "",
      body: "",
    });
  };

  const openEditDialog = (entry: SavedPromptEntry) => {
    setEditor({
      mode: canEdit ? "edit" : "view",
      previousName: entry.name,
      name: entry.name,
      nameTouched: true,
      dirty: false,
      title: entry.title,
      description: entry.description ?? "",
      body: entry.body,
    });
  };

  const openDuplicateDialog = (entry: SavedPromptEntry) => {
    const duplicateName = nextDuplicateName(entry.name, savedPromptsMap);
    setEditor({
      mode: "create",
      previousName: null,
      name: duplicateName,
      nameTouched: true,
      dirty: true,
      title: gt`${{ title: entry.title }} (copy)`,
      description: entry.description ?? "",
      body: entry.body,
    });
  };

  const handleSave = async () => {
    if (!editor || editor.mode === "view" || !canEdit || editorValidationError !== null) return;
    setSaving(true);
    try {
      const patch = buildSavedPromptSavePatch({
        previousName: editor.previousName,
        name: SavedPromptName.make(editor.name.trim()),
        title: editor.title,
        description: editor.description,
        body: editor.body,
        updatedAt: new Date().toISOString(),
      });
      const result = await updateSettings({ environmentId, input: { patch } });
      if (result._tag === "Success") {
        setEditor(null);
      } else {
        toastManager.add({
          type: "error",
          title: gt`Could not save prompt`,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (entry: SavedPromptEntry) => {
    if (!canEdit) return;
    const result = await updateSettings({
      environmentId,
      input: { patch: buildSavedPromptDeletePatch(entry.name) },
    });
    if (result._tag === "Success") {
      setDeleting(null);
      if (editor?.previousName === entry.name) setEditor(null);
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not delete prompt`,
      });
    }
  };

  const limitReached = allPrompts.length >= MAX_SAVED_PROMPTS;

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="saved-prompts"
        title={gt`Prompts`}
        description={gt`Save reusable prompts for this environment. Invoke them in chat with $prompt:<name> or insert them inline with :<name>.`}
      >
        <div className="space-y-3 px-4 py-3.5">
          {!canEdit ? (
            <p className="text-xs text-secondary-label">
              {lockedByPolicy ? (
                <T>Saved prompts are managed by your organization policy and are read-only.</T>
              ) : (
                <T>You have read-only access to this environment&apos;s settings.</T>
              )}
            </p>
          ) : null}

          {allPrompts.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex min-w-48 flex-1 items-center gap-2">
                <SearchIcon aria-hidden="true" className="size-3.5 shrink-0 text-secondary-label" />
                <Input
                  size="sm"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={gt`Search prompts...`}
                  aria-label={gt`Search saved prompts`}
                />
              </div>
              <span className="shrink-0 text-xs text-secondary-label tabular-nums">
                {`${allPrompts.length} / ${MAX_SAVED_PROMPTS}`}
              </span>
              {canEdit ? (
                <Button size="sm" disabled={limitReached} onClick={openCreateDialog}>
                  <PlusIcon aria-hidden="true" className="size-3.5" />
                  <T>New prompt</T>
                </Button>
              ) : null}
            </div>
          ) : null}

          {allPrompts.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center">
              <MessageSquareTextIcon
                aria-hidden="true"
                className="mx-auto mb-2 size-5 text-(--context-chip-prompt)"
              />
              <p className="text-sm font-medium">
                <T>No saved prompts yet</T>
              </p>
              <p className="mt-1 text-xs text-secondary-label">
                <T>
                  Create a prompt to prototype reusable instructions and run them in chat with
                  $prompt:&lt;name&gt;.
                </T>
              </p>
              {canEdit ? (
                <Button className="mt-3" size="sm" variant="outline" onClick={openCreateDialog}>
                  <PlusIcon aria-hidden="true" className="size-3.5" />
                  <T>Create your first prompt</T>
                </Button>
              ) : null}
            </div>
          ) : visiblePrompts.length === 0 ? (
            <p className="py-4 text-center text-xs text-secondary-label">
              <T>No prompts match your search.</T>
            </p>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border">
              {visiblePrompts.map((entry) => (
                <div
                  key={entry.name}
                  id={`prompt-${entry.name}`}
                  className="flex items-start justify-between gap-3 px-3.5 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <MessageSquareTextIcon
                        aria-hidden="true"
                        className="size-4 shrink-0 text-(--context-chip-prompt)"
                      />
                      <span className="truncate text-sm font-medium">{entry.title}</span>
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-secondary-label">
                        {`$prompt:${entry.name}`}
                      </code>
                    </div>
                    {entry.description ? (
                      <p className="text-xs text-secondary-label">{entry.description}</p>
                    ) : null}
                    <p className="line-clamp-2 whitespace-pre-wrap font-mono text-xs text-muted-foreground">
                      {entry.body}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={
                        canEdit
                          ? gt`Edit ${{ name: entry.title }}`
                          : gt`View ${{ name: entry.title }}`
                      }
                      onClick={() => openEditDialog(entry)}
                    >
                      <PencilIcon aria-hidden="true" className="size-3.5" />
                    </Button>
                    {skillsSupported && canWriteSettings ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Save ${{ name: entry.title }} as a skill`}
                        title={gt`Save as skill`}
                        onClick={() => setNewSkill(skillDraft(entry))}
                      >
                        <BoxIcon aria-hidden="true" className="size-3.5" />
                      </Button>
                    ) : null}
                    {canEdit ? (
                      <>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={limitReached}
                          aria-label={gt`Duplicate ${{ name: entry.title }}`}
                          onClick={() => openDuplicateDialog(entry)}
                        >
                          <CopyIcon aria-hidden="true" className="size-3.5" />
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Delete ${{ name: entry.title }}`}
                          onClick={() => setDeleting(entry)}
                        >
                          <Trash2Icon aria-hidden="true" className="size-3.5" />
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </SettingsSection>

      <Dialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
      >
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {editor?.mode === "create" ? (
                <T>New prompt</T>
              ) : editor?.mode === "view" ? (
                <T>Saved prompt</T>
              ) : (
                <T>Edit prompt</T>
              )}
            </DialogTitle>
            <DialogDescription>
              <T>
                Invoke this prompt in chat with $prompt:&lt;name&gt;, or type :&lt;name&gt; to
                insert its text directly into the composer.
              </T>
            </DialogDescription>
          </DialogHeader>
          {editor ? (
            <DialogPanel>
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="saved-prompt-title" className="text-xs font-medium">
                    <T>Title</T>
                  </label>
                  <Input
                    id="saved-prompt-title"
                    value={editor.title}
                    readOnly={editor.mode === "view"}
                    maxLength={MAX_SAVED_PROMPT_TITLE_CHARS}
                    placeholder={gt`e.g. PR Review Checklist`}
                    onChange={(event) => {
                      const nextTitle = event.target.value;
                      setEditor((current) =>
                        current
                          ? {
                              ...current,
                              dirty: true,
                              title: nextTitle,
                              name: current.nameTouched
                                ? current.name
                                : slugifySavedPromptName(nextTitle),
                            }
                          : null,
                      );
                    }}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="saved-prompt-name" className="text-xs font-medium">
                    <T>Invocation name</T>
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 font-mono text-xs text-secondary-label">
                      $prompt:
                    </span>
                    <Input
                      id="saved-prompt-name"
                      value={editor.name}
                      readOnly={editor.mode === "view"}
                      maxLength={MAX_SAVED_PROMPT_NAME_CHARS}
                      placeholder={gt`pr-review`}
                      onChange={(event) => {
                        const nextName = event.target.value;
                        setEditor((current) =>
                          current
                            ? { ...current, dirty: true, name: nextName, nameTouched: true }
                            : null,
                        );
                      }}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="saved-prompt-description" className="text-xs font-medium">
                    <T>Description (optional)</T>
                  </label>
                  <Input
                    id="saved-prompt-description"
                    value={editor.description}
                    readOnly={editor.mode === "view"}
                    maxLength={MAX_SAVED_PROMPT_DESCRIPTION_CHARS}
                    placeholder={gt`Short summary shown in the $ menu`}
                    onChange={(event) => {
                      const nextDescription = event.target.value;
                      setEditor((current) =>
                        current ? { ...current, description: nextDescription } : null,
                      );
                    }}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="saved-prompt-body" className="text-xs font-medium">
                      <T>Prompt instructions</T>
                    </label>
                    <span className="text-xs text-secondary-label tabular-nums">
                      {`${editor.body.length.toLocaleString()} / ${MAX_SAVED_PROMPT_BODY_CHARS.toLocaleString()}`}
                    </span>
                  </div>
                  <Textarea
                    id="saved-prompt-body"
                    rows={10}
                    value={editor.body}
                    readOnly={editor.mode === "view"}
                    placeholder={gt`Write the instructions the agent should follow when this prompt is invoked...`}
                    onChange={(event) => {
                      const nextBody = event.target.value;
                      setEditor((current) =>
                        current ? { ...current, dirty: true, body: nextBody } : null,
                      );
                    }}
                  />
                </div>

                {editorValidationError && (editor.dirty || editor.mode === "edit") ? (
                  <p className="text-xs text-destructive-foreground" role="alert">
                    {validationErrorMessage(editorValidationError)}
                  </p>
                ) : null}
              </div>
            </DialogPanel>
          ) : null}
          <DialogFooter>
            <DialogClose render={<Button variant="outline" size="sm" />}>
              {editor?.mode === "view" ? <T>Close</T> : <T>Cancel</T>}
            </DialogClose>
            {editor && editor.mode !== "view" ? (
              <Button
                size="sm"
                disabled={saving || editorValidationError !== null}
                onClick={() => {
                  void handleSave();
                }}
              >
                {editor.mode === "create" ? <T>Create prompt</T> : <T>Save changes</T>}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {newSkill ? (
        <SkillDialog
          environmentId={environmentId}
          target={{ draft: newSkill }}
          canEdit
          onClose={() => setNewSkill(null)}
        />
      ) : null}

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Delete saved prompt?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleting ? (
                <T>
                  Delete &ldquo;<Var>{deleting.title}</Var>&rdquo; ($prompt:
                  <Var>{deleting.name}</Var>)? Existing threads stay readable, but future sends will
                  no longer expand this prompt.
                </T>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            {deleting ? (
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  void handleDelete(deleting);
                }}
              >
                <T>Delete</T>
              </Button>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsPageContainer>
  );
}
