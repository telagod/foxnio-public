"use client";

import { ToggleSwitch } from "@/components/ui/ToggleSwitch";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type MutableRefObject } from "react";
import dynamic from "@/lib/dynamic";
import { ArrowLeft, Loader2, Save, Search, X } from "lucide-react";
import { Alert } from "@/components/ui/field";
import { useI18n } from "@/lib/i18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { AppDevicesSetting } from "./AppDevicesSetting";
import { FoxMemoryEditor } from "./FoxBrainPanel";
import { SettingsTabs, type SettingsTab, SETTINGS_CATEGORIES, getNormalizedActive, isSettingsTabAvailable, settingsTabDescriptionKey } from "./SettingsTabs";
import type { AppUpdateInfo } from "./AppUpdateDialog";
import {
  SettingsGroup,
  SettingsHighlightContext,
  SettingsPageHeader,
  SettingsRow,
  SettingsSegmented,
  SettingsStatusStrip,
  type NativeSettings,
} from "./settings/SettingsPrimitives";
import { GeneralSettingsPage } from "./settings/GeneralSettingsPage";
import { IntelligenceSettingsPage } from "./settings/IntelligenceSettingsPage";
import { localNotificationDescriptions, NotificationsSettingsPage } from "./settings/NotificationsSettingsPage";
import { SafetySettingsPage } from "./settings/SafetySettingsPage";
import { SystemSettingsPage } from "./settings/SystemSettingsPage";
import type { ModelsSection } from "./ModelsConfig";
const SettingsTabLoading = () => {
  const { t } = useI18n();
  return <div role="status" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>{t("settingsConfig.loadingSettings")}</div>;
};
const ModelsConfig = dynamic(() => import("./ModelsConfig").then((module) => module.ModelsConfig), { loading: SettingsTabLoading });
const SkillsConfig = dynamic(() => import("./SkillsConfig").then((module) => module.SkillsConfig), { loading: SettingsTabLoading });
const PluginsConfig = dynamic(() => import("./PluginsConfig").then((module) => module.PluginsConfig), { loading: SettingsTabLoading });
const McpConfig = dynamic(() => import("./McpConfig").then((module) => module.McpConfig), { loading: SettingsTabLoading });
const AgentsConfig = dynamic(() => import("./AgentsConfig").then((module) => module.AgentsConfig), { loading: SettingsTabLoading });
const HostsConfig = dynamic(() => import("./HostsConfig").then((module) => module.HostsConfig), { loading: SettingsTabLoading });
const UsageConfig = dynamic(() => import("./UsageConfig").then((module) => module.UsageConfig), { loading: SettingsTabLoading });
const FoxSettingsConfig = dynamic(() => import("./FoxSettingsConfig").then((module) => module.FoxSettingsConfig), { loading: SettingsTabLoading });

const chipStyle = {
  fontSize: 10,
  padding: "1px 6px",
  borderRadius: 4,
  background: "var(--bg-subtle)",
  color: "var(--text-muted)",
  fontWeight: 500,
} as const;

type SearchResult = {
  id: string;
  kind: "category" | "setting";
  tab: SettingsTab;
  modelsSection?: ModelsSection;
  label: string;
  description: string;
  scope?: string;
  section?: string;
};

type SettingIndexEntry = {
  id: string;
  tab: SettingsTab;
  modelsSection?: ModelsSection;
  sectionKey: string;
  labelKey: string;
  descKey: string;
  fallbackSection: string;
  fallbackLabel: string;
  fallbackDesc: string;
  scope?: "UI" | "Native OMP" | "Workspace";
};

function isDeviceSetting({ tab, id }: SettingIndexEntry): boolean {
  if (tab === "notifications") return id in localNotificationDescriptions;
  if (tab === "general") return id !== "word-completion" && id !== "browser-transport";
  if (tab === "usage") return true;
  return ["app-connection", "approval-mode", "bash-override", "composer-model-picker", "default-model", "reasoning", "thinking-blocks"].includes(id);
}

