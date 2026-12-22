"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Shield, ShieldCheck, Zap } from "lucide-react";
import { ThemedSelect } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { toast } from "@/components/ui/toast";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { useI18n } from "@/lib/i18n";
import { isAgentToolChainDepth, MAX_AGENT_TOOL_CHAIN_DEPTH, MIN_AGENT_TOOL_CHAIN_DEPTH } from "@/lib/agent-tool-limits";
import { isRecord } from "@/lib/type-guards";
import type { GithubActionsOperation, GithubActionsPermission, GithubActionsPermissions } from "@/lib/web-settings";
import {
  nativeSelectStyle,
  SettingsChoiceCards,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSegmented,
  type NativeSettings,
} from "./SettingsPrimitives";

type ApprovalMode = NonNullable<NonNullable<NativeSettings["tools"]>["approvalMode"]>;
type BashApproval = NonNullable<NonNullable<NonNullable<NativeSettings["tools"]>["approval"]>["bash"]>;
type ExtensionApproval = NonNullable<NonNullable<NonNullable<NativeSettings["tools"]>["approval"]>["extension"]>;

/** Server-side omp-web setting (issue #275): cross-session agent tools. */
function AgentToolsSetting() {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch("/api/web-settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { agentToolsEnabled?: boolean } | null) => {
        if (alive) setEnabled(data?.agentToolsEnabled === true);
      })
      .catch(() => { if (alive) setEnabled(false); });
    return () => { alive = false; };
  }, []);
  const change = async (next: boolean) => {
    if (saving) return;
    const previous = enabled;
    setEnabled(next);
    setSaving(true);
    try {
      const res = await fetch("/api/web-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentToolsEnabled: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      setEnabled(previous);
      toast.error(t("settingsConfig.agentToolsSaveFailed"), error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsRow
      searchId="agent-tools-cross-session"
      label={t("settingsConfig.agentTools")}
      description={t("settingsConfig.agentToolsDesc")}
    >
      <ToggleSwitch checked={enabled === true} disabled={enabled === null || saving} onChange={(next) => void change(next)} />
    </SettingsRow>
  );
}

/** Server-side omp-web setting (lib/web-settings.ts agentToolChainDepth): the cross-session loop cap (#591), 0 for none. */
function AgentToolChainDepthSetting() {
  const { t } = useI18n();
  // The saved value; undefined until loaded.
  const [saved, setSaved] = useState<number | undefined>(undefined);
  // What the field shows while it is being edited; saved on blur or Enter.
  const [draft, setDraft] = useState("");
  // Blocks a second change until the save lands: two PUTs in flight could finish out of order.
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // The server's value, or undefined (the field stays disabled) when it cannot be read.
  const load = async (): Promise<number | undefined> => {
    try {
      const res = await fetch("/api/web-settings");
      const data = res.ok ? (await res.json()) as { agentToolChainDepth?: number } : null;
      return typeof data?.agentToolChainDepth === "number" ? data.agentToolChainDepth : undefined;
    } catch {
      return undefined;
    }
  };
  const show = (value: number | undefined) => {
    if (!mounted.current) return;
    setSaved(value);
    setDraft(value === undefined ? "" : String(value));
  };
  useEffect(() => {
    void load().then((value) => { if (value !== undefined) show(value); });
  }, []);
  const commit = async () => {
    if (saved === undefined || saving) return;
    const next = draft.trim() === "" ? Number.NaN : Number(draft);
    // An out-of-range or fractional entry goes back to the saved value rather than reaching the server.
    if (!isAgentToolChainDepth(next)) {
      setDraft(String(saved));
      return;
    }
    if (next === saved) {
      setDraft(String(saved));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/web-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentToolChainDepth: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSaved(next);
      setDraft(String(next));
    } catch (error) {
      toast.error(t("settingsConfig.agentToolChainDepthSaveFailed"), error instanceof Error ? error.message : String(error));
      // The PUT may have been saved before its answer was lost: show what the server holds, not the old value.
      show(await load());
    } finally {
      if (mounted.current) setSaving(false);
    }
  };
  return (
    <SettingsRow searchId="agent-tool-chain-depth" label={t("settingsConfig.agentToolChainDepth")} description={t("settingsConfig.agentToolChainDepthDesc")}>
      <input
        type="number"
        inputMode="numeric"
        min={MIN_AGENT_TOOL_CHAIN_DEPTH}
        max={MAX_AGENT_TOOL_CHAIN_DEPTH}
        step={1}
        aria-label={t("settingsConfig.agentToolChainDepth")}
        value={draft}
        disabled={saved === undefined || saving}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape" && saved !== undefined) setDraft(String(saved));
        }}
        style={{
          width: 80,
          height: "var(--control-height)",
          padding: "0 10px",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-control)",
          background: "var(--bg)",
          color: "var(--text)",
          fontSize: "var(--text-sm)",
        }}
      />
    </SettingsRow>
  );
}

