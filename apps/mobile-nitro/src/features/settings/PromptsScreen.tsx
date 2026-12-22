import { useAtomValue } from "@effect/atom-react";
import {
  buildSavedPromptDeletePatch,
  buildSavedPromptSavePatch,
  savedPromptEntries,
  searchSavedPrompts,
  validateSavedPromptDraft,
  type SavedPromptValidationError,
} from "@t3tools/client-runtime/saved-prompts";
import { sharedSkillNameFromPrompt } from "../../../../mobile/src/lib/sharedSkillsCopy.ts";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  MAX_SAVED_PROMPT_BODY_CHARS,
  MAX_SAVED_PROMPT_DESCRIPTION_CHARS,
  MAX_SAVED_PROMPT_NAME_CHARS,
  MAX_SAVED_PROMPT_TITLE_CHARS,
  MAX_SAVED_PROMPTS,
  SavedPromptName,
  slugifySavedPromptName,
  type ServerSettings,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { ActionRow, FieldRow, Note, SettingsPage, TextBlock } from "./controls.tsx";
import { settingsTargetsAtom } from "./EnvironmentPicker.tsx";

type Navigation = StackNavigationProp<SettingsRoutes>;

const nullSettingsAtom = Atom.make<ServerSettings | null>(null);
const falsePermissionAtom = Atom.make<boolean>(false);

function validationMessage(error: SavedPromptValidationError, m: MessageResolver): string {
  switch (error) {
    case "name_required":
      return m(msg("Enter a prompt name (used in $prompt:<name>)."));
    case "name_invalid":
      return m(
        msg(
          "Use lowercase letters, digits, hyphens, or underscores, starting with a letter or digit.",
        ),
      );
    case "name_duplicate":
      return m(msg("A saved prompt with this name already exists."));
    case "title_required":
      return m(msg("Enter a title for this prompt."));
    case "title_too_long":
      return m(msg`Title must be at most ${{ max: MAX_SAVED_PROMPT_TITLE_CHARS }} characters.`);
    case "description_too_long":
      return m(
        msg`Description must be at most ${{ max: MAX_SAVED_PROMPT_DESCRIPTION_CHARS }} characters.`,
      );
    case "body_required":
      return m(msg("Enter the prompt instructions."));
    case "body_too_long":
      return m(
        msg`Prompt body must be at most ${{ max: MAX_SAVED_PROMPT_BODY_CHARS }} characters.`,
      );
    case "limit_reached":
      return m(msg`You can save at most ${{ max: MAX_SAVED_PROMPTS }} prompts per environment.`);
  }
}

export function PromptsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
  const targets = useAtomValue(settingsTargetsAtom);
  const target = targets[0] ?? null;
  const environmentId = target?.environmentId ?? null;
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : nullSettingsAtom,
  );
  const canUpdate = useAtomValue(
    environmentId
      ? serverEnvironment.updateSettings.permissionAtom(environmentId)
      : falsePermissionAtom,
  );
  const [query, setQuery] = useState("");
  const allPrompts = savedPromptEntries(settings?.savedPrompts);
  const visible = searchSavedPrompts(allPrompts, query);
  const limitReached = allPrompts.length >= MAX_SAVED_PROMPTS;

  if (environmentId === null) {
    return (
      <SettingsPage>
        <Note>{m(msg("Connect to an environment to manage saved prompts."))}</Note>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage>
      {canUpdate ? null : (
        <Note>{m(msg("You have read-only access to this environment's settings."))}</Note>
      )}
      {allPrompts.length > 0 ? (
        <GroupedSection>
          <FieldRow
            defaultValue={query}
            placeholder={m(msg("Search prompts…"))}
            onChange={setQuery}
          />
        </GroupedSection>
      ) : null}

      <GroupedSection
        title={m(msg("Saved prompts"))}
        footer={m(
          msg(
            "Invoke prompts in chat with $prompt:<name> or insert their text inline with :<name>.",
          ),
        )}
      >
        {canUpdate ? (
          <ActionRow
            icon="plus"
            title={m(msg("New prompt"))}
            disabled={limitReached}
            onPress={() => navigation.navigate("PromptEdit", { environmentId, promptName: null })}
          />
        ) : null}
        {allPrompts.length === 0 ? (
          <TextBlock lines={[m(msg("No saved prompts yet."))]} />
        ) : visible.length === 0 ? (
          <TextBlock lines={[m(msg("No prompts match your search."))]} />
        ) : (
          visible.map((entry) => (
            <Pressable
              key={entry.name}
              onPress={() =>
                navigation.navigate("PromptEdit", { environmentId, promptName: entry.name })
              }
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                paddingHorizontal: 16,
                paddingVertical: 12,
              }}
            >
              <Icon name="text.bubble" size={16} color="#c77d19" />
              <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text fontSize={16} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
                  {entry.title}
                </Text>
                <Text fontSize={13} color={theme.muted} numberOfLines={1}>
                  {entry.description
                    ? m(
                        msg`$prompt:${{ name: entry.name }} · ${{ description: entry.description }}`,
                      )
                    : `$prompt:${entry.name}`}
                </Text>
              </View>
              <Icon name="chevron.right" size={13} color={theme.iconSubtle} />
            </Pressable>
          ))
        )}
      </GroupedSection>
    </SettingsPage>
  );
}

