"use client";

import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { useI18n } from "@/lib/i18n";
import {
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSegmented,
  type NativeSettings,
} from "./SettingsPrimitives";

type ThinkingLevel = NonNullable<NativeSettings["defaultThinkingLevel"]>;
type AutoThinkingSource = NonNullable<NonNullable<NativeSettings["providers"]>["autoThinkingSource"]>;
type TextVerbosity = NonNullable<NativeSettings["textVerbosity"]>;
type Personality = NonNullable<NativeSettings["personality"]>;

const THINKING_LEVELS: readonly ThinkingLevel[] = [
  "auto",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export function ModelDefaultsPage({
  nativeSettings,
  patchSettings,
  patchSection,
  onHideThinkingBlockChange,
  onOpenRoles,
  embedded = false,
}: {
  nativeSettings: NativeSettings | null;
  patchSettings: (patch: Partial<NativeSettings>) => void;
  patchSection: <K extends keyof NativeSettings>(key: K, patch: Partial<NonNullable<NativeSettings[K]>>) => void;
  onOpenRoles: () => void;
  onHideThinkingBlockChange?: (hide: boolean) => void;
  embedded?: boolean;
}) {
  const { t } = useI18n();
  const onDevice = isEmbeddedCore();
  const thinkingLevel: ThinkingLevel = nativeSettings?.defaultThinkingLevel ?? (onDevice ? "auto" : "high");
  const autoThinkingSource: AutoThinkingSource = nativeSettings?.providers?.autoThinkingSource ?? "classifier";
  const verbosity: TextVerbosity = nativeSettings?.textVerbosity ?? "medium";
  const personality: Personality = nativeSettings?.personality ?? "default";

  return (
    <>
      {!embedded && (
        <SettingsPageHeader
          title={t("settingsConfig.modelDefaults")}
          subtitle={t("settingsConfig.modelDefaultsDesc")}
        />
      )}

      <SettingsGroup title={t("settingsConfig.groupReasoningThinking")}>
        <SettingsRow
          searchId="default-model"
          label={t("settingsConfig.defaultModel")}
          description={t("settingsConfig.defaultModelDesc")}
          scope="Native OMP"
        >
          <button type="button" className="settings-header-btn ui-focus-ring" aria-labelledby="open-omp-model-roles" onClick={onOpenRoles}>
            <span id="open-omp-model-roles">{t("settingsConfig.openOmpSettings")}</span>
          </button>
        </SettingsRow>
        <SettingsRow
          searchId="reasoning"
          layout="stack"
          label={t("settingsConfig.reasoning")}
          description={t("settingsConfig.reasoningDesc")}
          scope="Native OMP"
        >
          <SettingsSegmented<ThinkingLevel>
            size="sm"
            value={thinkingLevel}
            onChange={(nextValue) => patchSettings({ defaultThinkingLevel: nextValue })}
            options={THINKING_LEVELS.map((level) => ({ value: level, label: level }))}
          />
        </SettingsRow>

        {!onDevice && thinkingLevel === "auto" && (
          <SettingsRow
            searchId="auto-thinking-source"
            label={t("settingsConfig.autoThinkingSource")}
            description={t("settingsConfig.autoThinkingSourceDesc")}
            scope="Native OMP"
          >
            <SettingsSegmented<AutoThinkingSource>
              size="sm"
              value={autoThinkingSource}
              onChange={(nextValue) => patchSection("providers", { autoThinkingSource: nextValue })}
              options={[
                { value: "classifier", label: t("settingsConfig.autoThinkingClassifier") },
                { value: "vendor", label: t("settingsConfig.autoThinkingVendor") },
              ]}
            />
          </SettingsRow>
        )}

        <SettingsRow
          searchId="thinking-blocks"
          label={t("settingsConfig.thinkingBlocks")}
          description={t("settingsConfig.thinkingBlocksDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={nativeSettings?.hideThinkingBlock ?? false}
            onChange={(checked) => {
              patchSettings({ hideThinkingBlock: checked });
              onHideThinkingBlockChange?.(checked);
            }}
          />
        </SettingsRow>

        {!onDevice && <SettingsRow
          searchId="external-thinking"
          label={t("settingsConfig.externalThinking")}
          description={t("settingsConfig.externalThinkingDesc")}
          scope="Native OMP"
        >
          <ToggleSwitch
            checked={nativeSettings?.externalThinking ?? false}
            onChange={(checked) => patchSettings({ externalThinking: checked })}
          />
        </SettingsRow>}
      </SettingsGroup>

      {!onDevice && <SettingsGroup title={t("settingsConfig.groupResponseStyle")}>
        <SettingsRow
          searchId="verbosity"
          label={t("settingsConfig.verbosity")}
          description={t("settingsConfig.verbosityDesc")}
          scope="Native OMP"
        >
          <SettingsSegmented<TextVerbosity>
            size="sm"
            value={verbosity}
            onChange={(nextValue) => patchSettings({ textVerbosity: nextValue })}
            options={[
              { value: "low", label: t("settingsConfig.verbosityLow") },
              { value: "medium", label: t("settingsConfig.verbosityMedium") },
              { value: "high", label: t("settingsConfig.verbosityHigh") },
            ]}
          />
        </SettingsRow>

        <SettingsRow
          searchId="personality"
          layout="stack"
          label={t("settingsConfig.personality")}
          description={t("settingsConfig.personalityDesc")}
          scope="Native OMP"
        >
          <SettingsSegmented<Personality>
            size="sm"
            value={personality}
            onChange={(nextValue) => patchSettings({ personality: nextValue })}
            options={[
              { value: "default", label: t("settingsConfig.personalityDefault") },
              { value: "friendly", label: t("settingsConfig.personalityFriendly") },
              { value: "pragmatic", label: t("settingsConfig.personalityPragmatic") },
              { value: "none", label: t("settingsConfig.personalityNone") },
            ]}
          />
        </SettingsRow>
      </SettingsGroup>}
    </>
  );
}
