"use client";

import { useCallback, useContext, useEffect, useState, type FormEvent } from "react";
import { Brain, Clock, Play, Plus, RefreshCw, ShieldAlert, ShieldCheck, Shield, Trash2 } from "lucide-react";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { Alert } from "@/components/ui/field";
import { ThemedSelect } from "@/components/ui/primitives";
import { useI18n } from "@/lib/i18n";
import {
  isFoxSettingsSnapshot,
  type FoxActionKind,
  type FoxCustomRule,
  type FoxRoutineRecord,
  type FoxSettingsSnapshot,
} from "@/lib/fox/types";
import { OmpMemoryExplorer } from "./settings/OmpMemoryExplorer";
import {
  SettingsGroup,
  SettingsHighlightContext,
  SettingsRow,
  SettingsSegmented,
} from "./settings/SettingsPrimitives";

type FoxSettingsSubTab = "memory" | "automation" | "safety";

const DEFAULT_ALLOW_ACTIONS: FoxActionKind[] = ["file_write", "run_mutating_command"];
const DAILY_CAP_OPTIONS = [0, 1, 2, 3, 5, 10];

function formatRuleScope(rule: FoxCustomRule, globalLabel: string): string {
  if (rule.scope.kind === "global") return globalLabel;
  if (rule.scope.kind === "mission") return `Mission ${rule.scope.missionId}`;
  return `${rule.scope.hostId}: ${rule.scope.canonicalRoot}`;
}

function formatTriggerLabel(
  routine: FoxRoutineRecord,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (routine.trigger.kind === "schedule") {
    return t("fox.settings.triggerSchedule", { time: routine.trigger.timeOfDay });
  }
  if (routine.trigger.kind === "on_return") {
    return t("fox.settings.triggerOnReturn", { minutes: routine.trigger.minAwayMinutes });
  }
  return routine.trigger.event === "worker_stalled"
    ? t("fox.settings.triggerStalled")
    : t("fox.settings.triggerRepoChanged");
}

