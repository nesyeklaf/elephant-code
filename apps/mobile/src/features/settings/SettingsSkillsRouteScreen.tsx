import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { searchSharedSkills } from "@t3tools/client-runtime/state/shared-skills";
import {
  sharedSkillErrorMessage,
  sharedSkillNotes,
  sharedSkillsMissingLinksMessage,
} from "../../lib/sharedSkillsCopy";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, TextInput as RNTextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { useEnvironmentQuery } from "../../state/query";
import { sharedSkillsEnvironment } from "../../state/sharedSkills";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

export function SettingsSkillsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const environmentMenu = useSettingsEnvironmentMenu();
  const environmentId = useSettingsEnvironmentFilter().selectedTargets[0]?.environmentId ?? null;
  const [query, setQuery] = useState("");
  const list = useEnvironmentQuery(
    environmentId ? sharedSkillsEnvironment.list({ environmentId, input: {} }) : null,
  );
  const canUpdate = useAtomValue(sharedSkillsEnvironment.create.permissionAtom(environmentId));
  const setEnabled = useAtomCommand(sharedSkillsEnvironment.setEnabled, { reportFailure: false });
  const repairLinks = useAtomCommand(sharedSkillsEnvironment.repairLinks, { reportFailure: false });

  const skills = list.data?.skills ?? [];
  const visible = searchSharedSkills(skills, query);
  const unlinked = skills.filter((skill) => skill.missingLinks.length > 0).length;
  const unreadable = list.data?.unreadableDirectories ?? [];
  // An older server or a failed first read leaves nothing to change.
  const canEdit = canUpdate && list.data !== null;

  const report = (result: Awaited<ReturnType<typeof setEnabled | typeof repairLinks>>) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not change skills`,
        sharedSkillErrorMessage(squashAtomCommandFailure(result), m),
      );
    }
  };
  const open = (skillName: string | null) => {
    if (environmentId) navigation.navigate("SettingsSkillEdit", { environmentId, skillName });
  };

  return (
    <SettingsScreen
      title={gt`Skills`}
      refresh={
        environmentId ? { accessibilityLabel: gt`Refresh`, onPress: list.refresh } : undefined
      }
      actions={
        canEdit
          ? [{ accessibilityLabel: gt`New skill`, icon: "plus", onPress: () => open(null) }]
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
        refreshControl={
          environmentId ? <RefreshControl refreshing={false} onRefresh={list.refresh} /> : undefined
        }
      >
        {environmentId === null ? (
          <Text className="px-1 text-sm text-foreground-muted">
            <T>Connect to an environment to manage skills.</T>
          </Text>
        ) : (
          <>
            {list.failure !== null ? (
              <Text className="px-1 text-sm text-destructive">
                {sharedSkillErrorMessage(list.failure, m)}
              </Text>
            ) : null}
            {list.data !== null && !canUpdate ? (
              <Text className="px-1 text-xs text-foreground-muted">
                <T>You have read-only access to this environment&apos;s settings.</T>
              </Text>
            ) : null}
            {unreadable.length > 0 ? (
              <Text className="px-1 text-sm text-destructive">
                {gt`Some folders could not be read:
${{ paths: unreadable.join("\n") }}`}
              </Text>
            ) : null}
            {unlinked > 0 ? (
              <View className="items-start gap-2 rounded-xl border border-border bg-surface px-4 py-3">
                <Text className="text-sm text-foreground">
                  {sharedSkillsMissingLinksMessage(unlinked, m)}
                </Text>
                {canEdit ? (
                  <Button
                    label={gt`Repair links`}
                    tone="secondary"
                    size="compact"
                    onPress={() => void repairLinks({ environmentId, input: {} }).then(report)}
                  />
                ) : null}
              </View>
            ) : null}
            {skills.length > 0 ? (
              <View className="rounded-xl border border-border bg-surface px-3.5 py-2.5">
                <RNTextInput
                  value={query}
                  onChangeText={setQuery}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={gt`Search skills…`}
                  className="text-base text-foreground"
                />
              </View>
            ) : null}
            {list.data !== null ? (
              <SettingsSection
                title={gt`Skills`}
                footer={gt`Running sessions keep their skills until they restart.`}
              >
                {visible.length === 0 ? (
                  <Text className="px-4 py-4 text-sm text-foreground-muted">
                    {skills.length === 0 ? gt`No skills yet` : gt`No skills match your search.`}
                  </Text>
                ) : (
                  visible.map((skill, index) => (
                    <View
                      key={skill.name}
                      className="flex-row items-center gap-3 border-border px-4 py-3"
                      style={{
                        borderBottomWidth:
                          index === visible.length - 1 ? 0 : StyleSheet.hairlineWidth,
                      }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => open(skill.name)}
                        className="min-w-0 flex-1 gap-0.5 active:opacity-60"
                      >
                        <Text
                          className="text-base font-t3-medium text-foreground"
                          numberOfLines={1}
                        >
                          {skill.name}
                        </Text>
                        {skill.description ? (
                          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                            {skill.description}
                          </Text>
                        ) : null}
                        {sharedSkillNotes(skill, m).map((note) => (
                          <Text key={note} className="text-xs text-foreground">
                            {note}
                          </Text>
                        ))}
                      </Pressable>
                      <ThemedSwitch
                        accessibilityLabel={skill.name}
                        disabled={!canEdit}
                        value={skill.enabled}
                        onValueChange={(enabled) => {
                          void setEnabled({
                            environmentId,
                            input: { name: skill.name, enabled },
                          }).then(report);
                        }}
                      />
                    </View>
                  ))
                )}
              </SettingsSection>
            ) : list.failure === null ? (
              <Text className="px-1 text-sm text-foreground-muted">
                <T>Loading skills…</T>
              </Text>
            ) : null}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