const SETTING_INDEX: SettingIndexEntry[] = [
  // Interface & Behavior
  { id: "appearance", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.appearance", descKey: "settingsConfig.themePalette", fallbackSection: "Interface & Behavior", fallbackLabel: "Appearance", fallbackDesc: "Switch between Light, Dark, or System appearance and curated palettes.", scope: "UI" },
  { id: "language", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.language", descKey: "settingsConfig.languageDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Interface Language", fallbackDesc: "Choose the display language for FOXNIO menus, dialogs, and labels.", scope: "UI" },
  { id: "completion-sound", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.completionSound", descKey: "settingsConfig.completionSoundDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Completion sound", fallbackDesc: "Play a tone when the agent completes a run.", scope: "UI" },
  { id: "keep-tool-calls-collapsed", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.keepToolCallsCollapsed", descKey: "settingsConfig.keepToolCallsCollapsedDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Keep tool calls collapsed", fallbackDesc: "Show only compact headers while tools execute.", scope: "UI" },
  { id: "expand-thinking-by-default", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.expandThinkingByDefault", descKey: "settingsConfig.expandThinkingByDefaultDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Expand thinking blocks by default", fallbackDesc: "Open every thinking block as it appears, including while it streams, and keep it out of Process details so reasoning is readable without clicking each one. Collapsing a block by hand still works.", scope: "UI" },
  { id: "hide-tool-activity", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.hideToolActivity", descKey: "settingsConfig.hideToolActivityDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Hide tool activity while working", fallbackDesc: "Fold a running turn's tool calls into one Process details row, the same way a finished turn folds them. Expand the row to see each call and its result.", scope: "UI" },
  { id: "show-tool-calls-unfolded", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.showToolCallsUnfolded", descKey: "settingsConfig.showToolCallsUnfoldedDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Show tool calls outside Process details", fallbackDesc: "Keep each tool call's row visible in the transcript instead of folding it into Process details. Whether the row opens is still set by \"Keep tool calls collapsed\".", scope: "UI" },
  { id: "never-fold-activity", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.neverFoldActivity", descKey: "settingsConfig.neverFoldActivityDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Never fold tool activity", fallbackDesc: "Show thinking, tool calls and notices as their own rows in every turn instead of folding them into Process details. Overrides \"Hide tool activity while working\".", scope: "UI" },
  { id: "open-url-automatically", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.openUrlAutomatically", descKey: "settingsConfig.openUrlAutomaticallyDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Open agent links without asking", fallbackDesc: "Links the agent opens from the session you are viewing open in a new tab right away. Links from other sessions always ask first. Your browser may still block pop-ups.", scope: "UI" },
  { id: "scope-native-select-all", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.scopeNativeSelectAll", descKey: "settingsConfig.scopeNativeSelectAllDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Scope native Select All (experimental)", fallbackDesc: "Limit whole-page selections from browser or touch menus to the active message, chat, or file. May also narrow deliberate whole-page selections. Turn off if selection handles or menus misbehave. Keyboard shortcuts are unaffected.", scope: "UI" },
  { id: "tts-autoplay", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.ttsAutoplay", descKey: "settingsConfig.ttsAutoplayDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Auto-read assistant responses", fallbackDesc: "Automatically read aloud new assistant replies when completed.", scope: "UI" },
  { id: "tts-voice", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.ttsVoice", descKey: "settingsConfig.ttsVoiceDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Speech Voice", fallbackDesc: "Select the browser voice for text-to-speech reading.", scope: "UI" },
  { id: "provider-usage", tab: "providers", sectionKey: "settingsTabs.providers.label", labelKey: "settingsConfig.providerUsage", descKey: "settingsConfig.providerUsageDesc", fallbackSection: "Models & Providers", fallbackLabel: "Provider usage limits", fallbackDesc: "View quota and rate limits for connected provider plans.", scope: "UI" },
  { id: "chat-font-size", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.chatFontSize", descKey: "settingsConfig.chatFontSizeDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Chat Font Size", fallbackDesc: "Adjust text size for conversation messages, code blocks, and markdown output.", scope: "UI" },
  { id: "ui-scale", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.uiScale", descKey: "settingsConfig.uiScaleDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Interface Scale", fallbackDesc: "Adjust overall UI zoom and display density across sidebars, dialogs, buttons, and toolbars.", scope: "UI" },
  { id: "touch-targets", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.touchTargets", descKey: "settingsConfig.touchTargetsDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Touch Targets", fallbackDesc: "Adjust interactive target sizes for buttons and toolbar controls.", scope: "UI" },
  { id: "message-during-active-run", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.messageDuringActiveRun", descKey: "settingsConfig.messageDuringActiveRunDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Message during active run", fallbackDesc: "What composer does on submit while agent runs. Steer interrupts; Queue follow-up delivers after finish.", scope: "UI" },
  { id: "word-completion", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.wordCompletion", descKey: "settingsConfig.wordCompletionDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Word completion", fallbackDesc: "Ghost text from omp's word prediction; Tab or → accepts. Auto enables it only with a mouse or trackpad (not on touch keyboards).", scope: "UI" },
  { id: "browser-transport", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.browserTransport", descKey: "settingsConfig.browserTransportDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Browser connection", fallbackDesc: "How browsers receive live updates and send chat commands: one WebSocket that picks up where it left off after a dropped connection (the default), or server-sent events + HTTP. A browser whose proxy blocks WebSockets falls back to server-sent events on its own. Every open browser switches within a few seconds.", scope: "UI" },
  { id: "connection-diagnostics", tab: "general", sectionKey: "settingsConfig.interfaceBehavior", labelKey: "settingsConfig.connectionDiagnostics", descKey: "settingsConfig.connectionDiagnosticsDesc", fallbackSection: "Interface & Behavior", fallbackLabel: "Show connection diagnostics", fallbackDesc: "Adds a Connection tab to the right panel showing the connection this browser uses (WebSocket or server-sent events), its status and delivery latency statistics. Applies to this browser only.", scope: "UI" },
  // Tool Safety & Permissions
  { id: "approval-mode", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.approvalMode", descKey: "settingsConfig.approvalModeDesc", fallbackSection: "Safety & Permissions", fallbackLabel: "Approval Mode", fallbackDesc: "Choose when OMP asks before tool calls.", scope: "Native OMP" },
  { id: "bash-override", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.bashOverride", descKey: "settingsConfig.bashOverrideDesc", fallbackSection: "Safety & Permissions", fallbackLabel: "Bash Override", fallbackDesc: "Override default approval policy specifically for terminal commands.", scope: "Native OMP" },
  { id: "extension-tool-requests", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.extensionToolRequests", descKey: "settingsConfig.extensionToolRequestsDesc", fallbackSection: "Safety & Permissions", fallbackLabel: "Extension Tool Requests", fallbackDesc: "Automatically approve extension tool authorization requests.", scope: "Native OMP" },
  { id: "agent-tools-cross-session", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.agentTools", descKey: "settingsConfig.agentToolsDesc", fallbackSection: "Safety & Permissions", fallbackLabel: "Agent tools (cross-session)", fallbackDesc: "Allow cross-session tools and GitHub tools for watching and reading issues and pull requests, writing comments and threads, and managing Actions workflow runs. Requires the GitHub CLI (gh) installed and logged in on this server.", scope: "UI" },
  { id: "agent-tool-chain-depth", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.agentToolChainDepth", descKey: "settingsConfig.agentToolChainDepthDesc", fallbackSection: "System", fallbackLabel: "Agent-to-agent chain limit", fallbackDesc: "How many times sessions may pass a message on to each other with new_session or send_to_session before the chain is stopped as a loop. A message you send to a session starts its count again. 0 turns the limit off; the rate limit of 20 calls a minute per session still applies." },
  { id: "agent-messages-unasked", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.agentMessagesUnasked", descKey: "settingsConfig.agentMessagesUnaskedDesc", fallbackSection: "System", fallbackLabel: "Allow agent messages from other hosts without asking", fallbackDesc: "Let sessions on another host send messages with send_to_session to sessions on this machine, or on a host that does not allow agent starts, without a confirmation each time. Off: each such message asks in the sending session first." },
  { id: "github-writes-unasked", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.githubWritesUnasked", descKey: "settingsConfig.githubWritesUnaskedDesc", fallbackSection: "Safety & Permissions", fallbackLabel: "Allow agent GitHub writes without asking", fallbackDesc: "Let agents post comments, reply in review threads and resolve threads through this server's gh login without a confirmation each time. Off: each of those comment and thread writes asks in the session first.", scope: "UI" },
  { id: "github-actions-dispatch", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.githubActionsDispatch", descKey: "settingsConfig.githubActionsDispatchDesc", fallbackSection: "Safety & Permissions", fallbackLabel: "Dispatch workflows", fallbackDesc: "Choose whether agents may start GitHub Actions workflows.", scope: "UI" },
  { id: "github-actions-cancel", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.githubActionsCancel", descKey: "settingsConfig.githubActionsCancelDesc", fallbackSection: "Safety & Permissions", fallbackLabel: "Cancel workflow runs", fallbackDesc: "Choose whether agents may cancel running GitHub Actions workflows.", scope: "UI" },
  { id: "github-actions-rerun", tab: "safety", sectionKey: "settingsConfig.toolSafetyApprovals", labelKey: "settingsConfig.githubActionsRerun", descKey: "settingsConfig.githubActionsRerunDesc", fallbackSection: "Safety & Permissions", fallbackLabel: "Rerun workflow runs", fallbackDesc: "Choose whether agents may rerun GitHub Actions workflow runs.", scope: "UI" },
  // Models & Providers
  { id: "advisor-enabled", tab: "providers", modelsSection: "roles", sectionKey: "settingsTabs.providers.label", labelKey: "settingsConfig.advisorEnabled", descKey: "settingsConfig.advisorEnabledDesc", fallbackSection: "Models & Providers", fallbackLabel: "Enable Advisor", fallbackDesc: "New sessions start with Advisor on. The advisor reviews the work independently without changing code.", scope: "Native OMP" },
  { id: "composer-model-picker", tab: "providers", modelsSection: "roles", sectionKey: "settingsTabs.providers.label", labelKey: "modelsConfig.navComposerPicker", descKey: "modelsConfig.composerPickerDesc", fallbackSection: "Models & Providers", fallbackLabel: "Composer model picker", fallbackDesc: "Choose which models appear in the chat composer selector.", scope: "UI" },
  { id: "default-model", tab: "models", modelsSection: "defaults", sectionKey: "settingsTabs.providers.label", labelKey: "settingsConfig.defaultModel", descKey: "settingsConfig.defaultModelDesc", fallbackSection: "AI Model Defaults", fallbackLabel: "Default AI Model", fallbackDesc: "Choose the default model in OMP model roles.", scope: "Native OMP" },
  { id: "reasoning", tab: "models", modelsSection: "defaults", sectionKey: "settingsTabs.providers.label", labelKey: "settingsConfig.reasoning", descKey: "settingsConfig.reasoningDesc", fallbackSection: "Models & Providers", fallbackLabel: "Reasoning", fallbackDesc: "Default effort level for thinking-capable models.", scope: "Native OMP" },
  { id: "auto-thinking-source", tab: "models", modelsSection: "defaults", sectionKey: "settingsTabs.providers.label", labelKey: "settingsConfig.autoThinkingSource", descKey: "settingsConfig.autoThinkingSourceDesc", fallbackSection: "Models & Providers", fallbackLabel: "Auto Thinking Source", fallbackDesc: "Choose prompt classification or the publisher default with omp fallback.", scope: "Native OMP" },
  { id: "verbosity", tab: "models", modelsSection: "defaults", sectionKey: "settingsTabs.providers.label", labelKey: "settingsConfig.verbosity", descKey: "settingsConfig.verbosityDesc", fallbackSection: "Models & Providers", fallbackLabel: "Verbosity", fallbackDesc: "Response detail level for supporting providers.", scope: "Native OMP" },
  { id: "personality", tab: "models", modelsSection: "defaults", sectionKey: "settingsTabs.providers.label", labelKey: "settingsConfig.personality", descKey: "settingsConfig.personalityDesc", fallbackSection: "Models & Providers", fallbackLabel: "Personality", fallbackDesc: "Style included in OMP's system prompt.", scope: "Native OMP" },
  { id: "thinking-blocks", tab: "models", modelsSection: "defaults", sectionKey: "settingsTabs.providers.label", labelKey: "settingsConfig.thinkingBlocks", descKey: "settingsConfig.thinkingBlocksDesc", fallbackSection: "Models & Providers", fallbackLabel: "Hide Thinking Blocks", fallbackDesc: "Hide model reasoning from output view.", scope: "Native OMP" },
  { id: "external-thinking", tab: "models", modelsSection: "defaults", sectionKey: "settingsTabs.providers.label", labelKey: "settingsConfig.externalThinking", descKey: "settingsConfig.externalThinkingDesc", fallbackSection: "Models & Providers", fallbackLabel: "External Thinking", fallbackDesc: "Private scratchpad reasoning via think tool.", scope: "Native OMP" },
  { id: "native-registry", tab: "models", modelsSection: "defaults", sectionKey: "settingsTabs.providers.label", labelKey: "modelsConfig.nativeRegistryTitle", descKey: "modelsConfig.nativeRegistryDesc", fallbackSection: "Models & Providers", fallbackLabel: "Native OMP Model Registry", fallbackDesc: "These settings affect the models OMP itself can resolve. They are saved in ~/.omp/agent/config.yml, unlike the Composer picker.", scope: "Native OMP" },
  // Agents & Policy: Context Compaction
  { id: "automatic-compaction", tab: "intelligence", sectionKey: "settingsConfig.contextCompaction", labelKey: "settingsConfig.automaticCompaction", descKey: "settingsConfig.automaticCompactionDesc", fallbackSection: "Context Compaction", fallbackLabel: "Automatic Compaction", fallbackDesc: "Compact context before model context limit is hit.", scope: "Native OMP" },
  { id: "continue-after-compaction", tab: "intelligence", sectionKey: "settingsConfig.contextCompaction", labelKey: "settingsConfig.continueAfterCompaction", descKey: "settingsConfig.continueAfterCompactionDesc", fallbackSection: "Context Compaction", fallbackLabel: "Continue After Compaction", fallbackDesc: "Resume task execution after compaction completes.", scope: "Native OMP" },
  { id: "compaction-method-order", tab: "intelligence", sectionKey: "settingsConfig.contextCompaction", labelKey: "settingsConfig.compactionMethodOrder", descKey: "settingsConfig.compactionMethodOrderDesc", fallbackSection: "Context Compaction", fallbackLabel: "Compaction Method Order", fallbackDesc: "Preferred fallback order for automatic context maintenance; unavailable or failed methods advance to the next choice.", scope: "Native OMP" },
  { id: "compact-mid-turn", tab: "intelligence", sectionKey: "settingsConfig.contextCompaction", labelKey: "settingsConfig.compactMidTurn", descKey: "settingsConfig.compactMidTurnDesc", fallbackSection: "Context Compaction", fallbackLabel: "Compact Mid-Turn", fallbackDesc: "Check context limits between tool execution steps.", scope: "Native OMP" },
  // Agents & Policy: Memory & Auto-Learn
  { id: "memory-backend", tab: "intelligence", sectionKey: "settingsConfig.memoryAutoLearn", labelKey: "settingsConfig.memoryBackend", descKey: "settingsConfig.memoryBackendDesc", fallbackSection: "Memory & Auto-Learn", fallbackLabel: "Memory Backend", fallbackDesc: "Where durable knowledge is stored across sessions.", scope: "Native OMP" },
  { id: "enable-auto-learn", tab: "intelligence", sectionKey: "settingsConfig.memoryAutoLearn", labelKey: "settingsConfig.enableAutoLearn", descKey: "settingsConfig.enableAutoLearnDesc", fallbackSection: "Memory & Auto-Learn", fallbackLabel: "Enable Auto-Learn", fallbackDesc: "Capture reusable lessons after completed runs.", scope: "Native OMP" },
  { id: "private-capture-turn", tab: "intelligence", sectionKey: "settingsConfig.memoryAutoLearn", labelKey: "settingsConfig.privateCaptureTurn", descKey: "settingsConfig.privateCaptureTurnDesc", fallbackSection: "Memory & Auto-Learn", fallbackLabel: "Private Capture Turn", fallbackDesc: "Run private lesson-capture turn at completion.", scope: "Native OMP" },
  { id: "memory-scope", tab: "intelligence", sectionKey: "settingsConfig.memoryAutoLearn", labelKey: "settingsConfig.memoryScope", descKey: "settingsConfig.memoryScopeDesc", fallbackSection: "Memory & Auto-Learn", fallbackLabel: "Memory Scope", fallbackDesc: "Scoping for Mnemopi knowledge storage.", scope: "Native OMP" },
  { id: "recall-on-session-start", tab: "intelligence", sectionKey: "settingsConfig.memoryAutoLearn", labelKey: "settingsConfig.recallOnSessionStart", descKey: "settingsConfig.recallOnSessionStartDesc", fallbackSection: "Memory & Auto-Learn", fallbackLabel: "Recall on Session Start", fallbackDesc: "Load relevant memories into first turn.", scope: "Native OMP" },
  { id: "retain-completed-turns", tab: "intelligence", sectionKey: "settingsConfig.memoryAutoLearn", labelKey: "settingsConfig.retainCompletedTurns", descKey: "settingsConfig.retainCompletedTurnsDesc", fallbackSection: "Memory & Auto-Learn", fallbackLabel: "Retain Completed Turns", fallbackDesc: "Store completed conversation turns in memory.", scope: "Native OMP" },
  // Agents & Policy: Automatic Retry & Fallback
  { id: "automatic-retry", tab: "intelligence", sectionKey: "settingsConfig.automaticRetry", labelKey: "settingsConfig.retryToggle", descKey: "settingsConfig.retryToggleDesc", fallbackSection: "Automatic Retry", fallbackLabel: "Automatic Retry", fallbackDesc: "Retry failed turns automatically.", scope: "Native OMP" },
  { id: "continue-after-usage-reset", tab: "intelligence", sectionKey: "settingsConfig.automaticRetry", labelKey: "settingsConfig.continueAfterUsageReset", descKey: "settingsConfig.continueAfterUsageResetDesc", fallbackSection: "Automatic Retry", fallbackLabel: "Continue automatically when a usage limit resets", fallbackDesc: "When a turn stops on a usage limit, send a continuation message once the limit resets.", scope: "Native OMP" },
  { id: "max-attempts", tab: "intelligence", sectionKey: "settingsConfig.automaticRetry", labelKey: "settingsConfig.maxAttempts", descKey: "settingsConfig.maxAttemptsDesc", fallbackSection: "Automatic Retry", fallbackLabel: "Max Attempts", fallbackDesc: "Retry limit before giving up.", scope: "Native OMP" },
  { id: "model-fallback", tab: "intelligence", sectionKey: "settingsConfig.automaticRetry", labelKey: "settingsConfig.modelFallback", descKey: "settingsConfig.modelFallbackDesc", fallbackSection: "Automatic Retry", fallbackLabel: "Model Fallback", fallbackDesc: "Fall back to alternative model when retries exhaust.", scope: "Native OMP" },
  { id: "fallback-revert-policy", tab: "intelligence", sectionKey: "settingsConfig.automaticRetry", labelKey: "modelsConfig.returnToPrimary", descKey: "settingsConfig.fallbackRevertPolicyDesc", fallbackSection: "Automatic Retry", fallbackLabel: "Return to Primary", fallbackDesc: "Choose when OMP switches back to the primary model after a fallback.", scope: "Native OMP" },
  { id: "fallback-chains", tab: "intelligence", sectionKey: "settingsConfig.automaticRetry", labelKey: "settingsConfig.fallbackChainsTitle", descKey: "settingsConfig.fallbackChainsDesc", fallbackSection: "Automatic Retry", fallbackLabel: "Role fallback chains", fallbackDesc: "Configure ordered fallback models and thinking levels per role.", scope: "Native OMP" },
  // Agents
  { id: "agent-roster", tab: "agents", sectionKey: "settingsConfig.agentsTitle", labelKey: "settingsTabs.agents.label", descKey: "settingsTabs.agents.description", fallbackSection: "Agents", fallbackLabel: "Agent roster", fallbackDesc: "Browse enabled agents filtered by name and source.", scope: "Native OMP" },
  { id: "agent-model", tab: "agents", sectionKey: "settingsConfig.agentsTitle", labelKey: "agentsConfig.modelRoles", descKey: "modelsConfig.modelRolesDesc", fallbackSection: "Agents", fallbackLabel: "Agent model", fallbackDesc: "Model mapping and reasoning effort per agent role.", scope: "Native OMP" },
  { id: "agent-tools", tab: "agents", sectionKey: "settingsConfig.agentsTitle", labelKey: "agentsConfig.tools", descKey: "settingsTabs.agents.description", fallbackSection: "Agents", fallbackLabel: "Agent tools", fallbackDesc: "Allowed tools and delegated task prompt per agent.", scope: "Native OMP" },
  // FOX
  { id: "fox-memory", tab: "fox", sectionKey: "settingsConfig.foxTitle", labelKey: "ompMemory.title", descKey: "ompMemory.description", fallbackSection: "FOX", fallbackLabel: "OMP Native Memory (Mnemopi)", fallbackDesc: "Inspect and manage Mnemopi SQLite memory banks under ~/.omp/agent.", scope: "Native OMP" },
  { id: "fox-rules", tab: "fox", sectionKey: "settingsConfig.foxTitle", labelKey: "fox.settings.rulesTitle", descKey: "fox.settings.rulesDesc", fallbackSection: "FOX", fallbackLabel: "Custom Rules & Read-Only Locks", fallbackDesc: "Manage workspace write permissions and read-only locks while keeping Tier 3 invariants locked.", scope: "UI" },
  { id: "fox-routines", tab: "fox", sectionKey: "settingsConfig.foxTitle", labelKey: "fox.settings.routinesTitle", descKey: "fox.settings.routinesDesc", fallbackSection: "FOX", fallbackLabel: "Declarative Routines", fallbackDesc: "Tier 1 Read-Only schedules and event checks replacing continuous polling.", scope: "UI" },
  { id: "fox-quiet-hours", tab: "fox", sectionKey: "settingsConfig.foxTitle", labelKey: "fox.settings.attentionTitle", descKey: "fox.settings.attentionDesc", fallbackSection: "FOX", fallbackLabel: "Quiet Hours & Attention Budget", fallbackDesc: "Cap daily proactive digests and configure quiet hours without blocking Missions.", scope: "UI" },
  { id: "fox-roster", tab: "fox", sectionKey: "settingsConfig.foxTitle", labelKey: "fox.settings.rosterTitle", descKey: "fox.settings.rosterDesc", fallbackSection: "FOX", fallbackLabel: "FOX Roster (v2.5)", fallbackDesc: "Configure multi-persona engineering teammate profiles.", scope: "UI" },
  // Extensions & Tools
  { id: "load-project-mcp-servers", tab: "mcp", sectionKey: "settingsConfig.extensionsTools", labelKey: "settingsConfig.loadProjectMcp", descKey: "settingsConfig.loadProjectMcpDesc", fallbackSection: "Extensions & Tools", fallbackLabel: "Load Project MCP Servers", fallbackDesc: "Allow project-root MCP configuration to be discovered.", scope: "Native OMP" },
  { id: "render-mcp-markdown", tab: "mcp", sectionKey: "settingsConfig.extensionsTools", labelKey: "settingsConfig.renderMcpMarkdown", descKey: "settingsConfig.renderMcpMarkdownDesc", fallbackSection: "Extensions & Tools", fallbackLabel: "Render MCP Markdown", fallbackDesc: "Render non-JSON MCP results as Markdown in transcript.", scope: "Native OMP" },
  { id: "mcp-resource-updates", tab: "mcp", sectionKey: "settingsConfig.extensionsTools", labelKey: "settingsConfig.mcpResourceUpdates", descKey: "settingsConfig.mcpResourceUpdatesDesc", fallbackSection: "Extensions & Tools", fallbackLabel: "MCP Resource Updates", fallbackDesc: "Inject server resource updates into conversation.", scope: "Native OMP" },
  // Usage & Analytics
  { id: "usage-summary", tab: "usage", sectionKey: "settingsTabs.usage.label", labelKey: "usageConfig.title", descKey: "settingsTabs.usage.description", fallbackSection: "Usage", fallbackLabel: "Usage & Analytics", fallbackDesc: "Tokens, costs, cache analytics, and model breakdown", scope: "UI" },
  { id: "token-cost", tab: "usage", sectionKey: "settingsTabs.usage.label", labelKey: "usageConfig.rawTokenCost", descKey: "usageConfig.billedAtFullRate", fallbackSection: "Usage", fallbackLabel: "Raw Token Cost", fallbackDesc: "Token expenditure across providers and models", scope: "UI" },
  { id: "cache-savings", tab: "usage", sectionKey: "settingsTabs.usage.label", labelKey: "usageConfig.cacheSavings", descKey: "usageConfig.costQuality", fallbackSection: "Usage", fallbackLabel: "Cache Savings", fallbackDesc: "Prompt caching savings and cost quality breakdown", scope: "UI" },
  { id: "model-breakdown", tab: "usage", sectionKey: "settingsTabs.usage.label", labelKey: "usageConfig.breakdown", descKey: "usageConfig.model", fallbackSection: "Usage", fallbackLabel: "Model Breakdown", fallbackDesc: "Historical token usage and cost per model, day, and project", scope: "UI" },
  // System & Hosts
  { id: "app-connection", tab: "system", sectionKey: "settingsTabs.system.label", labelKey: "settingsConfig.appConnectionTitle", descKey: "settingsConfig.appConnectionDesc", fallbackSection: "System & Hosts", fallbackLabel: "Manage Connection", fallbackDesc: "Switch between local OMP and a remote server." },
  { id: "omp-agent-dirs", tab: "system", sectionKey: "settingsConfig.systemUpdates", labelKey: "ompAgentDirs.title", descKey: "ompAgentDirs.description", fallbackSection: "System & Hosts", fallbackLabel: "OMP Session & Data Directories", fallbackDesc: "Automatically detects OMP agent directories and merges or switches session history.", scope: "UI" },
  { id: "auto-resume-sessions", tab: "system", sectionKey: "settingsConfig.systemUpdates", labelKey: "settingsConfig.autoResumeSessions", descKey: "settingsConfig.autoResumeSessionsDesc", fallbackSection: "System & Hosts", fallbackLabel: "Resume running sessions after a restart", fallbackDesc: "When FOXNIO restarts while agents are working, restart those sessions and tell each agent: \"Session interrupted and resumed. Continue as you would have done without the interruption.\" Work in progress at the moment of the restart, such as a running command, is lost." },
  { id: "upload-retention", tab: "system", sectionKey: "settingsConfig.systemUpdates", labelKey: "settingsConfig.uploadRetention", descKey: "settingsConfig.uploadRetentionDesc", fallbackSection: "System & Hosts", fallbackLabel: "Delete sent uploads after", fallbackDesc: "Files attached As file are deleted from each session's local://uploads folder on every host, archived sessions included, once they are this old. Never keeps them for ever." },
  { id: "agent-env", tab: "system", sectionKey: "settingsConfig.systemUpdates", labelKey: "settingsConfig.agentEnv", descKey: "settingsConfig.agentEnvDesc", fallbackSection: "System & Hosts", fallbackLabel: "Agent environment variables", fallbackDesc: "Extra environment variables passed to the omp process, one KEY=VALUE per line. Applied to sessions started after saving.", scope: "UI" },
  { id: "windows-service-autostart", tab: "system", sectionKey: "settingsConfig.windowsServiceTitle", labelKey: "settingsConfig.windowsServiceAutostart", descKey: "settingsConfig.windowsServiceAutostartDesc", fallbackSection: "Windows Background Service & System Tray", fallbackLabel: "Start with Windows", fallbackDesc: "Launch background service quietly in system tray when logging into Windows.", scope: "UI" },
  { id: "windows-service-shortcuts", tab: "system", sectionKey: "settingsConfig.windowsServiceTitle", labelKey: "settingsConfig.windowsServiceInstallBtn", descKey: "settingsConfig.windowsServiceDesc", fallbackSection: "Windows Background Service & System Tray", fallbackLabel: "Install Service & Shortcuts", fallbackDesc: "Manage background service execution, system tray monitor, Windows logon autostart, and Desktop shortcuts.", scope: "UI" },
  { id: "linked-hosts", tab: "hosts", sectionKey: "hostsConfig.title", labelKey: "hostsConfig.title", descKey: "settingsConfig.linkedHostsSearchDesc", fallbackSection: "System & Hosts", fallbackLabel: "Linked hosts", fallbackDesc: "Manage linked machines, cluster membership, and host software updates.", scope: "UI" },
  // Notifications
  { id: "notifications-enable", tab: "notifications", sectionKey: "notifications.title", labelKey: "notifications.enable", descKey: "notifications.enableDesc", fallbackSection: "Notifications", fallbackLabel: "Enable notifications", fallbackDesc: "Asks the browser for permission to show notifications.", scope: "UI" },
  { id: "notifications-completed", tab: "notifications", sectionKey: "notifications.title", labelKey: "notifications.typeCompleted", descKey: "notifications.typeCompletedDesc", fallbackSection: "Notifications", fallbackLabel: "Task finished", fallbackDesc: "A prompt and the background work it started are done. Subagents never notify.", scope: "UI" },
  { id: "notifications-input", tab: "notifications", sectionKey: "notifications.title", labelKey: "notifications.typeInput", descKey: "notifications.typeInputDesc", fallbackSection: "Notifications", fallbackLabel: "Waiting for input", fallbackDesc: "The agent asks a question or needs an approval.", scope: "UI" },
  { id: "notifications-error", tab: "notifications", sectionKey: "notifications.title", labelKey: "notifications.typeError", descKey: "notifications.typeErrorDesc", fallbackSection: "Notifications", fallbackLabel: "Run failed", fallbackDesc: "A run stops with an error after retries and fallbacks, or the omp process exits.", scope: "UI" },
  { id: "notifications-modelSwitch", tab: "notifications", sectionKey: "notifications.title", labelKey: "notifications.typeModelSwitch", descKey: "notifications.typeModelSwitchDesc", fallbackSection: "Notifications", fallbackLabel: "Model switched automatically", fallbackDesc: "omp switches models on its own: a fallback after a refusal, rate limit, or usage limit, or a prewalk / plan hand-off.", scope: "UI" },
  { id: "notifications-when-active", tab: "notifications", sectionKey: "notifications.title", labelKey: "notifications.whenActive", descKey: "notifications.whenActiveDesc", fallbackSection: "Notifications", fallbackLabel: "When I'm using FOXNIO in another tab", fallbackDesc: "Nothing is shown for the session you are viewing.", scope: "UI" },
];

function SearchResultsList({ results, query, onSelect }: { results: SearchResult[]; query: string; onSelect: (result: SearchResult) => void }) {
  const { t, tn } = useI18n();
  const isMobile = useIsMobile();
  const formatScope = (s?: string) => {
    if (s === "UI") return t("settingsConfig.chipUI");
    if (s === "Native OMP") return t("settingsConfig.chipNativeOMP");
    if (s === "Workspace") return t("settingsConfig.chipWorkspace");
    return s;
  };

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: "auto", background: "var(--bg)", padding: isMobile ? "16px 14px 32px" : "32px 24px 64px" }}>
      <div className="settings-panel-inner" style={{ gap: 12 }}>
        <div style={{ fontSize: "var(--text-md)", color: "var(--text-muted)", marginBottom: 4 }}>
          {results.length === 0 ? t("settingsConfig.noSettingsMatch", { query }) : tn("settingsConfig.searchResults", results.length, { count: results.length, query })}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%" }}>
          {results.map((result) => (
            <button
              key={result.id}
              type="button"
              onClick={() => onSelect(result)}
              className="settings-card"
              style={{
                textAlign: "left",
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                gap: 4,
                padding: "14px 18px",
                width: "100%",
                boxSizing: "border-box",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text)" }}>{result.label}</span>
                {result.kind === "category" && (
                  <span style={chipStyle}>{t("settingsConfig.chipSection")}</span>
                )}
                {result.scope && (
                  <span style={chipStyle}>{formatScope(result.scope)}</span>
                )}
              </div>
              <div style={{ fontSize: "var(--text-sm)", color: "var(--text-muted)", lineHeight: 1.45 }}>{result.description}</div>
              {result.section && <div style={{ fontSize: 10.5, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>{result.section}</div>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Tabs that edit the mirrored configuration (spec K1): `config.yml`, `models.yml`, MCP servers, skills, plugins and
 * agents. Interface, System, usage, hosts and notifications belong to this browser or this server only. */
const CLUSTER_CONFIG_TABS: readonly SettingsTab[] = ["safety", "models", "providers", "intelligence", "agents", "mcp", "skills", "plugins"];

export function SettingsConfig({ activeTab, toolCallsDefaultCollapsed, onToolCallsDefaultCollapsedChange, hideToolActivity, onHideToolActivityChange, neverFoldActivity, onNeverFoldActivityChange, showToolCallsUnfolded, onShowToolCallsUnfoldedChange, expandThinkingByDefault, onExpandThinkingByDefaultChange, onHideThinkingBlockChange, scopeNativeSelectAll, onScopeNativeSelectAllChange, openUrlAutomatically, onOpenUrlAutomaticallyChange, cwd, remoteHost, cluster, sessionId, onModelsSaved, onPluginsReloaded, onSessionsMerged, appUpdate, onRefreshAppUpdate, onRequestAppUpdate, onSelectTab, onRunFoxPrompt, onClose, modal = false, clearSearchRef }: {
  activeTab: SettingsTab;
  toolCallsDefaultCollapsed: boolean;
  onToolCallsDefaultCollapsedChange: (collapsed: boolean) => void;
  hideToolActivity: boolean;
  onHideToolActivityChange: (hide: boolean) => void;
  neverFoldActivity: boolean;
  onNeverFoldActivityChange: (never: boolean) => void;
  showToolCallsUnfolded: boolean;
  onShowToolCallsUnfoldedChange: (show: boolean) => void;
  expandThinkingByDefault: boolean;
  onExpandThinkingByDefaultChange: (expand: boolean) => void;
  onHideThinkingBlockChange?: (hide: boolean) => void;
  providerUsageVisible?: boolean;
  onProviderUsageVisibleChange?: (visible: boolean) => void;
  scopeNativeSelectAll: boolean;
  onScopeNativeSelectAllChange: (enabled: boolean) => void;
  openUrlAutomatically: boolean;
  onOpenUrlAutomaticallyChange: (enabled: boolean) => void;
  cwd: string | null;
  /** `cwd` lives on a remote host: its MCP settings are not available yet, unless it is a cluster member (`cluster`). */
  remoteHost: boolean;
  /** `cwd` or `sessionId` is a session or project of the cluster: its settings are the master's, this machine's (spec K7). */
  cluster: boolean;
  sessionId: string | null;
  onModelsSaved: () => void;
  onPluginsReloaded: () => void;
  onSessionsMerged?: () => void;
  appUpdate: AppUpdateInfo | null;
  onRefreshAppUpdate: (force?: boolean) => Promise<AppUpdateInfo | null>;
  onRequestAppUpdate: () => void;
  onSelectTab: (tab: SettingsTab) => void;
  onRunFoxPrompt?: (prompt: string) => void;
  onClose: () => void;
  modal?: boolean;
  clearSearchRef?: MutableRefObject<(() => boolean) | null>;
}) {
  const isMobile = useIsMobile();
  const { t } = useI18n();
  const workspaceReady = cwd !== null;
  // Workspace-scoped panels read this machine's disk: not for a remote workspace yet.
  const remoteUnavailable = (
    <SettingsStatusStrip tone="info">{t("hosts.notAvailableRemote")}</SettingsStatusStrip>
  );
  // On another member the panels act on this machine's user level, which every member runs; that member's workspace
  // and session are not this machine's, so they are left out with the project-level parts they would show. MCP alone
  // keeps the session, to read its live status from the process running there (spec K7).
  const panelsUnavailable = remoteHost && !cluster;
  const panelCwd = remoteHost ? null : cwd;
  const panelSessionId = remoteHost ? null : sessionId;
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [modelsSectionOverride, setModelsSectionOverride] = useState<ModelsSection | null>(null);
  const mobileModal = modal && isMobile;
  const [showIndex, setShowIndex] = useState(activeTab === "general");

  const appUpdateIsAvailable = Boolean(appUpdate?.updateAvailable);
  const systemNeedsAttention = appUpdateIsAvailable;

  const attentionTabs = useMemo<Partial<Record<SettingsTab, boolean | string>>>(() => {
    const tabs: Partial<Record<SettingsTab, boolean | string>> = {};
    if (systemNeedsAttention) {
      tabs.system = t("settingsTabs.updateAvailable");
    }
    return tabs;
  }, [systemNeedsAttention, t]);


  const [nativeSettings, setNativeSettings] = useState<NativeSettings | null>(null);
  const [nativeSettingsError, setNativeSettingsError] = useState<string | null>(null);
  const [nativeSettingsLoading, setNativeSettingsLoading] = useState(true);
  const [nativeSavesInFlight, setNativeSavesInFlight] = useState(0);
  const [isPending, startTransition] = useTransition();
  const latestNativeSettingsRef = useRef<NativeSettings | null>(null);
  const nativeSaveDrainingRef = useRef(false);
  const nativeSettingsMutatedRef = useRef(false);

  const loadNativeSettings = useCallback(() => {
    nativeSettingsMutatedRef.current = false;
    setNativeSettingsLoading(true);
    setNativeSettingsError(null);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    fetch("/api/omp-settings", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then((data: { settings?: NativeSettings }) => {
        if (!nativeSettingsMutatedRef.current) setNativeSettings(data.settings ?? {});
      })
      .catch((error) => setNativeSettingsError(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        clearTimeout(timeout);
        setNativeSettingsLoading(false);
      });
  }, []);

  useEffect(() => {
    void loadNativeSettings();
  }, [loadNativeSettings]);

  const saveNativeSettings = useCallback((next: NativeSettings) => {
    nativeSettingsMutatedRef.current = true;
    setNativeSettings(next);
    setNativeSettingsError(null);
    latestNativeSettingsRef.current = next;
    if (nativeSaveDrainingRef.current) return;
    nativeSaveDrainingRef.current = true;
    setNativeSavesInFlight((count) => count + 1);

    void (async () => {
      try {
        while (latestNativeSettingsRef.current !== null) {
          const snapshot = latestNativeSettingsRef.current;
          latestNativeSettingsRef.current = null;
          try {
            const response = await fetch("/api/omp-settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ settings: snapshot }) });
            const data = (await response.json()) as { settings?: NativeSettings; error?: string };
            if (!response.ok || data.error) throw new Error(data.error || `HTTP ${response.status}`);
            if (latestNativeSettingsRef.current === null) setNativeSettings(data.settings ?? snapshot);
          } catch (error) {
            setNativeSettingsError(error instanceof Error ? error.message : String(error));
            break;
          }
        }
      } finally {
        nativeSaveDrainingRef.current = false;
        setNativeSavesInFlight((count) => Math.max(0, count - 1));
      }
    })();
  }, []);

  const currentSettings = useCallback((): NativeSettings => latestNativeSettingsRef.current ?? nativeSettings ?? {}, [nativeSettings]);

  const patchSettings = useCallback((patch: Partial<NativeSettings>) => {
    void saveNativeSettings({ ...currentSettings(), ...patch });
  }, [currentSettings, saveNativeSettings]);

  const patchSection = useCallback(<K extends keyof NativeSettings,>(key: K, patch: Partial<NonNullable<NativeSettings[K]>>) => {
    const base = latestNativeSettingsRef.current;
    const section = ((base ?? nativeSettings)?.[key] ?? {}) as object;
    void saveNativeSettings({ ...currentSettings(), [key]: { ...section, ...patch } });
  }, [currentSettings, nativeSettings, saveNativeSettings]);

  const patchApproval = useCallback((patch: Partial<NonNullable<NonNullable<NativeSettings["tools"]>["approval"]>>) => {
    const base = latestNativeSettingsRef.current ?? nativeSettings ?? {};
    const tools = base.tools ?? {};
    void saveNativeSettings({ ...base, tools: { ...tools, approval: { ...(tools.approval ?? {}), ...patch } } });
  }, [nativeSettings, saveNativeSettings]);

  const subTabs: readonly SettingsTab[] = ["skills", "plugins", "models", "intelligence", "hosts"];
  const onDevice = isEmbeddedCore();
  const requestedTab = subTabs.includes(activeTab) ? activeTab : getNormalizedActive(activeTab);
  const currentTab = isSettingsTabAvailable(requestedTab) ? requestedTab : "general";
  const effectiveModelsSection: ModelsSection = modelsSectionOverride ?? (currentTab === "models" ? "defaults" : "providers");
  const nativeSettingsRequired =
    currentTab === "general" ||
    currentTab === "safety" ||
    currentTab === "models" ||
    (currentTab === "providers" && effectiveModelsSection !== "providers") ||
    currentTab === "intelligence" ||
    currentTab === "mcp";


  const trimmedQuery = searchQuery.trim().toLowerCase();
  const searchActive = trimmedQuery.length > 0;

  const searchResults = useMemo<SearchResult[]>(() => {
    if (!trimmedQuery) return [];
    const results: SearchResult[] = [];
    for (const category of SETTINGS_CATEGORIES) {
      if (!isSettingsTabAvailable(category.id)) continue;
      const labelKeyCat = `settingsTabs.${category.id}.label`;
      const descKeyCat = settingsTabDescriptionKey(category.id);
      const trLabelCat = t(labelKeyCat);
      const trDescCat = t(descKeyCat);
      const localizedLabel = trLabelCat !== labelKeyCat ? trLabelCat : category.label;
      const localizedDesc = trDescCat !== descKeyCat ? trDescCat : category.description;
      const haystack = `${localizedLabel} ${localizedDesc} ${category.label} ${onDevice ? "" : category.description}`.toLowerCase();
      if (haystack.includes(trimmedQuery)) {
        results.push({ id: `tab-${category.id}`, kind: "category", tab: category.id, label: localizedLabel, description: localizedDesc });
      }
    }
    for (const setting of SETTING_INDEX) {
      if (onDevice && !isDeviceSetting(setting)) continue;
      if (setting.id === "app-connection" && !("__FOXNIO_APP__" in window)) continue;
      if (setting.id === "auto-thinking-source" && nativeSettings?.defaultThinkingLevel !== "auto") continue;
      const trLabel = t(setting.labelKey);
      const descKey = onDevice && setting.tab === "notifications" ? localNotificationDescriptions[setting.id] : setting.descKey;
      const trDesc = t(descKey);
      const trSection = t(setting.sectionKey);
      const localizedLabel = trLabel !== setting.labelKey ? trLabel : setting.fallbackLabel;
      const localizedDesc = trDesc !== descKey ? trDesc : setting.fallbackDesc;
      const localizedSection = trSection !== setting.sectionKey ? trSection : setting.fallbackSection;
      const haystack = `${localizedLabel} ${localizedDesc} ${localizedSection} ${setting.fallbackLabel} ${descKey === setting.descKey ? setting.fallbackDesc : ""} ${setting.fallbackSection}`.toLowerCase();
      if (haystack.includes(trimmedQuery)) {
        results.push({
          id: setting.id,
          kind: "setting",
          tab: setting.tab,
          modelsSection: setting.modelsSection,
          label: localizedLabel,
          description: localizedDesc,
          scope: setting.scope,
          section: localizedSection,
        });
      }
    }
    return results;
  }, [trimmedQuery, t, nativeSettings?.defaultThinkingLevel, onDevice]);

  const openSearchResult = useCallback((result: SearchResult) => {
    setModelsSectionOverride(result.modelsSection ?? null);
    startTransition(() => {
      setShowIndex(false);
      onSelectTab(result.tab);
    });
    setHighlightId(result.kind === "setting" ? result.id : null);
    setSearchQuery("");
  }, [onSelectTab]);

  const handleSelectTab = useCallback((tab: SettingsTab) => {
    setModelsSectionOverride(null);
    startTransition(() => {
      setShowIndex(false);
      onSelectTab(tab);
    });
  }, [onSelectTab]);

  const contentStyle = useMemo(() => ({
    flex: 1 as const,
    minHeight: 0,
    display: "flex" as const,
    flexDirection: "column" as const,
    overflowY: "auto" as const,
    background: "var(--bg)" as const,
    opacity: isPending ? 0.92 : 1,
    transition: isPending ? "opacity 80ms ease-out" : "opacity 120ms ease-out",
  }), [isPending]);

  const goBack = useCallback(() => {
    if (searchQuery) {
      setSearchQuery("");
      setHighlightId(null);
      return true;
    }
    if (mobileModal && !showIndex) {
      setShowIndex(true);
      setHighlightId(null);
      return true;
    }
    return false;
  }, [mobileModal, searchQuery, showIndex]);

  useEffect(() => {
    if (!clearSearchRef) return;
    clearSearchRef.current = goBack;
    return () => {
      clearSearchRef.current = null;
    };
  }, [clearSearchRef, goBack]);

  useEffect(() => {
    if (modal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Keep Escape for clearing a filled field; a checkbox's DOM value is always "on".
        const target = e.target;
        if (target instanceof HTMLInputElement && target.type !== "checkbox" && target.value) return;
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [modal, onClose]);

  const useDesktopModalLayout = modal && !isMobile;

  const saveStatusBadge = nativeSavesInFlight > 0 || nativeSettingsLoading ? (
    <span
      className="settings-save-status"
      role="status"
      title={nativeSavesInFlight > 0 ? t("settingsConfig.saving") : t("appShell.loading")}
      aria-label={nativeSavesInFlight > 0 ? t("settingsConfig.saving") : t("appShell.loading")}
      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, flexShrink: 0, color: nativeSavesInFlight > 0 ? "var(--accent)" : "var(--text-dim)" }}
    >
      <Loader2 size={13} strokeWidth={2} className="icon-spin" aria-hidden="true" />
    </span>
  ) : nativeSettingsError ? null : (
    <span
      className="settings-save-status"
      role="status"
      title={t("settingsConfig.autoSaved")}
      aria-label={t("settingsConfig.autoSaved")}
      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, flexShrink: 0, color: "var(--text-dim)" }}
    >
      <Save size={13} strokeWidth={1.85} aria-hidden="true" />
    </span>
  );

  const searchInputNode = (
    <div style={{ position: "relative", width: "100%" }}>
      <Search size={13} aria-hidden="true" style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)", pointerEvents: "none" }} />
      <input
        type="text"
        aria-label={t("settingsConfig.searchPlaceholder")}
        placeholder={t("settingsConfig.searchPlaceholder")}
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            if (searchQuery) {
              e.stopPropagation();
              setSearchQuery("");
              setHighlightId(null);
            } else {
              onClose();
            }
            (e.target as HTMLInputElement).blur();
          }
        }}
        style={{ width: "100%", height: "var(--row-height-compact)", padding: "0 28px 0 30px", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg)", color: "var(--text)", fontSize: "var(--text-sm)", outline: "none" }}
      />
      {searchQuery && (
        <button
          type="button"
          onClick={() => { setSearchQuery(""); setHighlightId(null); }}
          style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", padding: 2, display: "flex", alignItems: "center", justifyContent: "center" }}
          aria-label={t("sessionSidebar.clearSearch")}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  );

  const headerSearchControls = (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, maxWidth: 380, justifyContent: "flex-end" }}>
      <div style={{ width: "100%", maxWidth: 280 }}>
        {searchInputNode}
      </div>
      {!useDesktopModalLayout && !isMobile && (
        <button
          type="button"
          onClick={onClose}
          aria-label={t("settingsConfig.closeSettings")}
          title={`${t("settingsConfig.closeSettings")} (Esc)`}
          className="settings-close-btn ui-focus-ring"
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );

  const extensionsSubHeader = (
    <>
      <SettingsPageHeader
        title={t("settingsConfig.extensionsTools")}
        subtitle={t("settingsConfig.extensionsToolsDesc")}
      />
      <div>
        <SettingsSegmented<"mcp" | "skills" | "plugins">
          aria-label={t("settingsConfig.extensionsTools")}
          value={currentTab === "skills" || currentTab === "plugins" ? currentTab : "mcp"}
          onChange={(next) => handleSelectTab(next)}
          options={[
            { value: "mcp", label: t("settingsConfig.extensionsTabMcp") },
            { value: "skills", label: t("skillsConfig.title") },
            { value: "plugins", label: t("pluginsConfig.title") },
          ]}
        />
      </div>
    </>
  );

  const agentsSubHeader = (
    <>
      <SettingsPageHeader
        title={t("settingsTabs.agents.label")}
        subtitle={t("settingsTabs.agents.description")}
      />
      <div>
        <SettingsSegmented<"agents" | "intelligence">
          aria-label={t("settingsTabs.agents.label")}
          value={currentTab === "intelligence" ? "intelligence" : "agents"}
          onChange={(next) => handleSelectTab(next)}
          options={[
            { value: "agents", label: t("settingsConfig.agentsTabSubagents") },
            { value: "intelligence", label: t("settingsConfig.agentsTabPolicy") },
          ]}
        />
      </div>
    </>
  );

  const systemSubHeader = (
    <>
      <SettingsPageHeader
        title={t("settingsConfig.systemUpdates")}
        subtitle={t("settingsConfig.systemUpdatesDescription")}
      />
      <div>
        <SettingsSegmented<"system" | "hosts">
          aria-label={t("settingsConfig.systemUpdates")}
          value={currentTab === "hosts" ? "hosts" : "system"}
          onChange={(next) => handleSelectTab(next)}
          options={[
            { value: "system", label: t("settingsConfig.systemTabLocal") },
            { value: "hosts", label: t("settingsConfig.systemTabHosts") },
          ]}
        />
      </div>
    </>
  );

  const tabsMainContent = (
    <>
      {searchActive ? (
        <SearchResultsList results={searchResults} query={searchQuery.trim()} onSelect={openSearchResult} />
      ) : mobileModal && showIndex ? (
        <SettingsTabs active={currentTab} onSelect={handleSelectTab} workspaceReady={workspaceReady} layout="list" attentionTabs={attentionTabs} />
      ) : (
        <SettingsHighlightContext.Provider value={highlightId}>
          {!modal && (
            <SettingsTabs active={currentTab} onSelect={handleSelectTab} workspaceReady={workspaceReady} layout={isMobile ? "horizontal" : "vertical"} compact={isMobile} attentionTabs={attentionTabs} />
          )}
          <div className="settings-content" style={contentStyle}>
            {cluster && CLUSTER_CONFIG_TABS.includes(currentTab) && (
              <p style={{ flexShrink: 0, margin: isMobile ? "16px 14px 0" : "16px 24px 0", fontSize: 13, color: "var(--text-muted)", lineHeight: 1.45 }}>{t("settings.clusterConfigNotice")}</p>
            )}
            {nativeSettingsRequired && nativeSettingsLoading ? (
              <div className="settings-loading-state" role="status" aria-live="polite" aria-busy="true" aria-label={t("appShell.loading")}>
                <div className="skeleton settings-loading-row" />
                <div className="skeleton settings-loading-row" />
                <div className="skeleton settings-loading-row" />
              </div>
            ) : (
              <>
                {nativeSettingsRequired && nativeSettingsError && (
                  <div style={{ margin: 16 }}>
                    <Alert variant="error" description={nativeSettingsError} onDismiss={() => setNativeSettingsError(null)} />
                  </div>
                )}
                {nativeSettingsRequired && nativeSettingsError && (
                  <div style={{ margin: "0 16px 16px", display: "flex", justifyContent: "flex-end" }}>
                    <button
                      type="button"
                      onClick={() => void loadNativeSettings()}
                      style={{ minHeight: "var(--control-height)", padding: "5px var(--control-padding-inline)", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: "var(--text-sm)", fontWeight: 600 }}
                    >
                      {t("chatWindow.retry")}
                    </button>
                  </div>
                )}

                {/* GENERAL & UI TAB */}
                {currentTab === "general" && (
                  <div role="tabpanel" id="settings-panel-general" aria-labelledby="settings-tab-general" className="settings-panel-inner" style={{ padding: isMobile ? "16px 14px 32px" : "28px 24px 48px", gap: 18 }}>
                    <GeneralSettingsPage
                      toolCallsDefaultCollapsed={toolCallsDefaultCollapsed}
                      onToolCallsDefaultCollapsedChange={onToolCallsDefaultCollapsedChange}
                      hideToolActivity={hideToolActivity}
                      onHideToolActivityChange={onHideToolActivityChange}
                      neverFoldActivity={neverFoldActivity}
                      onNeverFoldActivityChange={onNeverFoldActivityChange}
                      showToolCallsUnfolded={showToolCallsUnfolded}
                      onShowToolCallsUnfoldedChange={onShowToolCallsUnfoldedChange}
                      expandThinkingByDefault={expandThinkingByDefault}
                      onExpandThinkingByDefaultChange={onExpandThinkingByDefaultChange}
                      scopeNativeSelectAll={scopeNativeSelectAll}
                      onScopeNativeSelectAllChange={onScopeNativeSelectAllChange}
                      openUrlAutomatically={openUrlAutomatically}
                      onOpenUrlAutomaticallyChange={onOpenUrlAutomaticallyChange}
                      highlightId={highlightId}
                    />
                  </div>
                )}

            {/* SAFETY & APPROVALS TAB */}
            {currentTab === "safety" && (
              <div role="tabpanel" id="settings-panel-safety" aria-labelledby="settings-tab-safety" className="settings-panel-inner" style={{ padding: isMobile ? "16px 14px 32px" : "28px 24px 48px", gap: 18 }}>
                <SafetySettingsPage
                  nativeSettings={nativeSettings}
                  patchSection={patchSection}
                  patchApproval={patchApproval}
                />
              </div>
            )}

            {/* MODELS & PROVIDERS TAB */}
            {(currentTab === "providers" || currentTab === "models") && (
              <div
                role="tabpanel"
                id={currentTab === "models" ? "settings-panel-models" : "settings-panel-providers"}
                aria-labelledby="settings-tab-providers"
                className="settings-panel-inner"
                style={{
                  display: "flex",
                  width: "100%",
                  maxWidth: 940,
                  minHeight: 0,
                  flexDirection: "column",
                  padding: isMobile ? "16px 14px 32px" : "28px 24px 48px",
                  gap: 18,
                }}
              >
                <SettingsPageHeader
                  title={t("settingsTabs.providers.label")}
                  subtitle={t("settingsTabs.providers.description")}
                />
                <ModelsConfig
                  embedded
                  activeSection={effectiveModelsSection}
                  onSectionChange={setModelsSectionOverride}
                  nativeSettings={nativeSettings}
                  patchSettings={patchSettings}
                  patchSection={patchSection}
                  onHideThinkingBlockChange={onHideThinkingBlockChange}
                  onOpenEnvVars={() => {
                    setModelsSectionOverride(null);
                    setHighlightId("agent-env");
                    handleSelectTab("system");
                  }}
                  onClose={onClose}
                  onSaved={onModelsSaved}
                />
              </div>
            )}

            {/* USAGE & ANALYTICS TAB */}
            {currentTab === "usage" && (
              <div
                role="tabpanel"
                id="settings-panel-usage"
                aria-labelledby="settings-tab-usage"
                className="settings-panel-inner"
                style={{
                  display: currentTab === "usage" ? "flex" : "none",
                  width: "100%",
                  maxWidth: 940,
                  minHeight: 0,
                  flexDirection: "column",
                  padding: isMobile ? "16px 14px 32px" : "28px 24px 48px",
                  gap: 18,
                }}
              >
                <UsageConfig />
              </div>
            )}

            {/* AGENTS SUB-PANEL: MEMORY & POLICY */}
            {currentTab === "intelligence" && (
              <div
                role="tabpanel"
                id="settings-panel-intelligence"
                aria-labelledby="settings-tab-agents"
                className="settings-panel-inner"
                style={{ padding: isMobile ? "16px 14px 32px" : "28px 24px 48px", gap: 18 }}
              >
                {agentsSubHeader}
                <IntelligenceSettingsPage
                  embedded
                  nativeSettings={nativeSettings}
                  patchSection={patchSection}
                />
              </div>
            )}

            {/* EXTENSIONS & TOOLS TAB (MCP, SKILLS, PLUGINS) */}
            {currentTab === "mcp" && (
              <div
                role="tabpanel"
                id="settings-panel-mcp"
                aria-labelledby="settings-tab-mcp"
                className="settings-panel-inner"
                style={{
                  display: "flex",
                  width: "100%",
                  maxWidth: 940,
                  minHeight: 0,
                  flexDirection: "column",
                  padding: isMobile ? "16px 14px 32px" : "28px 24px 48px",
                  gap: 18,
                }}
              >
                {extensionsSubHeader}
                {cwd && (!remoteHost || cluster) && (
                  <SettingsGroup title={t("mcpConfig.ompOptionsTitle")}>
                    <SettingsRow searchId="load-project-mcp-servers" label={t("settingsConfig.loadProjectMcp")} description={t("settingsConfig.loadProjectMcpDesc")} scope="Native OMP">
                      <ToggleSwitch
                        checked={nativeSettings?.mcp?.enableProjectConfig ?? true}
                        onChange={(checked) => patchSection("mcp", { enableProjectConfig: checked })}
                      />
                    </SettingsRow>
                    <SettingsRow searchId="render-mcp-markdown" label={t("settingsConfig.renderMcpMarkdown")} description={t("settingsConfig.renderMcpMarkdownDesc")} scope="Native OMP">
                      <ToggleSwitch
                        checked={nativeSettings?.mcp?.renderMarkdownResults ?? true}
                        onChange={(checked) => patchSection("mcp", { renderMarkdownResults: checked })}
                      />
                    </SettingsRow>
                    <SettingsRow searchId="mcp-resource-updates" label={t("settingsConfig.mcpResourceUpdates")} description={t("settingsConfig.mcpResourceUpdatesDesc")} scope="Native OMP">
                      <ToggleSwitch
                        checked={nativeSettings?.mcp?.notifications ?? false}
                        onChange={(checked) => patchSection("mcp", { notifications: checked })}
                      />
                    </SettingsRow>
                  </SettingsGroup>
                )}
                {panelsUnavailable ? remoteUnavailable : <McpConfig key={panelCwd ?? ""} cwd={panelCwd} sessionId={sessionId} liveOnly={remoteHost} />}
                {!cwd && <SettingsStatusStrip tone="info">{t("settingsConfig.selectWorkspaceForMcp")}</SettingsStatusStrip>}
              </div>
            )}

            {/* SKILLS SUB-PANEL CONTRACT MATCH */}
            {currentTab === "skills" && (
              <div
                role="tabpanel"
                id="settings-panel-skills"
                aria-labelledby="settings-tab-mcp"
                className="settings-panel-inner"
                style={{
                  display: "flex",
                  width: "100%",
                  maxWidth: 940,
                  minHeight: 0,
                  flexDirection: "column",
                  padding: isMobile ? "16px 14px 32px" : "28px 24px 48px",
                  gap: 18,
                }}
              >
                {extensionsSubHeader}
                {panelsUnavailable ? remoteUnavailable : <SkillsConfig embedded cwd={panelCwd} onClose={onClose} onSelectTab={handleSelectTab} />}
              </div>
            )}

            {/* PLUGINS SUB-PANEL CONTRACT MATCH */}
            {currentTab === "plugins" && (
              <div
                role="tabpanel"
                id="settings-panel-plugins"
                aria-labelledby="settings-tab-mcp"
                className="settings-panel-inner"
                style={{
                  display: "flex",
                  width: "100%",
                  maxWidth: 940,
                  minHeight: 0,
                  flexDirection: "column",
                  padding: isMobile ? "16px 14px 32px" : "28px 24px 48px",
                  gap: 18,
                }}
              >
                {extensionsSubHeader}
                {panelsUnavailable ? remoteUnavailable : <PluginsConfig embedded cwd={panelCwd} sessionId={panelSessionId} onClose={onClose} onReloaded={onPluginsReloaded} />}
              </div>
            )}

            {/* AGENTS TAB */}
            {currentTab === "agents" && (
              <div
                role="tabpanel"
                id="settings-panel-agents"
                aria-labelledby="settings-tab-agents"
                className="settings-panel-inner"
                style={{
                  display: "flex",
                  width: "100%",
                  maxWidth: 940,
                  minHeight: 0,
                  flexDirection: "column",
                  padding: isMobile ? "16px 14px 32px" : "28px 24px 48px",
                  gap: 18,
                  ...(highlightId && ["agent-roster", "agent-model", "agent-tools"].includes(highlightId)
                    ? { border: "1px solid var(--accent)", boxShadow: "0 0 0 2px var(--accent)" }
                    : {}),
                }}
              >
                {agentsSubHeader}
                {panelsUnavailable ? remoteUnavailable : <AgentsConfig cwd={panelCwd} userOnly={remoteHost} />}
              </div>
            )}

            {/* FOX TAB */}
            {currentTab === "fox" && (
              <div
                role="tabpanel"
                id="settings-panel-fox"
                aria-labelledby="settings-tab-fox"
                className="settings-panel-inner"
                style={{ padding: isMobile ? "16px 14px 32px" : "28px 24px 48px", gap: 18 }}
              >
                <SettingsPageHeader
                  title={t("settingsConfig.foxTitle")}
                  subtitle={t(onDevice ? "fox.brain.localMemoryDesc" : "settingsConfig.foxDesc")}
                />
                {onDevice ? <FoxMemoryEditor /> : <FoxSettingsConfig cwd={panelCwd} onRunFoxPrompt={onRunFoxPrompt} />}
              </div>
            )}

            {/* HOSTS SUB-PANEL */}
            {currentTab === "hosts" && (
              <div role="tabpanel" id="settings-panel-hosts" aria-labelledby="settings-tab-system" className="settings-panel-inner" style={{ padding: isMobile ? "16px 14px 32px" : "28px 24px 48px", gap: 18 }}>
                {systemSubHeader}
                <HostsConfig embedded />
              </div>
            )}

            {/* NOTIFICATIONS TAB */}
            {currentTab === "notifications" && (
              <div role="tabpanel" id="settings-panel-notifications" aria-labelledby="settings-tab-notifications" className="settings-panel-inner" style={{ padding: isMobile ? "16px 14px 32px" : "28px 24px 48px", gap: 18 }}>
                <NotificationsSettingsPage />
              </div>
            )}

            {/* SYSTEM & HOSTS TAB */}
            {currentTab === "system" && (
              <div role="tabpanel" id="settings-panel-system" aria-labelledby="settings-tab-system" className="settings-panel-inner" style={{ padding: isMobile ? "16px 14px 32px" : "28px 24px 48px", gap: 18 }}>
                {onDevice ? <AppDevicesSetting /> : (
                  <>
                    {systemSubHeader}
                    <SystemSettingsPage
                      embedded
                      cluster={cluster}
                      isMobile={isMobile}
                      appUpdate={appUpdate}
                      onRefreshAppUpdate={onRefreshAppUpdate}
                      onRequestAppUpdate={onRequestAppUpdate}
                      onSessionsMerged={onSessionsMerged}
                    />
                  </>
                )}
              </div>
            )}
              </>
            )}
          </div>
        </SettingsHighlightContext.Provider>
      )}
    </>
  );

  if (useDesktopModalLayout) {
    return (
      <div className="settings-view settings-modal-view" role="region" aria-label={t("settingsConfig.title")}>
        <div className="settings-body">
          <div className="settings-nav-rail">
            <div className="settings-nav-title">
              <h1 style={{ fontSize: 15, fontWeight: 600, margin: 0, color: "var(--text)", letterSpacing: "-0.015em" }}>
                {t("settingsConfig.title")}
              </h1>
            </div>
            <div className="settings-nav-search">
              {searchInputNode}
            </div>
            <SettingsTabs
              active={currentTab}
              onSelect={(tab) => { setSearchQuery(""); setHighlightId(null); setModelsSectionOverride(null); handleSelectTab(tab); }}
              workspaceReady={workspaceReady}
              layout="vertical"
              compact
              attentionTabs={attentionTabs}
            />
            <div className="settings-nav-footer">
              <span style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--text-dim)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
                FOXNIO{process.env.OMP_WEB_PUBLIC_APP_VERSION ? ` v${process.env.OMP_WEB_PUBLIC_APP_VERSION}` : ""}
              </span>
              {saveStatusBadge}
            </div>
          </div>
          <div className="settings-main-col" style={{ position: "relative" }}>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("settingsConfig.closeSettings")}
              title={`${t("settingsConfig.closeSettings")} (Esc)`}
              className="settings-close-btn settings-modal-close-floating ui-focus-ring"
            >
              <X size={15} aria-hidden="true" />
            </button>
            {tabsMainContent}
          </div>
        </div>
      </div>
    );
  }

  if (mobileModal) {
    return (
      <div className="settings-view settings-mobile-view" role="region" aria-label={t("settingsConfig.title")}>
        <header className="settings-mobile-header">
          <button
            type="button"
            className="ui-focus-ring"
            onClick={() => { if (!goBack()) onClose(); }}
            aria-label={t("settingsConfig.back")}
          >
            <ArrowLeft size={21} aria-hidden="true" />
          </button>
          <h1 id={showIndex ? undefined : `settings-tab-${getNormalizedActive(currentTab)}`}>
            {showIndex ? t("settingsConfig.title") : t(`settingsTabs.${getNormalizedActive(currentTab)}.label`)}
          </h1>
          {!showIndex && saveStatusBadge}
        </header>
        {showIndex && <div className="settings-mobile-search">{searchInputNode}</div>}
        <div className="settings-body">{tabsMainContent}</div>
      </div>
    );
  }

  return (
    <div className="settings-view" role="region" aria-label={t("settingsConfig.title")}>
      <header className="settings-header">
        <div className="settings-header-mobile-lead" style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <button
            type="button"
            className="settings-back"
            onClick={onClose}
            aria-label={t("settingsConfig.back")}
            title={`${t("settingsConfig.back")} (Esc)`}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span className="settings-back-label">{t("settingsConfig.back")}</span>
          </button>
          <span className="settings-header-divider" style={{ width: 1, height: 18, background: "var(--border)", opacity: 0.8 }} aria-hidden="true" />
          <h1 style={{ fontSize: "var(--text-lg)", margin: 0, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--text)" }}>
            {t("settingsConfig.title")}
          </h1>
          {saveStatusBadge}
        </div>
        {headerSearchControls}
      </header>
      <div className="settings-body">
        {tabsMainContent}
      </div>
    </div>
  );
}
