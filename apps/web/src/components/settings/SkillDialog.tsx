import {
  isValidSharedSkillName,
  SHARED_SKILL_DESCRIPTION_MAX_LENGTH,
  SHARED_SKILL_NAME_MAX_LENGTH,
  SharedSkillError,
  type EnvironmentId,
  type SharedSkill,
  type SharedSkillContent,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { sharedSkillsEnvironment } from "../../state/sharedSkills";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

export const isSharedSkillError = Schema.is(SharedSkillError);

export interface SharedSkillDraft {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}

/** A new skill, possibly prefilled, or the instructions of an existing one. */
export type SkillDialogTarget =
  | { readonly draft: SharedSkillDraft }
  | { readonly skill: SharedSkill };

/** The server's errors are English; say them in the user's language. */
export function useSharedSkillErrorMessage(): (error: unknown) => string {
  const gt = useGT();
  return (error) => {
    if (!isSharedSkillError(error)) return gt`The environment didn't answer. Try again.`;
    switch (error.reason) {
      case "invalid-name":
        return gt`This is not a valid skill name.`;
      case "invalid-input":
        return gt`A skill needs a description and instructions.`;
      case "not-found":
        return gt`This skill no longer exists.`;
      case "already-exists":
        return gt`A skill with this name already exists.`;
      case "conflict":
        return gt`Nothing was changed. These are in the way: ${{ paths: (error.paths ?? []).join(", ") }}`;
      case "changed":
        return gt`SKILL.md changed on disk since you opened it.`;
      case "invalid-path":
        return gt`This path can't be used: ${{ path: (error.paths ?? []).join(", ") }}`;
      case "file-not-found":
        return gt`This file no longer exists.`;
      case "file-exists":
        return gt`A file with this name already exists.`;
      case "file-too-large":
        return gt`This file is too large to save. The limit is 1 MB.`;
      case "invalid-skill-md":
        return gt`SKILL.md needs a valid header with a description. Nothing was saved.`;
      case "auto-load-partial":
        return gt`Changed for every agent except Codex. ${{ path: (error.paths ?? []).join(", ") }} could not be saved.`;
      case "failed":
        return error.detail ?? gt`The change failed.`;
    }
  };
}

export function SkillDialog({
  environmentId,
  target,
  canEdit,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: SkillDialogTarget;
  readonly canEdit: boolean;
  readonly onClose: () => void;
}) {
  const [edited, setEdited] = useState(false);
  return (
    // A click beside the dialog or a stray Escape must not throw away typed text.
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open, details) => {
        if (open) return;
        if (edited && details.reason === "escape-key") details.cancel();
        else onClose();
      }}
    >
      <DialogPopup className="max-w-2xl" onInput={() => setEdited(true)}>
        <DialogHeader>
          <DialogTitle>
            {"draft" in target ? <T>New skill</T> : canEdit ? <T>Edit skill</T> : <T>Skill</T>}
          </DialogTitle>
        </DialogHeader>
        {"draft" in target ? (
          <CreateForm environmentId={environmentId} draft={target.draft} onClose={onClose} />
        ) : (
          <EditSkill
            environmentId={environmentId}
            skill={target.skill}
            canEdit={canEdit}
            onClose={onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function CreateForm({
  environmentId,
  draft,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly draft: SharedSkillDraft;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const errorMessage = useSharedSkillErrorMessage();
  const list = useEnvironmentQuery(sharedSkillsEnvironment.list({ environmentId, input: {} }));
  const create = useAtomCommand(sharedSkillsEnvironment.create);
  const [name, setName] = useState(draft.name);
  const [description, setDescription] = useState(draft.description);
  const [instructions, setInstructions] = useState(draft.instructions);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const nameError =
    name === ""
      ? null
      : !isValidSharedSkillName(name)
        ? gt`Use lowercase letters, digits and single hyphens, up to ${{ max: SHARED_SKILL_NAME_MAX_LENGTH }} characters.`
        : // Our own save puts the name in the list before the dialog closes.
          !saving && list.data?.skills.some((skill) => skill.name === name)
          ? gt`A skill with this name already exists.`
          : null;
  const complete = name !== "" && description.trim() !== "" && instructions.trim() !== "";

  const save = async () => {
    setSaving(true);
    setFailure(null);
    const result = await create({ environmentId, input: { name, description, instructions } });
    setSaving(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Skill created` });
      onClose();
    } else if (!isAtomCommandInterrupted(result)) {
      setFailure(errorMessage(squashAtomCommandFailure(result)));
    }
  };

  return (
    <>
      <DialogPanel>
        <div className="space-y-4">
          <Field label={<T>Name</T>}>
            <Input
              value={name}
              placeholder={gt`pr-review`}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label={<T>Description</T>}>
            <Textarea
              rows={2}
              value={description}
              maxLength={SHARED_SKILL_DESCRIPTION_MAX_LENGTH}
              placeholder={gt`What the skill does and when an agent should use it`}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Field>
          <Field label={<T>Instructions</T>}>
            <Textarea
              rows={12}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </Field>
          <FormError>{nameError ?? failure}</FormError>
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" size="sm" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          size="sm"
          disabled={saving || !complete || nameError !== null}
          onClick={() => void save()}
        >
          <T>Create skill</T>
        </Button>
      </DialogFooter>
    </>
  );
}

function EditSkill({
  environmentId,
  skill,
  canEdit,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly skill: SharedSkill;
  readonly canEdit: boolean;
  readonly onClose: () => void;
}) {
  const errorMessage = useSharedSkillErrorMessage();
  const query = useEnvironmentQuery(
    sharedSkillsEnvironment.read({ environmentId, input: { name: skill.name } }),
  );
  // The text being edited stays put when the query reads the file again.
  const [opened, setOpened] = useState<SharedSkillContent | null>(null);
  if (opened === null && query.data !== null && !query.isPending) setOpened(query.data);

  if (opened === null) {
    return (
      <DialogPanel>
        {query.failure === null ? (
          <Spinner />
        ) : (
          <FormError>{errorMessage(query.failure)}</FormError>
        )}
      </DialogPanel>
    );
  }
  return (
    <EditForm
      environmentId={environmentId}
      skill={skill}
      content={opened}
      canEdit={canEdit}
      onReload={() => {
        setOpened(null);
        query.refresh();
      }}
      onClose={onClose}
    />
  );
}

function EditForm({
  environmentId,
  skill,
  content,
  canEdit,
  onReload,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly skill: SharedSkill;
  readonly content: SharedSkillContent;
  readonly canEdit: boolean;
  readonly onReload: () => void;
  readonly onClose: () => void;
}) {
  const errorMessage = useSharedSkillErrorMessage();
  const saveSkill = useAtomCommand(sharedSkillsEnvironment.save);
  const [instructions, setInstructions] = useState(content.instructions);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const changedOnDisk = isSharedSkillError(failure) && failure.reason === "changed";

  const save = async () => {
    setSaving(true);
    setFailure(null);
    const result = await saveSkill({
      environmentId,
      input: {
        name: skill.name,
        instructions,
        revision: content.revision,
        ...(changedOnDisk ? { overwrite: true } : {}),
      },
    });
    setSaving(false);
    if (result._tag === "Success") onClose();
    else if (!isAtomCommandInterrupted(result)) setFailure(squashAtomCommandFailure(result));
  };

  return (
    <>
      <DialogPanel>
        <div className="space-y-4">
          {content.source && canEdit ? (
            <Alert variant="warning" size="compact">
              <AlertDescription>
                <T>
                  Installed from <Var>{content.source.name}</Var>. An update from there can
                  overwrite your changes.
                </T>
              </AlertDescription>
            </Alert>
          ) : null}
          <Field label={<T>Name</T>}>
            <Input value={content.name} readOnly />
          </Field>
          <Field label={<T>Description</T>}>
            <Textarea rows={2} value={content.description ?? ""} readOnly />
          </Field>
          <Field label={<T>Instructions</T>}>
            <Textarea
              rows={12}
              value={instructions}
              readOnly={!canEdit}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </Field>
          {skill.files.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-medium">
                <T>Other files in this skill</T>
              </p>
              <ul className="max-h-24 overflow-y-auto font-mono text-xs text-muted-foreground">
                {skill.files.map((file) => (
                  <li key={file}>{file}</li>
                ))}
                {skill.filesTruncated ? <li>…</li> : null}
              </ul>
            </div>
          ) : null}
          <FormError>
            {failure === null ? null : changedOnDisk ? (
              <T>
                SKILL.md changed on disk since you opened it. Overwrite it with your text, or reload
                the file and lose your text.
              </T>
            ) : (
              errorMessage(failure)
            )}
          </FormError>
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" size="sm" />}>
          {canEdit ? <T>Cancel</T> : <T>Close</T>}
        </DialogClose>
        {changedOnDisk ? (
          <Button variant="outline" size="sm" onClick={onReload}>
            <T>Reload file</T>
          </Button>
        ) : null}
        {canEdit ? (
          <Button
            size="sm"
            variant={changedOnDisk ? "destructive" : "default"}
            disabled={saving || instructions.trim() === ""}
            onClick={() => void save()}
          >
            {changedOnDisk ? <T>Overwrite</T> : <T>Save changes</T>}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}

function Field({ label, children }: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium">{label}</span>
      {children}
    </label>
  );
}

function FormError({ children }: { readonly children: ReactNode }) {
  return children === null ? null : (
    <p className="text-xs text-destructive-foreground" role="alert">
      {children}
    </p>
  );
}
