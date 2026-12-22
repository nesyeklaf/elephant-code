import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { searchSharedSkills } from "@t3tools/client-runtime/state/shared-skills";
import {
  sharedSkillDeleteMessage,
  sharedSkillErrorMessage,
  sharedSkillNotes,
  sharedSkillsMissingLinksMessage,
} from "../../../../mobile/src/lib/sharedSkillsCopy.ts";
import {
  isValidSharedSkillName,
  SHARED_SKILL_DESCRIPTION_MAX_LENGTH,
  SharedSkillError,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { sharedSkillsEnvironment } from "../../state/sharedSkills.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";
import {
  ActionRow,
  FieldRow,
  Note,
  SettingsPage,
  Switch,
  TextBlock,
  ToggleRow,
} from "./controls.tsx";
import { settingsTargetsAtom, useSettingsTarget } from "./EnvironmentPicker.tsx";

type Navigation = StackNavigationProp<SettingsRoutes>;

const isSharedSkillError = Schema.is(SharedSkillError);
const noQueryAtom = Atom.make(AsyncResult.initial<never, never>(false));

/** A query's newest data, kept while it reloads or fails, and why it failed. */
function useQuery<A, E>(atom: Atom.Atom<AsyncResult.AsyncResult<A, E>> | null) {
  const result = useAtomValue(atom ?? noQueryAtom);
  return {
    data: AsyncResult.getOrElse(result, () => null),
    failure: result._tag === "Failure" ? Cause.squash(result.cause) : null,
    refresh: useAtomRefresh(atom ?? noQueryAtom),
  };
}

export function SkillsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
  const environmentId = useSettingsTarget().target?.environmentId ?? null;
  const [query, setQuery] = useState("");
  const list = useQuery(
    environmentId ? sharedSkillsEnvironment.list({ environmentId, input: {} }) : null,
  );
  const canUpdate = useAtomValue(sharedSkillsEnvironment.create.permissionAtom(environmentId));

  if (environmentId === null) {
    return (
      <SettingsPage>
        <Note>{m(msg("Connect to an environment to manage skills."))}</Note>
      </SettingsPage>
    );
  }

  const skills = list.data?.skills ?? [];
  const visible = searchSharedSkills(skills, query);
  const unlinked = skills.filter((skill) => skill.missingLinks.length > 0).length;
  const unreadable = list.data?.unreadableDirectories ?? [];
  // An older server or a failed first read leaves nothing to change.
  const canEdit = canUpdate && list.data !== null;

  const report = (result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      void showAlert(
        m(msg("Could not change skills")),
        sharedSkillErrorMessage(squashAtomCommandFailure(result), m),
      );
    }
  };

  return (
    <SettingsPage refreshControl={{ refreshing: false, onRefresh: list.refresh }}>
      {list.failure !== null ? (
        <Note tone="danger">{sharedSkillErrorMessage(list.failure, m)}</Note>
      ) : null}
      {list.data !== null && !canUpdate ? (
        <Note>{m(msg("You have read-only access to this environment's settings."))}</Note>
      ) : null}
      {unreadable.length > 0 ? (
        <Note tone="danger">
          {m(msg`Some folders could not be read:
${{ paths: unreadable.join("\n") }}`)}
        </Note>
      ) : null}
      {unlinked > 0 ? (
        <GroupedSection>
          <TextBlock lines={[sharedSkillsMissingLinksMessage(unlinked, m)]} />
          {canEdit ? (
            <ActionRow
              icon="link"
              title={m(msg("Repair links"))}
              onPress={() => {
                void runAtomCommand(appAtomRegistry, sharedSkillsEnvironment.repairLinks, {
                  environmentId,
                  input: {},
                }).then(report);
              }}
            />
          ) : null}
        </GroupedSection>
      ) : null}
      {skills.length > 0 ? (
        <GroupedSection>
          <FieldRow
            defaultValue={query}
            placeholder={m(msg("Search skills…"))}
            onChange={setQuery}
          />
        </GroupedSection>
      ) : null}

      {list.data !== null ? (
        <GroupedSection
          title={m(msg("Skills"))}
          footer={m(msg("Running sessions keep their skills until they restart."))}
        >
          {canEdit ? (
            <ActionRow
              icon="plus"
              title={m(msg("New skill"))}
              onPress={() => navigation.navigate("SkillEdit", { environmentId, skillName: null })}
            />
          ) : null}
          {skills.length === 0 ? (
            <TextBlock lines={[m(msg("No skills yet"))]} />
          ) : visible.length === 0 ? (
            <TextBlock lines={[m(msg("No skills match your search."))]} />
          ) : (
            visible.map((skill) => (
              <View
                key={skill.name}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingHorizontal: 16,
                  paddingVertical: 12,
                }}
              >
                <Pressable
                  onPress={() =>
                    navigation.navigate("SkillEdit", { environmentId, skillName: skill.name })
                  }
                  layout={{ flex: 1, minWidth: 0, gap: 2 }}
                >
                  <Text
                    fontSize={16}
                    fontWeight="medium"
                    color={theme.foreground}
                    numberOfLines={1}
                  >
                    {skill.name}
                  </Text>
                  {skill.description ? (
                    <Text fontSize={13} color={theme.muted} numberOfLines={2}>
                      {skill.description}
                    </Text>
                  ) : null}
                  {sharedSkillNotes(skill, m).map((note) => (
                    <Text key={note} fontSize={13} color={theme.foreground} numberOfLines={0}>
                      {note}
                    </Text>
                  ))}
                </Pressable>
                <Switch
                  value={skill.enabled}
                  disabled={!canEdit}
                  onChange={(enabled) => {
                    void runAtomCommand(appAtomRegistry, sharedSkillsEnvironment.setEnabled, {
                      environmentId,
                      input: { name: skill.name, enabled },
                    }).then(report);
                  }}
                />
              </View>
            ))
          )}
        </GroupedSection>
      ) : list.failure === null ? (
        <Note>{m(msg("Loading skills…"))}</Note>
      ) : null}
    </SettingsPage>
  );
}