export function FoxSettingsConfig({ cwd, onRunFoxPrompt }: { cwd: string | null; onRunFoxPrompt?: (prompt: string) => void }) {
  const { t } = useI18n();
  const highlightId = useContext(SettingsHighlightContext);
  const [activeSubTab, setActiveSubTab] = useState<FoxSettingsSubTab>("memory");

  const [snapshot, setSnapshot] = useState<FoxSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [ruleFormOpen, setRuleFormOpen] = useState(false);
  const [ruleLabel, setRuleLabel] = useState("");
  const [ruleEffect, setRuleEffect] = useState<"read_only_lock" | "allow">("read_only_lock");
  const [ruleRoot, setRuleRoot] = useState(() => cwd ?? "");

  const [routineFormOpen, setRoutineFormOpen] = useState(false);
  const [routineName, setRoutineName] = useState("");
  const [routineInstruction, setRoutineInstruction] = useState("");
  const [routineTime, setRoutineTime] = useState("09:00");

  useEffect(() => {
    if (highlightId === "fox-memory") setActiveSubTab("memory");
    else if (highlightId === "fox-routines" || highlightId === "fox-quiet-hours") setActiveSubTab("automation");
    else if (highlightId === "fox-rules" || highlightId === "fox-roster") setActiveSubTab("safety");
  }, [highlightId]);

  useEffect(() => {
    if (cwd && !ruleRoot) setRuleRoot(cwd);
  }, [cwd, ruleRoot]);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/fox/settings", { method: "GET" });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error || `HTTP ${response.status}`);
        return;
      }
      const data: unknown = await response.json();
      if (isFoxSettingsSnapshot(data)) {
        setSnapshot(data);
        setError(null);
      } else {
        setError("Invalid FOX settings payload.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const patchFoxSettings = async (key: string, payload: Record<string, unknown>) => {
    setBusyKey(key);
    setError(null);
    try {
      const response = await fetch("/api/fox/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json().catch(() => ({}))) as unknown;
      if (!response.ok) {
        const msg = (data as { error?: string }).error || `HTTP ${response.status}`;
        setError(msg);
        return;
      }
      if (isFoxSettingsSnapshot(data)) setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleRule = async (rule: FoxCustomRule, enabled: boolean) => {
    setBusyKey(`rule:${rule.id}`);
    setError(null);
    try {
      const response = await fetch("/api/fox/rules", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: rule.id, enabled }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setError(data.error || `HTTP ${response.status}`);
        return;
      }
      await loadSettings();
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteRule = async (id: string) => {
    setBusyKey(`rule:${id}`);
    setError(null);
    try {
      const response = await fetch(`/api/fox/rules?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setError(data.error || `HTTP ${response.status}`);
        return;
      }
      await loadSettings();
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateRule = async (event: FormEvent) => {
    event.preventDefault();
    if (!ruleLabel.trim() || !ruleRoot.trim()) return;
    setBusyKey("rule:create");
    setError(null);
    try {
      const response = await fetch("/api/fox/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: ruleLabel.trim(),
          effect: ruleEffect,
          actions: ruleEffect === "read_only_lock" ? [] : DEFAULT_ALLOW_ACTIONS,
          scope: { kind: "workspace", hostId: "local", canonicalRoot: ruleRoot.trim() },
          source: "settings",
        }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setError(data.error || `HTTP ${response.status}`);
        return;
      }
      setRuleLabel("");
      setRuleFormOpen(false);
      await loadSettings();
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleRoutine = async (routine: FoxRoutineRecord, enabled: boolean) => {
    setBusyKey(`routine:${routine.id}`);
    setError(null);
    try {
      const response = await fetch("/api/fox/routines", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: routine.id, enabled }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setError(data.error || `HTTP ${response.status}`);
        return;
      }
      await loadSettings();
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunRoutineNow = async (routine: FoxRoutineRecord) => {
    setBusyKey(`routine-run:${routine.id}`);
    setError(null);
    try {
      const response = await fetch("/api/fox/routines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run", id: routine.id, manual: true }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        settings?: FoxSettingsSnapshot;
      };
      if (!response.ok) {
        setError(data.error || `HTTP ${response.status}`);
        return;
      }
      if (data.settings && isFoxSettingsSnapshot(data.settings)) {
        setSnapshot(data.settings);
      } else {
        await loadSettings();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteRoutine = async (id: string) => {
    setBusyKey(`routine:${id}`);
    setError(null);
    try {
      const response = await fetch(`/api/fox/routines?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setError(data.error || `HTTP ${response.status}`);
        return;
      }
      await loadSettings();
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateRoutine = async (event: FormEvent) => {
    event.preventDefault();
    if (!routineName.trim() || !routineInstruction.trim()) return;
    setBusyKey("routine:create");
    setError(null);
    try {
      const response = await fetch("/api/fox/routines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: routineName.trim(),
          instruction: routineInstruction.trim(),
          template: "custom",
          trigger: { kind: "schedule", timeOfDay: routineTime || "09:00", weekdaysOnly: true },
        }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setError(data.error || `HTTP ${response.status}`);
        return;
      }
      setRoutineName("");
      setRoutineInstruction("");
      setRoutineFormOpen(false);
      await loadSettings();
    } finally {
      setBusyKey(null);
    }
  };

  if (loading && !snapshot) {
    return (
      <div className="fox-settings-loading" role="status">
        {t("settingsConfig.loadingSettings")}
      </div>
    );
  }

  const capOptions = snapshot
    ? [...new Set([...DAILY_CAP_OPTIONS, snapshot.attention.dailyProactiveCap])].sort((a, b) => a - b)
    : DAILY_CAP_OPTIONS;

  return (
    <div className="fox-settings-root" data-testid="fox-settings-root">
      {error && (
        <Alert variant="error" description={error} onDismiss={() => setError(null)} />
      )}

      {!snapshot ? (
        <button
          type="button"
          className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
          onClick={() => { void loadSettings(); }}
        >
          <RefreshCw size={13} aria-hidden="true" />
          <span>{t("chatWindow.retry")}</span>
        </button>
      ) : (
        <>
          <div className="fox-settings-tabs" role="tablist" data-testid="fox-settings-tabs">
            <button
              type="button"
              role="tab"
              aria-selected={activeSubTab === "memory"}
              data-testid="fox-tab-memory"
              className={`fox-settings-tab ui-focus-ring${activeSubTab === "memory" ? " is-active" : ""}`}
              onClick={() => setActiveSubTab("memory")}
            >
              <Brain size={13} aria-hidden="true" />
              <span>{t("fox.settings.tabMemory")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSubTab === "automation"}
              data-testid="fox-tab-automation"
              className={`fox-settings-tab ui-focus-ring${activeSubTab === "automation" ? " is-active" : ""}`}
              onClick={() => setActiveSubTab("automation")}
            >
              <Clock size={13} aria-hidden="true" />
              <span>{t("fox.settings.tabAutomation")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSubTab === "safety"}
              data-testid="fox-tab-safety"
              className={`fox-settings-tab ui-focus-ring${activeSubTab === "safety" ? " is-active" : ""}`}
              onClick={() => setActiveSubTab("safety")}
            >
              <Shield size={13} aria-hidden="true" />
              <span>{t("fox.settings.tabSafety")}</span>
            </button>
          </div>

          {activeSubTab === "memory" && <OmpMemoryExplorer onRunFoxPrompt={onRunFoxPrompt} />}

          {activeSubTab === "automation" && (
            <>
              <SettingsGroup
                testId="fox-settings-routines"
                searchId="fox-routines"
                title={t("fox.settings.routinesTitle")}
                description={t("fox.settings.routinesDesc")}
                action={(
                  <button
                    type="button"
                    className="settings-header-btn ui-focus-ring"
                    data-testid="fox-add-routine-toggle"
                    onClick={() => setRoutineFormOpen((prev) => !prev)}
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>{t("fox.settings.addRoutine")}</span>
                  </button>
                )}
              >
                {routineFormOpen && (
                  <form className="fox-settings-inline-form" onSubmit={(e) => { void handleCreateRoutine(e); }}>
                    <div className="fox-settings-form-row">
                      <input
                        type="text"
                        className="fox-settings-input"
                        aria-label={t("fox.settings.routineNamePlaceholder")}
                        placeholder={t("fox.settings.routineNamePlaceholder")}
                        value={routineName}
                        onChange={(e) => setRoutineName(e.target.value)}
                        required
                      />
                      <input
                        type="time"
                        className="fox-settings-time"
                        aria-label={t("fox.settings.routineTimeLabel")}
                        value={routineTime}
                        onChange={(e) => setRoutineTime(e.target.value)}
                      />
                    </div>
                    <div className="fox-settings-form-row">
                      <input
                        type="text"
                        className="fox-settings-input"
                        aria-label={t("fox.settings.routineInstructionPlaceholder")}
                        placeholder={t("fox.settings.routineInstructionPlaceholder")}
                        value={routineInstruction}
                        onChange={(e) => setRoutineInstruction(e.target.value)}
                        required
                      />
                      <button
                        type="submit"
                        className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
                        data-testid="fox-save-routine-btn"
                        disabled={busyKey === "routine:create"}
                      >
                        {t("fox.settings.saveRoutine")}
                      </button>
                    </div>
                  </form>
                )}

                <ul className="fox-settings-list">
                  {snapshot.routines.map((routine) => (
                    <li key={routine.id} className="fox-settings-row" data-testid={`fox-routine-row-${routine.id}`}>
                      <div className="fox-settings-row-main">
                        <div className="fox-settings-row-title-line">
                          <span className="fox-settings-row-title">{routine.name}</span>
                          <span className="fox-settings-pill">
                            {formatTriggerLabel(routine, t)}
                          </span>
                        </div>
                        <div className="fox-settings-row-meta">{routine.instruction}</div>
                        {routine.lastRunSummary && (
                          <div className="fox-settings-routine-run" data-testid={`fox-routine-summary-${routine.id}`}>
                            {routine.lastRunSummary}
                          </div>
                        )}
                      </div>
                      <div className="fox-settings-row-actions">
                        <button
                          type="button"
                          className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                          data-testid={`fox-routine-run-${routine.id}`}
                          disabled={busyKey === `routine-run:${routine.id}`}
                          onClick={() => { void handleRunRoutineNow(routine); }}
                        >
                          <Play size={12} aria-hidden="true" />
                          <span>{t("fox.settings.runNow")}</span>
                        </button>
                        <ToggleSwitch
                          checked={routine.enabled}
                          disabled={busyKey === `routine:${routine.id}`}
                          aria-label={`${routine.name} toggle`}
                          onChange={(checked) => { void handleToggleRoutine(routine, checked); }}
                        />
                        {routine.template === "custom" && (
                          <button
                            type="button"
                            className="fox-icon-btn fox-icon-btn-danger ui-focus-ring"
                            aria-label={`${t("fox.settings.deleteRoutine")}: ${routine.name}`}
                            title={t("fox.settings.deleteRoutine")}
                            disabled={busyKey === `routine:${routine.id}`}
                            onClick={() => { void handleDeleteRoutine(routine.id); }}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </SettingsGroup>

              <SettingsGroup
                testId="fox-settings-attention"
                searchId="fox-quiet-hours"
                title={t("fox.settings.attentionTitle")}
                description={t("fox.settings.attentionDesc")}
              >
                <SettingsRow
                  label={t("fox.settings.quietHoursEnable")}
                  description={t("fox.settings.quietHoursRangeLabel")}
                >
                  <ToggleSwitch
                    id="fox-quiet-hours-toggle"
                    checked={snapshot.attention.quietHours.enabled}
                    disabled={busyKey === "attention:quietToggle"}
                    aria-label={t("fox.settings.quietHoursEnable")}
                    onChange={(checked) => {
                      void patchFoxSettings("attention:quietToggle", {
                        attention: { quietHours: { enabled: checked } },
                      });
                    }}
                  />
                </SettingsRow>

                <div className={`fox-settings-row${snapshot.attention.quietHours.enabled ? "" : " is-dimmed"}`}>
                  <div className="fox-settings-row-main">
                    <div className="fox-settings-row-title">
                      {t("fox.settings.quietStartLabel")} – {t("fox.settings.quietEndLabel")}
                    </div>
                  </div>
                  <div className="fox-settings-row-actions">
                    <input
                      type="time"
                      className="fox-settings-time"
                      aria-label={t("fox.settings.quietStartLabel")}
                      value={snapshot.attention.quietHours.start}
                      disabled={!snapshot.attention.quietHours.enabled}
                      onChange={(e) => {
                        void patchFoxSettings("attention:quietStart", {
                          attention: { quietHours: { start: e.target.value } },
                        });
                      }}
                    />
                    <span className="fox-settings-row-meta">–</span>
                    <input
                      type="time"
                      className="fox-settings-time"
                      aria-label={t("fox.settings.quietEndLabel")}
                      value={snapshot.attention.quietHours.end}
                      disabled={!snapshot.attention.quietHours.enabled}
                      onChange={(e) => {
                        void patchFoxSettings("attention:quietEnd", {
                          attention: { quietHours: { end: e.target.value } },
                        });
                      }}
                    />
                  </div>
                </div>

                <SettingsRow
                  label={t("fox.settings.dailyCapLabel")}
                  description={t("fox.settings.usageToday", {
                    sent: snapshot.proactiveUsageToday.sentCount,
                    cap: snapshot.attention.dailyProactiveCap,
                    quietSuppressed: snapshot.proactiveUsageToday.suppressedQuietCount,
                    budgetSuppressed: snapshot.proactiveUsageToday.suppressedBudgetCount,
                  })}
                >
                  <SettingsSegmented<string>
                    size="sm"
                    aria-label={t("fox.settings.dailyCapLabel")}
                    value={String(snapshot.attention.dailyProactiveCap)}
                    onChange={(next) => {
                      const nextCap = Number(next);
                      if (Number.isFinite(nextCap)) {
                        void patchFoxSettings("attention:cap", { attention: { dailyProactiveCap: nextCap } });
                      }
                    }}
                    options={capOptions.map((cap) => ({ value: String(cap), label: String(cap) }))}
                  />
                </SettingsRow>

                <div className="fox-card-footnote" data-testid="fox-quiet-hours-guarantee">
                  <ShieldCheck size={13} className="fox-card-footnote-icon is-success" aria-hidden="true" />
                  <span>{t("fox.settings.quietGuarantee", { count: snapshot.activeAuthorizedMissionsCount })}</span>
                </div>
              </SettingsGroup>
            </>
          )}

          {activeSubTab === "safety" && (
            <>
              <SettingsGroup
                testId="fox-settings-rules"
                searchId="fox-rules"
                title={t("fox.settings.rulesTitle")}
                description={t("fox.settings.rulesDesc")}
                action={(
                  <button
                    type="button"
                    className="settings-header-btn ui-focus-ring"
                    data-testid="fox-add-rule-toggle"
                    onClick={() => setRuleFormOpen((prev) => !prev)}
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>{t("fox.settings.addRule")}</span>
                  </button>
                )}
              >
                {ruleFormOpen && (
                  <form className="fox-settings-inline-form" onSubmit={(e) => { void handleCreateRule(e); }}>
                    <div className="fox-settings-form-row">
                      <input
                        type="text"
                        className="fox-settings-input"
                        aria-label={t("fox.settings.ruleLabelPlaceholder")}
                        placeholder={t("fox.settings.ruleLabelPlaceholder")}
                        value={ruleLabel}
                        onChange={(e) => setRuleLabel(e.target.value)}
                        required
                      />
                      <ThemedSelect
                        className="fox-settings-themed-select"
                        aria-label={t("fox.settings.ruleEffectLabel")}
                        value={ruleEffect}
                        onChange={(next) => setRuleEffect(next === "allow" ? "allow" : "read_only_lock")}
                        options={[
                          { value: "read_only_lock", label: t("fox.settings.effectReadOnlyLock") },
                          { value: "allow", label: t("fox.settings.effectAllow") },
                        ]}
                      />
                    </div>
                    <div className="fox-settings-form-row">
                      <input
                        type="text"
                        className="fox-settings-input"
                        aria-label={t("fox.settings.ruleRootPlaceholder")}
                        placeholder={t("fox.settings.ruleRootPlaceholder")}
                        value={ruleRoot}
                        onChange={(e) => setRuleRoot(e.target.value)}
                        required
                      />
                      <button
                        type="submit"
                        className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
                        data-testid="fox-save-rule-btn"
                        disabled={busyKey === "rule:create"}
                      >
                        {t("fox.settings.saveRule")}
                      </button>
                    </div>
                  </form>
                )}

                {snapshot.rules.length === 0 ? (
                  <div className="fox-settings-empty">{t("fox.settings.rulesEmpty")}</div>
                ) : (
                  <ul className="fox-settings-list">
                    {snapshot.rules.map((rule) => (
                      <li key={rule.id} className="fox-settings-row" data-testid={`fox-rule-row-${rule.id}`}>
                        <div className="fox-settings-row-main">
                          <div className="fox-settings-row-title-line">
                            <span className="fox-settings-row-title">{rule.label}</span>
                            <span
                              className={`fox-settings-pill ${
                                rule.effect === "read_only_lock" ? "fox-settings-pill-lock" : "fox-settings-pill-allow"
                              }`}
                            >
                              {rule.effect === "read_only_lock"
                                ? t("fox.settings.effectReadOnlyLock")
                                : t("fox.settings.effectAllow")}
                            </span>
                          </div>
                          <div className="fox-settings-row-meta fox-settings-mono">
                            {formatRuleScope(rule, t("fox.settings.scopeGlobal"))}
                          </div>
                        </div>
                        <div className="fox-settings-row-actions">
                          <ToggleSwitch
                            checked={rule.enabled}
                            disabled={busyKey === `rule:${rule.id}`}
                            aria-label={`${rule.label} toggle`}
                            onChange={(checked) => { void handleToggleRule(rule, checked); }}
                          />
                          <button
                            type="button"
                            className="fox-icon-btn fox-icon-btn-danger ui-focus-ring"
                            aria-label={`${t("fox.settings.deleteRule")}: ${rule.label}`}
                            title={t("fox.settings.deleteRule")}
                            disabled={busyKey === `rule:${rule.id}`}
                            onClick={() => { void handleDeleteRule(rule.id); }}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="fox-card-footnote">
                  <ShieldAlert size={13} className="fox-card-footnote-icon is-warning" aria-hidden="true" />
                  <span>{t("fox.settings.tier3InvariantNote")}</span>
                </div>
              </SettingsGroup>

              <SettingsGroup
                testId="fox-settings-roster"
                searchId="fox-roster"
                title={t("fox.settings.rosterTitle")}
                description={t("fox.settings.rosterDesc")}
                action={(
                  <ToggleSwitch
                    id="fox-roster-multi-toggle"
                    checked={snapshot.roster.multiPersonaEnabled}
                    disabled={busyKey === "roster:multi"}
                    aria-label={t("fox.settings.rosterEnableMulti")}
                    onChange={(checked) => {
                      void patchFoxSettings("roster:multi", {
                        roster: { multiPersonaEnabled: checked },
                      });
                    }}
                  />
                )}
              >
                {!snapshot.roster.multiPersonaEnabled ? (
                  <div className="fox-settings-empty">{t("fox.settings.rosterCollapsedHint")}</div>
                ) : (
                  <ul className="fox-settings-list">
                    {snapshot.roster.profiles.map((profile) => (
                      <li key={profile.id} className="fox-settings-row" data-testid={`fox-roster-profile-${profile.id}`}>
                        <div className="fox-settings-row-main">
                          <div className="fox-settings-row-title-line">
                            <span className="fox-settings-row-title">{profile.name}</span>
                            <span className="fox-settings-row-tag">@{profile.persona.slug}</span>
                          </div>
                          <div className="fox-settings-row-meta">{profile.role}</div>
                        </div>
                        <ToggleSwitch
                          checked={profile.enabled}
                          disabled={profile.id === "fox-coordinator" || busyKey === `roster:${profile.id}`}
                          aria-label={`${profile.name} profile toggle`}
                          onChange={(checked) => {
                            void patchFoxSettings(`roster:${profile.id}`, {
                              roster: { toggleProfile: { id: profile.id, enabled: checked } },
                            });
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </SettingsGroup>
            </>
          )}
        </>
      )}
    </div>
  );
}
