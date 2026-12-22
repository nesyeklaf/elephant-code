import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type SharedSkill,
  type SharedSkillAgentPath,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { searchSharedSkills } from "@t3tools/client-runtime/state/shared-skills";
import { part, plural, T, useGT, Var } from "gt-react";
import { EyeIcon, PencilIcon, PlusIcon, RefreshCwIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { sharedSkillsEnvironment } from "../../state/sharedSkills";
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
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { SkillAutoLoadSwitch } from "./SkillAutoLoadSwitch";
import { SkillDialog, useSharedSkillErrorMessage, type SkillDialogTarget } from "./SkillDialog";

const SkillFilesDialog = lazy(() => import("./SkillFilesDialog"));

const agentNames = (paths: ReadonlyArray<SharedSkillAgentPath>) =>
  [...new Set(paths.map(({ driver }) => PROVIDER_DISPLAY_NAMES[driver] ?? driver))].join(", ");

export function SkillsSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  const capabilities = environment?.serverConfig?.environment.capabilities;
  const supported = capabilities?.sharedSkills === true;
  return (
    <SettingsPageContainer>
      {environment && supported ? (
        <Skills
          key={environment.environmentId}
          environmentId={environment.environmentId}
          supportsFiles={capabilities.sharedSkillFiles === true}
        />
      ) : (
        <SettingsSection id="shared-skills" title={gt`Skills`}>
          <SettingsRow
            title={
              environment ? (
                <T>
                  Update T3 Code on <Var>{environment.label}</Var> to manage its skills here.
                </T>
              ) : (
                <T>No environment connected.</T>
              )
            }
          />
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

function Skills({
  environmentId,
  supportsFiles,
}: {
  readonly environmentId: EnvironmentId;
  /** Older servers only edit the instructions, and send no auto-load state. */
  readonly supportsFiles: boolean;
}) {
  const gt = useGT();
  const errorMessage = useSharedSkillErrorMessage();
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canWriteFiles = useAtomValue(
    sharedSkillsEnvironment.writeFile.permissionAtom(environmentId),
  );
  // Who may change settings but not files edits the instructions alone, as on older servers.
  const opensFiles = supportsFiles && canReadFiles && (canWriteFiles || !canEdit);
  const list = useEnvironmentQuery(sharedSkillsEnvironment.list({ environmentId, input: {} }));
  const setEnabled = useAtomCommand(sharedSkillsEnvironment.setEnabled);
  const setAutoLoad = useAtomCommand(sharedSkillsEnvironment.setAutoLoad);
  const repairLinks = useAtomCommand(sharedSkillsEnvironment.repairLinks);
  const deleteSkill = useAtomCommand(sharedSkillsEnvironment.delete);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<SkillDialogTarget | null>(null);
  const [deleting, setDeleting] = useState<SharedSkill | null>(null);

  const report = async (title: string, command: Promise<AtomCommandResult<unknown, unknown>>) => {
    const result = await command;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title,
        description: errorMessage(squashAtomCommandFailure(result)),
      });
    }
  };

  const skills = list.data?.skills ?? [];
  const shown = searchSharedSkills(skills, query);
  const unlinked = skills.filter((skill) => skill.missingLinks.length > 0);
  const unreadable = list.data?.unreadableDirectories ?? [];

  return (
    <>
      <SettingsSection
        id="shared-skills"
        title={gt`Skills`}
        description={
          <>
            <T>Shared by your agents. Running sessions keep their skills until they restart.</T>
            {supportsFiles ? (
              <>
                {" "}
                <T>With auto-load off, agents use a skill only when you call it with $name.</T>
              </>
            ) : null}
          </>
        }
        headerAction={
          <div className="flex items-center gap-1">
            <Button size="icon-xs" variant="ghost" aria-label={gt`Refresh`} onClick={list.refresh}>
              <RefreshCwIcon aria-hidden="true" className="size-3.5" />
            </Button>
            {canEdit ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  setDialog({ draft: { name: "", description: "", instructions: "" } })
                }
              >
                <PlusIcon aria-hidden="true" className="size-3.5" />
                <T>New skill</T>
              </Button>
            ) : null}
          </div>
        }
      >
        {canEdit ? null : (
          <SettingsRow
            title={<T>You have read-only access to this environment&apos;s settings.</T>}
          />
        )}
        {unreadable.length > 0 ? (
          <SettingsRow
            title={<T>Some skills folders can&apos;t be read</T>}
            description={unreadable.join(", ")}
          />
        ) : null}
        {unlinked.length > 0 ? (
          <SettingsRow
            title={gt`${plural(
              { count: unlinked.length },
              {
                one: part`${{ count: unlinked.length }} skill is missing links`,
                other: part`${{ count: unlinked.length }} skills are missing links`,
              },
            )}`}
            description={gt`Not visible to ${{ agents: agentNames(unlinked.flatMap((skill) => skill.missingLinks)) }} yet.`}
            control={
              canEdit ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void report(
                      gt`Could not repair links`,
                      repairLinks({ environmentId, input: {} }),
                    )
                  }
                >
                  <T>Repair links</T>
                </Button>
              ) : null
            }
          />
        ) : null}

        {list.data === null ? (
          list.failure === null ? (
            <SettingsRow title={<Spinner />} role="status" aria-busy="true" />
          ) : (
            <SettingsRow
              title={<T>Couldn&apos;t load skills</T>}
              description={errorMessage(list.failure)}
            />
          )
        ) : skills.length === 0 ? (
          <SettingsRow
            title={<T>No skills yet</T>}
            description={<T>Skills in ~/.agents/skills on this environment show here.</T>}
          />
        ) : (
          <>
            <div className="flex items-center gap-2 px-4 py-3">
              <SearchIcon aria-hidden="true" className="size-3.5 shrink-0 text-secondary-label" />
              <Input
                size="sm"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={gt`Search skills...`}
                aria-label={gt`Search skills`}
              />
            </div>
            {shown.length === 0 ? (
              <SettingsRow title={<T>No skills match your search.</T>} />
            ) : null}
            {shown.map((skill) => (
              <SettingsRow
                key={skill.name}
                title={skill.name}
                description={skill.description}
                status={<SkillNotes skill={skill} />}
                control={
                  <div className="flex items-center gap-1">
                    <SkillAutoLoadSwitch
                      skill={skill}
                      disabled={!canEdit}
                      onChange={(autoLoad) =>
                        void report(
                          gt`Could not switch auto-load of ${{ name: skill.name }}`,
                          setAutoLoad({ environmentId, input: { name: skill.name, autoLoad } }),
                        )
                      }
                    />
                    {skill.problem === "missing-skill-md" && !opensFiles ? null : (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={
                          canEdit
                            ? gt`Edit ${{ name: skill.name }}`
                            : gt`View ${{ name: skill.name }}`
                        }
                        onClick={() => setDialog({ skill })}
                      >
                        {canEdit ? (
                          <PencilIcon aria-hidden="true" className="size-3.5" />
                        ) : (
                          <EyeIcon aria-hidden="true" className="size-3.5" />
                        )}
                      </Button>
                    )}
                    {canEdit ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Delete ${{ name: skill.name }}`}
                        onClick={() => setDeleting(skill)}
                      >
                        <Trash2Icon aria-hidden="true" className="size-3.5" />
                      </Button>
                    ) : null}
                    <Switch
                      checked={skill.enabled}
                      disabled={!canEdit}
                      aria-label={gt`Enable ${{ name: skill.name }}`}
                      onCheckedChange={(enabled) =>
                        void report(
                          gt`Could not switch ${{ name: skill.name }}`,
                          setEnabled({ environmentId, input: { name: skill.name, enabled } }),
                        )
                      }
                    />
                  </div>
                }
              />
            ))}
          </>
        )}
      </SettingsSection>

      {dialog && "skill" in dialog && opensFiles ? (
        <Suspense fallback={null}>
          <SkillFilesDialog
            environmentId={environmentId}
            skill={dialog.skill}
            onClose={() => setDialog(null)}
          />
        </Suspense>
      ) : dialog ? (
        <SkillDialog
          environmentId={environmentId}
          target={dialog}
          canEdit={canEdit}
          onClose={() => setDialog(null)}
        />
      ) : null}

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogPopup>
          {deleting ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  <T>
                    Delete <Var>{deleting.name}</Var>?
                  </T>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {deleting.files.length === 0 ? (
                    <T>This removes the skill folder and its links for good.</T>
                  ) : deleting.filesTruncated ? (
                    <T>
                      This removes the whole skill folder for good, with more than{" "}
                      <Var>{deleting.files.length}</Var> other files, and its links.
                    </T>
                  ) : (
                    gt`${plural(
                      { count: deleting.files.length },
                      {
                        one: part`This removes the whole skill folder for good, with ${{ count: deleting.files.length }} other file, and its links.`,
                        other: part`This removes the whole skill folder for good, with ${{ count: deleting.files.length }} other files, and its links.`,
                      },
                    )}`
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline" size="sm" />}>
                  <T>Cancel</T>
                </AlertDialogClose>
                <AlertDialogClose
                  render={<Button variant="destructive" size="sm" />}
                  onClick={() =>
                    void report(
                      gt`Could not delete ${{ name: deleting.name }}`,
                      deleteSkill({ environmentId, input: { name: deleting.name } }),
                    )
                  }
                >
                  <T>Delete</T>
                </AlertDialogClose>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/** What needs attention about a skill; a healthy one shows nothing. */
function SkillNotes({ skill }: { readonly skill: SharedSkill }) {
  const gt = useGT();
  const notes = [
    skill.problem === "missing-skill-md" ? gt`This folder has no SKILL.md.` : null,
    skill.problem === "invalid-frontmatter"
      ? gt`SKILL.md has no valid name and description header.`
      : null,
    skill.problem === "unreadable" ? gt`SKILL.md can't be read.` : null,
    skill.conflicts.length > 0
      ? gt`This name is taken in more than one place: ${{ paths: [skill.path, ...skill.conflicts].join(", ") }}`
      : null,
    skill.enabled && skill.autoLoad && skill.autoLoad.skillMd !== skill.autoLoad.codex
      ? skill.autoLoad.codex
        ? gt`Auto-load is off, but Codex still loads this skill by itself. Switch auto-load off to match.`
        : gt`Auto-load is off for Codex only. Switch it off to match.`
      : null,
    skill.missingLinks.length > 0
      ? gt`Missing links for ${{ agents: agentNames(skill.missingLinks) }}.`
      : null,
    skill.ownCopies.length > 0
      ? gt`Still available to ${{ agents: agentNames(skill.ownCopies) }} through a separate copy.`
      : null,
  ].filter((note) => note !== null);
  if (notes.length === 0 && !skill.source) return null;
  return (
    <>
      {notes.map((note) => (
        <span key={note} className="block break-words text-warning-foreground">
          {note}
        </span>
      ))}
      {skill.source ? (
        <span className="block">
          <T>
            Installed from{" "}
            <Var>
              {skill.source.url ? (
                <a href={skill.source.url} target="_blank" rel="noreferrer" className="underline">
                  {skill.source.name}
                </a>
              ) : (
                skill.source.name
              )}
            </Var>
          </T>
        </span>
      ) : null}
    </>
  );
}
