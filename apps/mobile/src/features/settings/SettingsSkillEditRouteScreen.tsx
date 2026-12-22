import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { sharedSkillDeleteMessage, sharedSkillErrorMessage } from "../../lib/sharedSkillsCopy";
import {
  isValidSharedSkillName,
  SHARED_SKILL_DESCRIPTION_MAX_LENGTH,
  SHARED_SKILL_NAME_MAX_LENGTH,
  SharedSkillError,
  type EnvironmentId,
  type SharedSkillCreateInput,
} from "@t3tools/contracts";
import { useNavigation, usePreventRemove, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import * as Schema from "effect/Schema";
import { useRef, useState } from "react";
import { TextInput as RNTextInput, View, type TextInputProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { sharedSkillsEnvironment } from "../../state/sharedSkills";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

const isSharedSkillError = Schema.is(SharedSkillError);

type Params = {
  readonly environmentId: EnvironmentId;
  /** The skill to open; null creates one. */
  readonly skillName: string | null;
  /** What a new skill's form starts with. */
  readonly initial?: SharedSkillCreateInput;
};

export function SettingsSkillEditRouteScreen({ route }: StaticScreenProps<Params>) {
  const { environmentId, skillName } = route.params;
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const connected = useSettingsEnvironmentFilter().availableTargets.some(
    (target) => target.environmentId === environmentId,
  );
  const canUpdate = useAtomValue(sharedSkillsEnvironment.create.permissionAtom(environmentId));
  // Offline, the permission is unknown; the typed text stays editable and only saving waits.
  const readOnly = connected && !canUpdate;

  const list = useEnvironmentQuery(sharedSkillsEnvironment.list({ environmentId, input: {} }));
  const skill = list.data?.skills.find((entry) => entry.name === skillName);
  const content = useEnvironmentQuery(
    skillName === null
      ? null
      : sharedSkillsEnvironment.read({ environmentId, input: { name: skillName } }),
  );

  const [initial] = useState(
    () => route.params.initial ?? { name: "", description: "", instructions: "" },
  );
  const [draft, setDraft] = useState(initial);
  // Typed instructions and the revision they started from; null shows the file as it is now.
  const [edit, setEdit] = useState<{ instructions: string; revision: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const done = useRef(false);

  const createSkill = useAtomCommand(sharedSkillsEnvironment.create, { reportFailure: false });
  const saveSkill = useAtomCommand(sharedSkillsEnvironment.save, { reportFailure: false });
  const setAutoLoad = useAtomCommand(sharedSkillsEnvironment.setAutoLoad, { reportFailure: false });
  const deleteSkill = useAtomCommand(sharedSkillsEnvironment.delete, { reportFailure: false });

  const dirty = skillName === null ? draft !== initial : edit !== null;
  usePreventRemove(dirty, ({ data }) => {
    if (done.current) {
      navigation.dispatch(data.action);
      return;
    }
    Dialog.alert(gt`Discard changes?`, gt`Your unsaved changes will be lost.`, [
      { text: gt`Keep editing`, style: "cancel" },
      {
        text: gt`Discard changes`,
        style: "destructive",
        onPress: () => navigation.dispatch(data.action),
      },
    ]);
  });
  const close = () => {
    done.current = true;
    navigation.goBack();
  };

  const complete =
    skillName === null
      ? isValidSharedSkillName(draft.name) &&
        draft.description.trim() !== "" &&
        draft.instructions.trim() !== ""
      : edit !== null && edit.instructions.trim() !== "";

  const save = async (overwrite = false) => {
    setSaving(true);
    const result =
      skillName === null
        ? await createSkill({ environmentId, input: draft })
        : await saveSkill({
            environmentId,
            input: { name: skillName, ...edit!, overwrite },
          });
    setSaving(false);
    if (result._tag === "Success") return close();
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    const message = sharedSkillErrorMessage(error, m);
    if (isSharedSkillError(error) && error.reason === "changed") {
      Dialog.alert(gt`Skill changed`, message, [
        { text: gt`Keep editing`, style: "cancel" },
        {
          text: gt`Reload file`,
          onPress: () => {
            content.refresh();
            setEdit(null);
          },
        },
        { text: gt`Overwrite`, style: "destructive", onPress: () => void save(true) },
      ]);
    } else {
      Dialog.alert(gt`Could not save skill`, message);
    }
  };

  const switchAutoLoad = async (name: string, autoLoad: boolean) => {
    setSaving(true);
    const result = await setAutoLoad({ environmentId, input: { name, autoLoad } });
    setSaving(false);
    // The switch writes SKILL.md, so an edit from here on starts from the new version.
    content.refresh();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not change skills`,
        sharedSkillErrorMessage(squashAtomCommandFailure(result), m),
      );
    }
  };

  const confirmDelete = () => {
    if (!skill) return;
    Dialog.alert(gt`Delete skill?`, sharedSkillDeleteMessage(skill, m), [
      { text: gt`Cancel`, style: "cancel" },
      {
        text: gt`Delete`,
        style: "destructive",
        onPress: () => {
          void deleteSkill({ environmentId, input: { name: skill.name } }).then((result) => {
            if (result._tag === "Success") close();
            else if (!isAtomCommandInterrupted(result)) {
              Dialog.alert(
                gt`Could not delete skill`,
                sharedSkillErrorMessage(squashAtomCommandFailure(result), m),
              );
            }
          });
        },
      },
    ]);
  };

  const source = content.data?.source;
  const loaded = skillName === null || edit !== null || content.data !== null;

  return (
    <SettingsScreen title={skillName === null ? gt`New skill` : skillName} guardBack={dirty}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {!connected ? (
          <Text className="text-sm text-destructive">
            <T>Not connected. You can save when the connection returns.</T>
          </Text>
        ) : readOnly ? (
          <Text className="text-xs text-foreground-muted">
            <T>You have read-only access to this environment&apos;s settings.</T>
          </Text>
        ) : null}

        {skillName === null ? (
          <>
            <Field
              label={gt`Name`}
              hint={gt`Lowercase letters, digits and single hyphens.`}
              value={draft.name}
              maxLength={SHARED_SKILL_NAME_MAX_LENGTH}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
            />
            <Field
              label={gt`Description`}
              hint={gt`Tells agents when to use the skill.`}
              value={draft.description}
              maxLength={SHARED_SKILL_DESCRIPTION_MAX_LENGTH}
              multiline
              onChangeText={(description) => setDraft((current) => ({ ...current, description }))}
            />
          </>
        ) : content.data?.description ? (
          <Text className="text-sm text-foreground-muted">{content.data.description}</Text>
        ) : null}

        {skill?.autoLoad ? (
          <SettingsSection
            footer={gt`With auto-load off, agents use a skill only when you call it with $name.`}
          >
            <SettingsSwitchRow
              label={gt`Auto-load`}
              disabled={!connected || !canUpdate || saving || dirty || !skill.enabled}
              value={skill.autoLoad.skillMd || skill.autoLoad.codex}
              onValueChange={(autoLoad) => void switchAutoLoad(skill.name, autoLoad)}
            />
          </SettingsSection>
        ) : null}

        {source && !readOnly ? (
          <Text className="text-sm text-foreground">
            {gt`Installed from ${{ source: source.name }}. An update from there can overwrite your changes.`}
          </Text>
        ) : null}

        {loaded ? (
          <Field
            label={gt`Instructions`}
            editable={!readOnly}
            value={
              skillName === null
                ? draft.instructions
                : (edit?.instructions ?? content.data?.instructions ?? "")
            }
            multiline
            className="min-h-[240px]"
            onChangeText={(instructions) => {
              if (skillName === null) setDraft((current) => ({ ...current, instructions }));
              else {
                setEdit((current) => ({
                  instructions,
                  revision: current?.revision ?? content.data!.revision,
                }));
              }
            }}
          />
        ) : (
          <Text className="text-sm text-foreground-muted">
            {content.failure === null
              ? gt`Loading skills…`
              : sharedSkillErrorMessage(content.failure, m)}
          </Text>
        )}

        {skill && skill.files.length > 0 ? (
          <View className="gap-1.5">
            <Text className="text-xs font-t3-medium text-foreground-muted">
              <T>Other files</T>
            </Text>
            <Text className="text-xs text-foreground-muted">{skill.files.join("\n")}</Text>
            {skill.filesTruncated ? (
              <Text className="text-xs text-foreground-muted">
                <T>And more files.</T>
              </Text>
            ) : null}
          </View>
        ) : null}

        {readOnly ? null : (
          <Button
            label={skillName === null ? gt`Create skill` : gt`Save changes`}
            tone="primary"
            fullWidth
            disabled={!connected || !canUpdate || saving || !complete}
            onPress={() => void save()}
          />
        )}
        {skill && !readOnly ? (
          <Button
            label={gt`Delete skill`}
            tone="danger"
            fullWidth
            disabled={!connected || saving}
            onPress={confirmDelete}
          />
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}

function Field({
  label,
  hint,
  className,
  ...input
}: TextInputProps & { readonly label: string; readonly hint?: string }) {
  return (
    <View className="gap-1.5">
      <Text className="text-xs font-t3-medium text-foreground-muted">{label}</Text>
      <RNTextInput
        accessibilityLabel={label}
        textAlignVertical={input.multiline ? "top" : "center"}
        {...input}
        className={`rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base text-foreground ${className ?? ""}`}
      />
      {hint ? <Text className="text-xs text-foreground-muted">{hint}</Text> : null}
    </View>
  );
}