export function PromptEditScreen() {
  const m = useMessages();
  const navigation = useNavigation<Navigation>();
  const route = useRoute();
  const { environmentId, promptName } = route.params as SettingsRoutes["PromptEdit"];
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const savedPromptsMap = settings?.savedPrompts ?? {};
  const existing = promptName ? savedPromptsMap[promptName] : undefined;
  const isCreate = promptName === null;

  const [title, setTitle] = useState(() => existing?.title ?? "");
  const [name, setName] = useState<string>(() => promptName ?? "");
  const [nameTouched, setNameTouched] = useState(() => !isCreate);
  const [description, setDescription] = useState(() => existing?.description ?? "");
  const [body, setBody] = useState(() => existing?.body ?? "");
  const [saving, setSaving] = useState(false);

  const validationError = canUpdate
    ? validateSavedPromptDraft({
        previousName: promptName,
        name,
        title,
        description,
        body,
        existing: savedPromptsMap,
      })
    : null;

  const handleSave = async () => {
    if (!canUpdate || validationError !== null || saving) return;
    setSaving(true);
    try {
      const patch = buildSavedPromptSavePatch({
        previousName: promptName,
        name: SavedPromptName.make(name.trim()),
        title,
        description,
        body,
        updatedAt: new Date().toISOString(),
      });
      const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
        environmentId,
        input: { patch },
      });
      if (result._tag === "Success") {
        navigation.goBack();
      } else if (!isAtomCommandInterrupted(result)) {
        void showAlert(m(msg("Could not save prompt")), String(squashAtomCommandFailure(result)));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!canUpdate || !promptName) return;
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
      environmentId,
      input: { patch: buildSavedPromptDeletePatch(promptName) },
    });
    if (result._tag === "Success") {
      navigation.goBack();
    } else if (!isAtomCommandInterrupted(result)) {
      void showAlert(m(msg("Could not delete prompt")), String(squashAtomCommandFailure(result)));
    }
  };

  if (!canUpdate) {
    return (
      <SettingsPage>
        <Note>{m(msg("You have read-only access to this environment's settings."))}</Note>
        <GroupedSection title={title || m(msg("Saved prompt"))}>
          <TextBlock
            lines={[promptName ? `$prompt:${promptName}` : null, description || null, body || null]}
          />
        </GroupedSection>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Title"))}>
        <FieldRow
          defaultValue={title}
          placeholder={m(msg("e.g. PR Review Checklist"))}
          onChange={(nextTitle) => {
            const bounded = nextTitle.slice(0, MAX_SAVED_PROMPT_TITLE_CHARS);
            setTitle(bounded);
            if (!nameTouched) setName(slugifySavedPromptName(bounded));
          }}
        />
      </GroupedSection>

      <GroupedSection title={m(msg("Invocation name ($prompt:<name>)"))}>
        <FieldRow
          key={nameTouched ? "manual" : `auto:${name}`}
          defaultValue={name}
          placeholder={m(msg("pr-review"))}
          onChange={(nextName) => {
            setNameTouched(true);
            setName(nextName.slice(0, MAX_SAVED_PROMPT_NAME_CHARS));
          }}
        />
      </GroupedSection>

      <GroupedSection title={m(msg("Description (optional)"))}>
        <FieldRow
          defaultValue={description}
          placeholder={m(msg("Short summary shown in the $ menu"))}
          onChange={(nextDescription) =>
            setDescription(nextDescription.slice(0, MAX_SAVED_PROMPT_DESCRIPTION_CHARS))
          }
        />
      </GroupedSection>

      <GroupedSection title={m(msg("Prompt instructions"))}>
        <FieldRow
          defaultValue={body}
          multiline
          placeholder={m(msg("Write the instructions the agent should follow…"))}
          onChange={setBody}
        />
      </GroupedSection>

      {validationError ? <Note tone="danger">{validationMessage(validationError, m)}</Note> : null}

      <View layout={{ gap: 10 }}>
        <Button
          label={isCreate ? m(msg("Create prompt")) : m(msg("Save changes"))}
          disabled={saving || validationError !== null}
          fullWidth
          onPress={() => {
            void handleSave();
          }}
        />
        {promptName ? (
          <Button
            label={m(msg("Save as skill"))}
            fullWidth
            onPress={() =>
              navigation.navigate("SkillEdit", {
                environmentId,
                skillName: null,
                initial: {
                  name: sharedSkillNameFromPrompt(name),
                  description,
                  instructions: body,
                },
              })
            }
          />
        ) : null}
        {promptName ? (
          <Button
            label={m(msg("Delete prompt"))}
            tone="danger"
            fullWidth
            onPress={() => {
              void handleDelete();
            }}
          />
        ) : null}
      </View>
    </SettingsPage>
  );
}