export function SkillEditScreen() {
  const m = useMessages();
  const navigation = useNavigation<Navigation>();
  const route = useRoute();
  const params = route.params as SettingsRoutes["SkillEdit"];
  const { environmentId, skillName } = params;
  const connected = useAtomValue(settingsTargetsAtom).some(
    (target) => target.environmentId === environmentId,
  );
  const canUpdate = useAtomValue(sharedSkillsEnvironment.create.permissionAtom(environmentId));
  // Offline, the permission is unknown; the typed text stays editable and only saving waits.
  const readOnly = connected && !canUpdate;

  const list = useQuery(sharedSkillsEnvironment.list({ environmentId, input: {} }));
  const skill = list.data?.skills.find((entry) => entry.name === skillName);
  const content = useQuery(
    skillName === null
      ? null
      : sharedSkillsEnvironment.read({ environmentId, input: { name: skillName } }),
  );

  const [draft, setDraft] = useState(
    () => params.initial ?? { name: "", description: "", instructions: "" },
  );
  // Typed instructions and the revision they started from; null shows the file as it is now.
  const [edit, setEdit] = useState<{ instructions: string; revision: string } | null>(null);
  const [reloads, setReloads] = useState(0);
  const [saving, setSaving] = useState(false);

  const complete =
    skillName === null
      ? isValidSharedSkillName(draft.name) &&
        draft.description.trim() !== "" &&
        draft.description.length <= SHARED_SKILL_DESCRIPTION_MAX_LENGTH &&
        draft.instructions.trim() !== ""
      : edit !== null && edit.instructions.trim() !== "";

  const save = async (overwrite = false) => {
    setSaving(true);
    const result =
      skillName === null
        ? await runAtomCommand(appAtomRegistry, sharedSkillsEnvironment.create, {
            environmentId,
            input: draft,
          })
        : await runAtomCommand(appAtomRegistry, sharedSkillsEnvironment.save, {
            environmentId,
            input: { name: skillName, ...edit!, overwrite },
          });
    setSaving(false);
    if (result._tag === "Success") return navigation.goBack();
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    const message = sharedSkillErrorMessage(error, m);
    if (!isSharedSkillError(error) || error.reason !== "changed") {
      void showAlert(m(msg("Could not save skill")), message);
      return;
    }
    const choice = await showAlert(m(msg("Skill changed")), message, [
      { title: m(msg("Keep editing")), style: "cancel" },
      { title: m(msg("Reload file")) },
      { title: m(msg("Overwrite")), style: "destructive" },
    ]);
    if (choice === 1) {
      content.refresh();
      setEdit(null);
      setReloads((count) => count + 1);
    } else if (choice === 2) {
      await save(true);
    }
  };

  const switchAutoLoad = async (name: string, autoLoad: boolean) => {
    setSaving(true);
    const result = await runAtomCommand(appAtomRegistry, sharedSkillsEnvironment.setAutoLoad, {
      environmentId,
      input: { name, autoLoad },
    });
    setSaving(false);
    // The switch writes SKILL.md, so an edit from here on starts from the new version.
    content.refresh();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      void showAlert(
        m(msg("Could not change skills")),
        sharedSkillErrorMessage(squashAtomCommandFailure(result), m),
      );
    }
  };

  const remove = async (name: string, message: string) => {
    const confirmed = await confirmAlert({
      title: m(msg("Delete skill?")),
      message,
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const result = await runAtomCommand(appAtomRegistry, sharedSkillsEnvironment.delete, {
      environmentId,
      input: { name },
    });
    if (result._tag === "Success") {
      navigation.goBack();
    } else if (!isAtomCommandInterrupted(result)) {
      void showAlert(
        m(msg("Could not delete skill")),
        sharedSkillErrorMessage(squashAtomCommandFailure(result), m),
      );
    }
  };

  const source = content.data?.source;
  const loaded = skillName === null || edit !== null || content.data !== null;
  const instructions =
    skillName === null
      ? draft.instructions
      : (edit?.instructions ?? content.data?.instructions ?? "");

  return (
    <SettingsPage>
      {!connected ? (
        <Note tone="danger">
          {m(msg("Not connected. You can save when the connection returns."))}
        </Note>
      ) : readOnly ? (
        <Note>{m(msg("You have read-only access to this environment's settings."))}</Note>
      ) : null}

      {skillName === null ? (
        <>
          <GroupedSection
            title={m(msg("Name"))}
            footer={m(msg("Lowercase letters, digits and single hyphens."))}
          >
            <FieldRow
              defaultValue={draft.name}
              placeholder=""
              onChange={(name) => setDraft((current) => ({ ...current, name }))}
            />
          </GroupedSection>
          <GroupedSection
            title={m(msg("Description"))}
            footer={m(msg("Tells agents when to use the skill."))}
          >
            <FieldRow
              defaultValue={draft.description}
              placeholder=""
              multiline
              onChange={(description) => setDraft((current) => ({ ...current, description }))}
            />
          </GroupedSection>
        </>
      ) : content.data?.description ? (
        <Note>{content.data.description}</Note>
      ) : null}

      {skill?.autoLoad ? (
        <GroupedSection
          footer={m(
            msg("With auto-load off, agents use a skill only when you call it with $name."),
          )}
        >
          <ToggleRow
            title={m(msg("Auto-load"))}
            disabled={!connected || !canUpdate || saving || edit !== null || !skill.enabled}
            value={skill.autoLoad.skillMd || skill.autoLoad.codex}
            onChange={(autoLoad) => void switchAutoLoad(skill.name, autoLoad)}
          />
        </GroupedSection>
      ) : null}

      {source && !readOnly ? (
        <Note>
          {m(
            msg`Installed from ${{ source: source.name }}. An update from there can overwrite your changes.`,
          )}
        </Note>
      ) : null}

      {loaded ? (
        <GroupedSection title={m(msg("Instructions"))}>
          {readOnly ? (
            <TextBlock lines={[instructions]} />
          ) : (
            <FieldRow
              // The field is uncontrolled, so another version of the file needs a new one.
              key={`${edit?.revision ?? content.data?.revision}:${reloads}`}
              defaultValue={instructions}
              placeholder=""
              multiline
              onChange={(next) => {
                if (skillName === null) {
                  setDraft((current) => ({ ...current, instructions: next }));
                } else if (next !== instructions) {
                  setEdit((current) => ({
                    instructions: next,
                    revision: current?.revision ?? content.data!.revision,
                  }));
                }
              }}
            />
          )}
        </GroupedSection>
      ) : content.failure === null ? (
        <Note>{m(msg("Loading skills…"))}</Note>
      ) : (
        <Note tone="danger">{sharedSkillErrorMessage(content.failure, m)}</Note>
      )}

      {skill && skill.files.length > 0 ? (
        <GroupedSection
          title={m(msg("Other files"))}
          {...(skill.filesTruncated ? { footer: m(msg("And more files.")) } : {})}
        >
          <TextBlock lines={skill.files} />
        </GroupedSection>
      ) : null}

      {readOnly ? null : (
        <View layout={{ gap: 10 }}>
          <Button
            label={skillName === null ? m(msg("Create skill")) : m(msg("Save changes"))}
            tone="primary"
            fullWidth
            disabled={!connected || !canUpdate || saving || !complete}
            onPress={() => void save()}
          />
          {skill ? (
            <Button
              label={m(msg("Delete skill"))}
              tone="danger"
              fullWidth
              disabled={!connected || saving}
              onPress={() => void remove(skill.name, sharedSkillDeleteMessage(skill, m))}
            />
          ) : null}
        </View>
      )}
    </SettingsPage>
  );
}
