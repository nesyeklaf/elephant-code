import {
  DEFAULT_UNIFIED_SETTINGS,
  KnowledgeDistillIdleMinutes,
  KnowledgeDistillMinTurns,
  KnowledgePromptTokenBudget,
} from "@t3tools/contracts/settings";
import type { ProviderInstanceId } from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useRef } from "react";

import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
  selectsPlanAgent,
} from "../../modelSelection";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useTextGenerationTargets } from "../../textGenerators";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { ScopedSwitch } from "./ScopedSwitch";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const decodeIdleMinutes = Schema.decodeUnknownOption(KnowledgeDistillIdleMinutes);
const decodeMinTurns = Schema.decodeUnknownOption(KnowledgeDistillMinTurns);
const decodeTokenBudget = Schema.decodeUnknownOption(KnowledgePromptTokenBudget);

function KnowledgeNumberField({
  value,
  mixed,
  min,
  max,
  ariaLabel,
  onCommit,
}: {
  readonly value: number;
  readonly mixed: boolean;
  readonly min: number;
  readonly max: number;
  readonly ariaLabel: string;
  readonly onCommit: (raw: string) => void;
}) {
  const gt = useGT();
  const editedRef = useRef(false);

  return (
    <div className="w-28">
      <Input
        key={`${mixed}:${value}`}
        size="sm"
        type="number"
        min={min}
        max={max}
        step={1}
        aria-label={ariaLabel}
        defaultValue={mixed ? "" : String(value)}
        placeholder={mixed ? gt`Mixed` : String(value)}
        onChange={() => {
          editedRef.current = true;
        }}
        onBlur={(event) => {
          if (!editedRef.current) return;
          editedRef.current = false;
          onCommit(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}

export function KnowledgeSettingsPanel() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const navigate = useNavigate();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment, connectedEnvironments, targets, target } = useSettingsScope();

  const environmentId = environment?.environmentId ?? null;
  const hasServerTargets = connectedEnvironments.length > 0;
  const providersByEnvironment = useEnvironmentProviders();
  const serverProviders =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;

  const mixedKnowledgeModel = useScopedSettingsMixed(["knowledgeModelSelection"]);
  const mixedIdleMinutes = useScopedSettingsMixed(["knowledgeDistillIdleMinutes"]);
  const mixedMinTurns = useScopedSettingsMixed(["knowledgeDistillMinTurns"]);
  const mixedTokenBudget = useScopedSettingsMixed(["knowledgePromptTokenBudget"]);
  const mixedDirectory = useScopedSettingsMixed(["knowledgeDirectory"]);
  const mixedInstructions = useScopedSettingsMixed(["knowledgeInstructions"]);

  const directoryEditedRef = useRef(false);
  const instructionsEditedRef = useRef(false);
  const scopeKey = targets.map((entry) => `${entry.environmentId}:${entry.projectId}`).join(",");

  const textGenerationProviders = serverProviders.filter(
    (provider) => provider.supportsTextGeneration !== false,
  );
  const modelTargets = useTextGenerationTargets({
    environmentId,
    settings,
    providers: textGenerationProviders,
    projectId: target?.projectId ?? null,
    selections: [settings.knowledgeModelSelection, settings.textGenerationModelSelection],
  });
  const modelEntries = modelTargets.entries;
  const enabledInstanceIds = new Set(
    modelEntries
      .filter((entry) => entry.enabled && entry.isAvailable)
      .map((entry) => entry.instanceId),
  );
  const effectiveProviders = modelTargets.providers.filter((provider) =>
    enabledInstanceIds.has(provider.instanceId),
  );
  const defaultModelSelection = resolveAppModelSelectionState(settings, effectiveProviders);
  const usesDedicatedModel = settings.knowledgeModelSelection !== null;
  const activeSelection = resolveAppModelSelectionState(
    {
      ...settings,
      textGenerationModelSelection:
        settings.knowledgeModelSelection ?? settings.textGenerationModelSelection,
    },
    effectiveProviders,
  );
  const canEnableDedicatedModel = modelEntries.some(
    (entry) =>
      entry.instanceId === defaultModelSelection.instanceId && entry.enabled && entry.isAvailable,
  );
  const modelOptionsByInstance = getTextGenerationModelOptionsByInstance(
    settings,
    effectiveProviders,
    activeSelection.instanceId,
    activeSelection.model,
  );
  const modelDisabledReason = useScopedModelDisabledReason(settings, modelEntries, true);
  const activeInstanceEntry = modelEntries.find(
    (entry) => entry.instanceId === activeSelection.instanceId,
  );

  return (
    <SettingsPageContainer>
      <SettingsSection id="artifacts-settings" title={gt`Artifacts`}>
        <SettingsRow
          serverScoped
          settingKeys={["artifactsEnabled"]}
          {...setting("artifacts-enabled")}
          description={gt`Show thread artifacts (plans, walkthroughs, reports, and notes) as cards in the timeline and inspect them in the right panel.`}
          resetAction={
            settings.artifactsEnabled !== DEFAULT_UNIFIED_SETTINGS.artifactsEnabled ? (
              <SettingResetButton
                ariaLabel={gt`Reset thread artifacts to default`}
                onClick={() =>
                  updateSettings({ artifactsEnabled: DEFAULT_UNIFIED_SETTINGS.artifactsEnabled })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["artifactsEnabled"]}
              checked={settings.artifactsEnabled}
              onCheckedChange={(checked) => updateSettings({ artifactsEnabled: Boolean(checked) })}
              aria-label={gt`Enable thread artifacts`}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["artifactsAutoOpenOnFeedback"]}
          {...setting("artifacts-auto-open-on-feedback")}
          description={gt`Open an artifact automatically in the right panel when an agent asks for review on a new revision.`}
          resetAction={
            settings.artifactsAutoOpenOnFeedback !==
            DEFAULT_UNIFIED_SETTINGS.artifactsAutoOpenOnFeedback ? (
              <SettingResetButton
                ariaLabel={gt`Reset artifact auto-open to default`}
                onClick={() =>
                  updateSettings({
                    artifactsAutoOpenOnFeedback:
                      DEFAULT_UNIFIED_SETTINGS.artifactsAutoOpenOnFeedback,
                  })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["artifactsAutoOpenOnFeedback"]}
              checked={settings.artifactsAutoOpenOnFeedback}
              onCheckedChange={(checked) =>
                updateSettings({ artifactsAutoOpenOnFeedback: Boolean(checked) })
              }
              aria-label={gt`Auto-open artifacts requesting review`}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["piBrainAutoLoad"]}
          {...setting("pi-brain-auto-load")}
          description={gt`Automatically load the bundled Pi Brain extension into Pi sessions so Pi can write structured artifacts and read or update knowledge items.`}
          resetAction={
            settings.piBrainAutoLoad !== DEFAULT_UNIFIED_SETTINGS.piBrainAutoLoad ? (
              <SettingResetButton
                ariaLabel={gt`Reset Pi Brain auto-load to default`}
                onClick={() =>
                  updateSettings({ piBrainAutoLoad: DEFAULT_UNIFIED_SETTINGS.piBrainAutoLoad })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["piBrainAutoLoad"]}
              checked={settings.piBrainAutoLoad}
              onCheckedChange={(checked) => updateSettings({ piBrainAutoLoad: Boolean(checked) })}
              aria-label={gt`Auto-load Pi Brain extension`}
            />
          }
        />
      </SettingsSection>

      <SettingsSection id="knowledge-settings" title={gt`Knowledge`}>
        <SettingsRow
          serverScoped
          settingKeys={["knowledgeEnabled"]}
          {...setting("knowledge-enabled")}
          description={gt`Keep durable project and global knowledge items across threads and expose them to agents.`}
          resetAction={
            settings.knowledgeEnabled !== DEFAULT_UNIFIED_SETTINGS.knowledgeEnabled ? (
              <SettingResetButton
                ariaLabel={gt`Reset persistent knowledge to default`}
                onClick={() =>
                  updateSettings({ knowledgeEnabled: DEFAULT_UNIFIED_SETTINGS.knowledgeEnabled })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["knowledgeEnabled"]}
              checked={settings.knowledgeEnabled}
              onCheckedChange={(checked) => updateSettings({ knowledgeEnabled: Boolean(checked) })}
              aria-label={gt`Enable persistent knowledge`}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["knowledgeAutoDistill"]}
          {...setting("knowledge-auto-distill")}
          description={gt`Automatically distill settled threads into project or global knowledge items in the background.`}
          resetAction={
            settings.knowledgeAutoDistill !== DEFAULT_UNIFIED_SETTINGS.knowledgeAutoDistill ? (
              <SettingResetButton
                ariaLabel={gt`Reset automatic knowledge distillation to default`}
                onClick={() =>
                  updateSettings({
                    knowledgeAutoDistill: DEFAULT_UNIFIED_SETTINGS.knowledgeAutoDistill,
                  })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["knowledgeAutoDistill"]}
              checked={settings.knowledgeAutoDistill}
              onCheckedChange={(checked) =>
                updateSettings({ knowledgeAutoDistill: Boolean(checked) })
              }
              aria-label={gt`Auto-distill threads into knowledge`}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["knowledgeModelSelection"]}
          {...setting("knowledge-model-selection")}
          description={gt`Model used by the background knowledge distiller. When off, inherits the environment's text generation model.`}
          control={
            !hasServerTargets ? (
              <span className="text-sm text-muted-foreground">
                <T>Connect an environment to choose its knowledge distillation model.</T>
              </span>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {!usesDedicatedModel && !mixedKnowledgeModel ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Inherit text generation model</T>
                  </span>
                ) : null}
                {(usesDedicatedModel || mixedKnowledgeModel) && !canEnableDedicatedModel ? (
                  <span className="text-sm text-muted-foreground">
                    <T>No text generation providers available.</T>
                  </span>
                ) : null}
                {(usesDedicatedModel || mixedKnowledgeModel) && canEnableDedicatedModel ? (
                  <ProviderModelPicker
                    environmentId={environmentId}
                    activeInstanceId={activeSelection.instanceId}
                    model={activeSelection.model}
                    lockedProvider={null}
                    instanceEntries={modelEntries}
                    modelOptionsByInstance={modelOptionsByInstance}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    triggerAriaLabel={gt`Knowledge distillation model`}
                    {...(mixedKnowledgeModel ? { triggerLabel: gt`Mixed` } : {})}
                    {...(environmentId
                      ? {
                          onOpenProviderSetup: (instanceId: ProviderInstanceId) => {
                            void navigate({
                              to: "/settings/providers",
                              search: { environmentId, instanceId },
                            });
                          },
                        }
                      : {})}
                    getModelDisabledReason={modelDisabledReason}
                    onInstanceModelChange={(instanceId, model) => {
                      const reason = modelDisabledReason(instanceId, model);
                      if (reason) {
                        toastManager.add({
                          type: "error",
                          title: gt`Knowledge model not saved`,
                          description: reason,
                        });
                        return;
                      }
                      updateSettings({
                        knowledgeModelSelection: pickModelSelection(
                          mixedKnowledgeModel ? null : activeSelection,
                          instanceId,
                          model,
                        ),
                      });
                    }}
                  />
                ) : null}
                {usesDedicatedModel &&
                canEnableDedicatedModel &&
                !mixedKnowledgeModel &&
                activeInstanceEntry ? (
                  <TraitsPicker
                    provider={activeInstanceEntry.driverKind}
                    models={activeInstanceEntry.models}
                    model={activeSelection.model}
                    modelOptions={activeSelection.options ?? []}
                    allowPromptInjectedEffort={false}
                    includePlanAgent={selectsPlanAgent(activeSelection.options)}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onModelOptionsChange={(options) =>
                      updateSettings({
                        knowledgeModelSelection: createModelSelection(
                          activeSelection.instanceId,
                          activeSelection.model,
                          options,
                        ),
                      })
                    }
                  />
                ) : null}
                <Switch
                  mixed={mixedKnowledgeModel}
                  checked={mixedKnowledgeModel ? false : usesDedicatedModel}
                  disabled={
                    (mixedKnowledgeModel || !usesDedicatedModel) && !canEnableDedicatedModel
                  }
                  onCheckedChange={(checked) => {
                    if (checked) {
                      const reason = modelDisabledReason(
                        defaultModelSelection.instanceId,
                        defaultModelSelection.model,
                      );
                      if (reason) {
                        toastManager.add({
                          type: "error",
                          title: gt`Knowledge model not saved`,
                          description: reason,
                        });
                        return;
                      }
                    }
                    updateSettings({
                      knowledgeModelSelection: checked
                        ? createModelSelection(
                            defaultModelSelection.instanceId,
                            defaultModelSelection.model,
                            defaultModelSelection.options,
                          )
                        : null,
                    });
                  }}
                  aria-label={gt`Use a dedicated knowledge distillation model`}
                />
              </div>
            )
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["knowledgeDistillIdleMinutes"]}
          mixed={mixedIdleMinutes}
          {...setting("knowledge-distill-idle-minutes")}
          description={gt`Minutes a thread stays idle after settling before automatic distillation runs (1–1440).`}
          resetAction={
            mixedIdleMinutes ||
            settings.knowledgeDistillIdleMinutes !==
              DEFAULT_UNIFIED_SETTINGS.knowledgeDistillIdleMinutes ? (
              <SettingResetButton
                ariaLabel={gt`Reset distillation idle delay to default`}
                onClick={() =>
                  updateSettings({
                    knowledgeDistillIdleMinutes:
                      DEFAULT_UNIFIED_SETTINGS.knowledgeDistillIdleMinutes,
                  })
                }
              />
            ) : null
          }
          control={
            <KnowledgeNumberField
              value={settings.knowledgeDistillIdleMinutes}
              mixed={mixedIdleMinutes}
              min={1}
              max={24 * 60}
              ariaLabel={gt`Distillation idle delay in minutes`}
              onCommit={(raw) => {
                const parsed = decodeIdleMinutes(Number.parseInt(raw, 10));
                if (Option.isNone(parsed)) {
                  toastManager.add({
                    type: "warning",
                    title: gt`Enter a whole number between 1 and 1440`,
                  });
                  return;
                }
                if (mixedIdleMinutes || parsed.value !== settings.knowledgeDistillIdleMinutes) {
                  updateSettings({ knowledgeDistillIdleMinutes: parsed.value });
                }
              }}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["knowledgeDistillMinTurns"]}
          mixed={mixedMinTurns}
          {...setting("knowledge-distill-min-turns")}
          description={gt`Minimum completed turns a thread needs before automatic distillation considers it (1–1000).`}
          resetAction={
            mixedMinTurns ||
            settings.knowledgeDistillMinTurns !==
              DEFAULT_UNIFIED_SETTINGS.knowledgeDistillMinTurns ? (
              <SettingResetButton
                ariaLabel={gt`Reset minimum turns to default`}
                onClick={() =>
                  updateSettings({
                    knowledgeDistillMinTurns: DEFAULT_UNIFIED_SETTINGS.knowledgeDistillMinTurns,
                  })
                }
              />
            ) : null
          }
          control={
            <KnowledgeNumberField
              value={settings.knowledgeDistillMinTurns}
              mixed={mixedMinTurns}
              min={1}
              max={1000}
              ariaLabel={gt`Minimum turns before distillation`}
              onCommit={(raw) => {
                const parsed = decodeMinTurns(Number.parseInt(raw, 10));
                if (Option.isNone(parsed)) {
                  toastManager.add({
                    type: "warning",
                    title: gt`Enter a whole number between 1 and 1000`,
                  });
                  return;
                }
                if (mixedMinTurns || parsed.value !== settings.knowledgeDistillMinTurns) {
                  updateSettings({ knowledgeDistillMinTurns: parsed.value });
                }
              }}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["knowledgePromptTokenBudget"]}
          mixed={mixedTokenBudget}
          {...setting("knowledge-prompt-token-budget")}
          description={gt`Approximate token budget for the knowledge summary index injected at thread start. Set to 0 to omit it from prompts (0–32000).`}
          resetAction={
            mixedTokenBudget ||
            settings.knowledgePromptTokenBudget !==
              DEFAULT_UNIFIED_SETTINGS.knowledgePromptTokenBudget ? (
              <SettingResetButton
                ariaLabel={gt`Reset knowledge prompt token budget to default`}
                onClick={() =>
                  updateSettings({
                    knowledgePromptTokenBudget: DEFAULT_UNIFIED_SETTINGS.knowledgePromptTokenBudget,
                  })
                }
              />
            ) : null
          }
          control={
            <KnowledgeNumberField
              value={settings.knowledgePromptTokenBudget}
              mixed={mixedTokenBudget}
              min={0}
              max={32_000}
              ariaLabel={gt`Knowledge prompt token budget`}
              onCommit={(raw) => {
                const parsed = decodeTokenBudget(Number.parseInt(raw, 10));
                if (Option.isNone(parsed)) {
                  toastManager.add({
                    type: "warning",
                    title: gt`Enter a whole number between 0 and 32000`,
                  });
                  return;
                }
                if (mixedTokenBudget || parsed.value !== settings.knowledgePromptTokenBudget) {
                  updateSettings({ knowledgePromptTokenBudget: parsed.value });
                }
              }}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["knowledgeDirectory"]}
          mixed={mixedDirectory}
          {...setting("knowledge-directory")}
          description={gt`Custom directory for storing knowledge item folders. Leave blank to use the environment's default state directory.`}
          resetAction={
            mixedDirectory ||
            settings.knowledgeDirectory !== DEFAULT_UNIFIED_SETTINGS.knowledgeDirectory ? (
              <SettingResetButton
                ariaLabel={gt`Reset knowledge storage directory to default`}
                onClick={() =>
                  updateSettings({
                    knowledgeDirectory: DEFAULT_UNIFIED_SETTINGS.knowledgeDirectory,
                  })
                }
              />
            ) : null
          }
        >
          <div className="mt-3 max-w-xl pb-3.5">
            <Input
              key={`${scopeKey}:${mixedDirectory}:${settings.knowledgeDirectory ?? ""}`}
              size="sm"
              aria-label={gt`Knowledge storage directory`}
              spellCheck={false}
              defaultValue={mixedDirectory ? "" : (settings.knowledgeDirectory ?? "")}
              placeholder={mixedDirectory ? gt`Mixed` : gt`Default (<stateDir>/knowledge/)`}
              onChange={() => {
                directoryEditedRef.current = true;
              }}
              onBlur={(event) => {
                if (!directoryEditedRef.current) return;
                directoryEditedRef.current = false;
                const trimmed = event.target.value.trim();
                const nextValue = trimmed.length > 0 ? trimmed : null;
                if (mixedDirectory || nextValue !== settings.knowledgeDirectory) {
                  updateSettings({ knowledgeDirectory: nextValue });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          serverScoped
          settingKeys={["knowledgeInstructions"]}
          mixed={mixedInstructions}
          {...setting("knowledge-instructions")}
          description={gt`Extra guidance for the knowledge distiller: what conventions to record, what to ignore, or how to organize items.`}
          resetAction={
            mixedInstructions ||
            settings.knowledgeInstructions !== DEFAULT_UNIFIED_SETTINGS.knowledgeInstructions ? (
              <SettingResetButton
                ariaLabel={gt`Reset knowledge distillation instructions to default`}
                onClick={() =>
                  updateSettings({
                    knowledgeInstructions: DEFAULT_UNIFIED_SETTINGS.knowledgeInstructions,
                  })
                }
              />
            ) : null
          }
        >
          <div className="mt-3 max-w-2xl pb-3.5">
            <Textarea
              dir="auto"
              key={`${scopeKey}:${mixedInstructions}:${settings.knowledgeInstructions}`}
              aria-label={gt`Knowledge distillation instructions`}
              rows={4}
              defaultValue={mixedInstructions ? "" : settings.knowledgeInstructions}
              placeholder={
                mixedInstructions
                  ? gt`Mixed. Enter instructions to apply to all selected targets.`
                  : gt`Focus on durable architecture decisions, test commands, and recurring pitfalls. Skip temporary debugging details.`
              }
              onChange={() => {
                instructionsEditedRef.current = true;
              }}
              onBlur={(event) => {
                if (!instructionsEditedRef.current) return;
                instructionsEditedRef.current = false;
                const value = event.target.value.trim();
                if (mixedInstructions || value !== settings.knowledgeInstructions) {
                  updateSettings({ knowledgeInstructions: value });
                }
              }}
            />
          </div>
        </SettingsRow>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
