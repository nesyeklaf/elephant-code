import {
  buildSavedPromptDeletePatch,
  buildSavedPromptSavePatch,
  savedPromptEntries,
  searchSavedPrompts,
  validateSavedPromptDraft,
  type SavedPromptValidationError,
} from "@t3tools/client-runtime/saved-prompts";
import {
  MAX_SAVED_PROMPT_BODY_CHARS,
  MAX_SAVED_PROMPT_DESCRIPTION_CHARS,
  MAX_SAVED_PROMPT_NAME_CHARS,
  MAX_SAVED_PROMPT_TITLE_CHARS,
  MAX_SAVED_PROMPTS,
  SavedPromptName,
  slugifySavedPromptName,
  type EnvironmentId,
  type SavedPromptEntry,
  type ServerSettings,
} from "@t3tools/contracts";
import { sharedSkillNameFromPrompt } from "../../lib/sharedSkillsCopy";
import { useNavigation } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Modal, Pressable, StyleSheet, TextInput as RNTextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

const nullSettingsAtom = Atom.make<ServerSettings | null>(null);
const falsePermissionAtom = Atom.make<boolean>(false);

interface PromptDraft {
  readonly environmentId: EnvironmentId;
  readonly mode: "create" | "edit" | "view";
  readonly previousName: SavedPromptName | null;
  readonly name: string;
  readonly nameTouched: boolean;
  readonly title: string;
  readonly description: string;
  readonly body: string;
}