function UnaskedSetting({ name, searchId }: { name: "agentMessagesUnasked" | "githubWritesUnasked"; searchId: string }) {
  const { t } = useI18n();
  // null until loaded, and after a failed load: showing "off" could hide writes the server allows.
  const [enabled, setEnabled] = useState<boolean | null>(null);
  // Blocks a second change until the save and any uncertain-result reload finish.
  const [saving, setSaving] = useState(false);
  const load = useCallback(async (): Promise<boolean | null> => {
    try {
      const res = await fetch("/api/web-settings");
      if (!res.ok) return null;
      const value = ((await res.json()) as Partial<Record<typeof name, unknown>>)[name];
      return typeof value === "boolean" ? value : null;
    } catch {
      return null;
    }
  }, [name]);
  useEffect(() => {
    let alive = true;
    void load().then((value) => { if (alive) setEnabled(value); });
    return () => { alive = false; };
  }, [load]);
  const change = async (next: boolean) => {
    setEnabled(next);
    setSaving(true);
    try {
      const res = await fetch("/api/web-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [name]: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      setEnabled(null);
      toast.error(t(`settingsConfig.${name}SaveFailed`), error instanceof Error ? error.message : String(error));
      setEnabled(await load());
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsRow
      searchId={searchId}
      label={t(`settingsConfig.${name}`)}
      description={t(`settingsConfig.${name}Desc`)}
    >
      <ToggleSwitch checked={enabled === true} disabled={enabled === null || saving} onChange={(next) => void change(next)} />
    </SettingsRow>
  );
}

const GITHUB_ACTIONS_OPERATIONS: readonly GithubActionsOperation[] = ["dispatch", "cancel", "rerun"];

function GithubActionsPermissionsSetting() {
  const { t } = useI18n();
  const [permissions, setPermissions] = useState<GithubActionsPermissions | null>(null);
  const [saving, setSaving] = useState(false);
  const load = useCallback(async (response?: Response): Promise<GithubActionsPermissions | null> => {
    try {
      const res = response ?? await fetch("/api/web-settings");
      if (!res.ok) return null;
      const data: { githubActionsPermissions?: unknown } = await res.json();
      if (!isRecord(data.githubActionsPermissions)) return null;
      const values = data.githubActionsPermissions;
      if (!GITHUB_ACTIONS_OPERATIONS.every((operation) => values[operation] === "deny" || values[operation] === "ask" || values[operation] === "allow")) return null;
      return {
        dispatch: values.dispatch as GithubActionsPermission,
        cancel: values.cancel as GithubActionsPermission,
        rerun: values.rerun as GithubActionsPermission,
      };
    } catch {
      return null;
    }
  }, []);
  useEffect(() => {
    let alive = true;
    void load().then((value) => { if (alive) setPermissions(value); });
    return () => { alive = false; };
  }, [load]);
  const change = async (operation: GithubActionsOperation, next: GithubActionsPermission) => {
    if (!permissions) return;
    setPermissions({ ...permissions, [operation]: next });
    setSaving(true);
    try {
      const res = await fetch("/api/web-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ githubActionsPermissions: { [operation]: next } }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const saved = await load(res);
      if (!saved) throw new Error("Invalid GitHub Actions permissions response");
      setPermissions(saved);
    } catch (error) {
      setPermissions(null);
      toast.error(t("settingsConfig.githubActionsSaveFailed"), error instanceof Error ? error.message : String(error));
      setPermissions(await load());
    } finally {
      setSaving(false);
    }
  };
  const options = [
    { value: "deny", label: t("settingsConfig.githubActionsPermissionDeny") },
    { value: "ask", label: t("settingsConfig.githubActionsPermissionAsk") },
    { value: "allow", label: t("settingsConfig.githubActionsPermissionAllow") },
  ];
  const rows: Array<{ operation: GithubActionsOperation; label: string; description: string }> = [
    { operation: "dispatch", label: t("settingsConfig.githubActionsDispatch"), description: t("settingsConfig.githubActionsDispatchDesc") },
    { operation: "cancel", label: t("settingsConfig.githubActionsCancel"), description: t("settingsConfig.githubActionsCancelDesc") },
    { operation: "rerun", label: t("settingsConfig.githubActionsRerun"), description: t("settingsConfig.githubActionsRerunDesc") },
  ];
  return rows.map(({ operation, label, description }) => (
    <SettingsRow key={operation} searchId={`github-actions-${operation}`} label={label} description={description}>
      <ThemedSelect
        style={nativeSelectStyle}
        value={permissions?.[operation] ?? "ask"}
        disabled={permissions === null || saving}
        options={options}
        onChange={(next) => void change(operation, next as GithubActionsPermission)}
      />
    </SettingsRow>
  ));
}

export function SafetySettingsPage({
  nativeSettings,
  patchSection,
  patchApproval,
}: {
  nativeSettings: NativeSettings | null;
  patchSection: <K extends keyof NativeSettings>(key: K, patch: Partial<NonNullable<NativeSettings[K]>>) => void;
  patchApproval: (patch: Partial<NonNullable<NonNullable<NativeSettings["tools"]>["approval"]>>) => void;
}) {
  const { t } = useI18n();
  const approvalMode: ApprovalMode = nativeSettings?.tools?.approvalMode ?? "yolo";
  const onDevice = isEmbeddedCore();
  const bashApproval: BashApproval = nativeSettings?.tools?.approval?.bash ?? (onDevice && approvalMode === "yolo" ? "allow" : "prompt");
  const extensionApproval: ExtensionApproval = nativeSettings?.tools?.approval?.extension ?? "prompt";

  return (
    <>
      <SettingsPageHeader
        title={t("settingsConfig.toolSafetyApprovals")}
        subtitle={t(onDevice ? "settingsConfig.approvalModeDesc" : "settingsConfig.toolSafetyApprovalsDesc")}
      />

      <SettingsGroup title={t("settingsConfig.approvalMode")}>
        <SettingsRow
          searchId="approval-mode"
          layout="stack"
          label={t("settingsConfig.approvalMode")}
          description={t("settingsConfig.approvalModeDesc")}
          scope="Native OMP"
        >
          <SettingsChoiceCards<ApprovalMode>
            value={approvalMode}
            onChange={(nextValue) => patchSection("tools", { approvalMode: nextValue })}
            options={[
              {
                value: "always-ask",
                icon: <ShieldCheck size={16} strokeWidth={1.85} />,
                title: t("settingsConfig.alwaysAsk"),
                description: t("settingsConfig.alwaysAskCardDesc"),
                tone: "default",
              },
              {
                value: "write",
                icon: <Shield size={16} strokeWidth={1.85} />,
                title: t("settingsConfig.allowWrites"),
                description: t("settingsConfig.allowWritesCardDesc"),
                badge: t("settingsConfig.safetyRecommendedBadge"),
                tone: "caution",
              },
              {
                value: "yolo",
                icon: <Zap size={16} strokeWidth={1.85} />,
                title: t("settingsConfig.autoApproveYolo"),
                description: t("settingsConfig.autoApproveYoloCardDesc"),
                tone: "danger",
              },
            ]}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("settingsConfig.safetyOverridesGroup")}>
        <SettingsRow
          searchId="bash-override"
          label={t("settingsConfig.bashOverride")}
          description={t("settingsConfig.bashOverrideDesc")}
          scope="Native OMP"
        >
          <SettingsSegmented<BashApproval>
            size="sm"
            value={bashApproval}
            onChange={(nextValue) => patchApproval({ bash: nextValue })}
            options={[
              { value: "allow", label: t("settingsConfig.allow") },
              { value: "prompt", label: t("settingsConfig.alwaysAsk") },
              { value: "deny", label: t("settingsConfig.deny") },
            ]}
          />
        </SettingsRow>

        {!onDevice && <SettingsRow
          searchId="extension-tool-requests"
          label={t("settingsConfig.extensionToolRequests")}
          description={t("settingsConfig.extensionToolRequestsDesc")}
          scope="Native OMP"
        >
          <SettingsSegmented<ExtensionApproval>
            size="sm"
            value={extensionApproval}
            onChange={(nextValue) => patchApproval({ extension: nextValue })}
            options={[
              { value: "prompt", label: t("settingsConfig.askEveryTime") },
              { value: "allow", label: t("settingsConfig.autoApprove") },
            ]}
          />
        </SettingsRow>}
      </SettingsGroup>

      {!onDevice && <SettingsGroup title={t("settingsConfig.systemGroupAgentGithub")}>
        <AgentToolsSetting />
        <AgentToolChainDepthSetting />
        <UnaskedSetting name="agentMessagesUnasked" searchId="agent-messages-unasked" />
        <UnaskedSetting name="githubWritesUnasked" searchId="github-writes-unasked" />
        <GithubActionsPermissionsSetting />
      </SettingsGroup>}
    </>
  );
}