export function SettingsPromptsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const environmentMenu = useSettingsEnvironmentMenu();
  const target = selectedTargets[0] ?? null;
  const environmentId = target?.environmentId ?? null;
  const [searchQuery, setSearchQuery] = useState("");
  const [draft, setDraft] = useState<PromptDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : nullSettingsAtom,
  );
  const canUpdate = useAtomValue(
    environmentId
      ? serverEnvironment.updateSettings.permissionAtom(environmentId)
      : falsePermissionAtom,
  );
  const canEdit = environmentId !== null && canUpdate;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });

  const savedPromptsMap = settings?.savedPrompts ?? {};
  const allPrompts = savedPromptEntries(savedPromptsMap);
  const visiblePrompts = searchSavedPrompts(allPrompts, searchQuery);
  const limitReached = allPrompts.length >= MAX_SAVED_PROMPTS;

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

  const validationError =
    draft && draft.mode !== "view"
      ? validateSavedPromptDraft({
          previousName: draft.previousName,
          name: draft.name,
          title: draft.title,
          description: draft.description,
          body: draft.body,
          existing: savedPromptsMap,
        })
      : null;

  const openCreate = () => {
    if (!environmentId || !canEdit || limitReached) return;
    setDraft({
      environmentId,
      mode: "create",
      previousName: null,
      name: "",
      nameTouched: false,
      title: "",
      description: "",
      body: "",
    });
  };

  const openEntry = (entry: SavedPromptEntry) => {
    if (!environmentId) return;
    setDraft({
      environmentId,
      mode: canEdit ? "edit" : "view",
      previousName: entry.name,
      name: entry.name,
      nameTouched: true,
      title: entry.title,
      description: entry.description ?? "",
      body: entry.body,
    });
  };

  const handleSave = async () => {
    if (!draft || draft.mode === "view" || !canEdit || validationError !== null) return;
    setSaving(true);
    try {
      const patch = buildSavedPromptSavePatch({
        previousName: draft.previousName,
        name: SavedPromptName.make(draft.name.trim()),
        title: draft.title,
        description: draft.description,
        body: draft.body,
        updatedAt: new Date().toISOString(),
      });
      const result = await updateSettings({ environmentId: draft.environmentId, input: { patch } });
      if (result._tag === "Success") {
        setDraft(null);
      } else {
        Dialog.alert(gt`Could not save prompt`, gt`Please try again.`);
      }
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = (entry: SavedPromptEntry) => {
    if (!environmentId || !canEdit) return;
    Dialog.alert(
      gt`Delete saved prompt?`,
      gt`Delete "${{ title: entry.title }}" ($prompt:${{ name: entry.name }})? Existing threads stay readable.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Delete`,
          style: "destructive",
          onPress: () => {
            void updateSettings({
              environmentId,
              input: { patch: buildSavedPromptDeletePatch(entry.name) },
            }).then((result) => {
              if (result._tag === "Success" && draft?.previousName === entry.name) {
                setDraft(null);
              }
            });
          },
        },
      ],
    );
  };

  return (
    <SettingsScreen
      title={gt`Prompts`}
      actions={
        canEdit
          ? [
              {
                accessibilityLabel: gt`New prompt`,
                icon: "plus",
                disabled: limitReached,
                onPress: openCreate,
              },
            ]
          : undefined
      }
      menus={[environmentMenu]}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {environmentId === null ? (
          <SettingsSection title={gt`Prompts`}>
            <View className="px-4 py-4">
              <Text className="text-sm text-foreground-muted">
                <T>Connect to an environment to manage saved prompts.</T>
              </Text>
            </View>
          </SettingsSection>
        ) : (
          <>
            {!canEdit ? (
              <Text className="px-1 text-xs text-foreground-muted">
                <T>You have read-only access to this environment&apos;s settings.</T>
              </Text>
            ) : null}

            {allPrompts.length > 0 ? (
              <View className="rounded-xl border border-border bg-surface px-3.5 py-2.5">
                <RNTextInput
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder={gt`Search prompts…`}
                  className="text-base text-foreground"
                />
              </View>
            ) : null}

            <SettingsSection
              title={gt`Saved prompts`}
              footer={gt`Invoke prompts in chat with $prompt:<name> or insert their text inline with :<name>.`}
            >
              {allPrompts.length === 0 ? (
                <View className="items-center gap-2 px-4 py-6">
                  <SymbolView
                    name="text.bubble"
                    size={22}
                    tintColorClassName="accent-icon-subtle"
                  />
                  <Text className="text-sm font-t3-medium text-foreground">
                    <T>No saved prompts yet</T>
                  </Text>
                  {canEdit ? (
                    <Button
                      label={gt`New prompt`}
                      tone="secondary"
                      size="compact"
                      onPress={openCreate}
                    />
                  ) : null}
                </View>
              ) : visiblePrompts.length === 0 ? (
                <View className="px-4 py-4">
                  <Text className="text-sm text-foreground-muted">
                    <T>No prompts match your search.</T>
                  </Text>
                </View>
              ) : (
                visiblePrompts.map((entry, index) => (
                  <Pressable
                    key={entry.name}
                    accessibilityRole="button"
                    onPress={() => openEntry(entry)}
                    className="flex-row items-center gap-3 border-border px-4 py-3 active:opacity-60"
                    style={{
                      borderBottomWidth:
                        index === visiblePrompts.length - 1 ? 0 : StyleSheet.hairlineWidth,
                    }}
                  >
                    <SymbolView
                      name="text.bubble"
                      size={16}
                      tintColorClassName="accent-icon-subtle"
                    />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="text-base font-t3-medium text-foreground" numberOfLines={1}>
                        {entry.title}
                      </Text>
                      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                        {entry.description
                          ? gt`$prompt:${{ name: entry.name }} · ${{ description: entry.description }}`
                          : `$prompt:${entry.name}`}
                      </Text>
                    </View>
                    <SymbolView
                      name="chevron.right"
                      size={13}
                      tintColorClassName="accent-icon-subtle"
                    />
                  </Pressable>
                ))
              )}
            </SettingsSection>
          </>
        )}
      </ScrollView>

      <Modal
        visible={draft !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setDraft(null)}
      >
        {draft ? (
          <View
            className="flex-1 bg-screen"
            style={{
              paddingTop: Math.max(insets.top, 16),
              paddingBottom: Math.max(insets.bottom, 16),
            }}
          >
            <View className="flex-row items-center justify-between border-b border-border px-4 pb-3">
              <Button
                label={draft.mode === "view" ? gt`Close` : gt`Cancel`}
                tone="text"
                size="compact"
                onPress={() => setDraft(null)}
              />
              <Text className="text-base font-t3-semibold text-foreground">
                {draft.mode === "create" ? (
                  <T>New prompt</T>
                ) : draft.mode === "view" ? (
                  <T>Saved prompt</T>
                ) : (
                  <T>Edit prompt</T>
                )}
              </Text>
              {draft.mode === "view" ? (
                <View className="w-16" />
              ) : (
                <Button
                  label={gt`Save`}
                  tone="primary"
                  size="compact"
                  disabled={saving || validationError !== null}
                  onPress={() => {
                    void handleSave();
                  }}
                />
              )}
            </View>

            <ScrollView
              keyboardShouldPersistTaps="handled"
              className="flex-1"
              contentContainerClassName="gap-4 px-5 py-4"
            >
              <View className="gap-1.5">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Title</T>
                </Text>
                <RNTextInput
                  editable={draft.mode !== "view"}
                  value={draft.title}
                  maxLength={MAX_SAVED_PROMPT_TITLE_CHARS}
                  placeholder={gt`e.g. PR Review Checklist`}
                  onChangeText={(nextTitle) =>
                    setDraft((current) =>
                      current
                        ? {
                            ...current,
                            title: nextTitle,
                            name: current.nameTouched
                              ? current.name
                              : slugifySavedPromptName(nextTitle),
                          }
                        : null,
                    )
                  }
                  className="rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base text-foreground"
                />
              </View>

              <View className="gap-1.5">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Invocation name ($prompt:&lt;name&gt;)</T>
                </Text>
                <RNTextInput
                  editable={draft.mode !== "view"}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={draft.name}
                  maxLength={MAX_SAVED_PROMPT_NAME_CHARS}
                  placeholder={gt`pr-review`}
                  onChangeText={(nextName) =>
                    setDraft((current) =>
                      current ? { ...current, name: nextName, nameTouched: true } : null,
                    )
                  }
                  className="rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base text-foreground"
                />
              </View>

              <View className="gap-1.5">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Description (optional)</T>
                </Text>
                <RNTextInput
                  editable={draft.mode !== "view"}
                  value={draft.description}
                  maxLength={MAX_SAVED_PROMPT_DESCRIPTION_CHARS}
                  placeholder={gt`Short summary shown in the $ menu`}
                  onChangeText={(nextDescription) =>
                    setDraft((current) =>
                      current ? { ...current, description: nextDescription } : null,
                    )
                  }
                  className="rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base text-foreground"
                />
              </View>

              <View className="gap-1.5">
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Prompt instructions</T>
                </Text>
                <RNTextInput
                  editable={draft.mode !== "view"}
                  multiline
                  textAlignVertical="top"
                  value={draft.body}
                  placeholder={gt`Write the instructions the agent should follow…`}
                  onChangeText={(nextBody) =>
                    setDraft((current) => (current ? { ...current, body: nextBody } : null))
                  }
                  className="min-h-[180px] rounded-xl border border-border bg-surface px-3.5 py-2.5 text-sm text-foreground"
                />
              </View>

              {validationError ? (
                <Text className="text-xs text-destructive">
                  {validationErrorMessage(validationError)}
                </Text>
              ) : null}

              {draft.mode === "edit" ? (
                <Button
                  label={gt`Save as skill`}
                  tone="secondary"
                  fullWidth
                  onPress={() => {
                    setDraft(null);
                    navigation.navigate("SettingsSkillEdit", {
                      environmentId: draft.environmentId,
                      skillName: null,
                      initial: {
                        name: sharedSkillNameFromPrompt(draft.name),
                        description: draft.description,
                        instructions: draft.body,
                      },
                    });
                  }}
                />
              ) : null}

              {draft.mode === "edit" && draft.previousName ? (
                <Button
                  label={gt`Delete prompt`}
                  tone="danger"
                  fullWidth
                  onPress={() => {
                    const existing = allPrompts.find((item) => item.name === draft.previousName);
                    if (existing) confirmDelete(existing);
                  }}
                />
              ) : null}
            </ScrollView>
          </View>
        ) : null}
      </Modal>
    </SettingsScreen>
  );
}
