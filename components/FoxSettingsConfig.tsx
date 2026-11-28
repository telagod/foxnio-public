"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Lock, Play, Plus, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { Alert } from "@/components/ui/field";
import { useI18n } from "@/lib/i18n";
import {
  isFoxSettingsSnapshot,
  type FoxActionKind,
  type FoxCustomRule,
  type FoxRoutineRecord,
  type FoxSettingsSnapshot,
} from "@/lib/fox/types";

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

export function FoxSettingsConfig({ cwd }: { cwd: string | null }) {
  const { t } = useI18n();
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
          {/* 1. Custom Rules & Read-Only Locks */}
          <section
            className="settings-card fox-settings-section"
            data-testid="fox-settings-rules"
            data-search-id="fox-rules"
          >
            <div className="fox-settings-section-head">
              <div>
                <h3 className="fox-settings-section-title">{t("fox.settings.rulesTitle")}</h3>
                <p className="fox-settings-section-desc">{t("fox.settings.rulesDesc")}</p>
              </div>
              <button
                type="button"
                className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                data-testid="fox-add-rule-toggle"
                onClick={() => setRuleFormOpen((prev) => !prev)}
              >
                <Plus size={13} aria-hidden="true" />
                <span>{t("fox.settings.addRule")}</span>
              </button>
            </div>

            <div className="fox-settings-tier3-note">
              <ShieldAlert size={14} aria-hidden="true" />
              <span>{t("fox.settings.tier3InvariantNote")}</span>
            </div>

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
                  <select
                    className="fox-settings-select"
                    aria-label={t("fox.settings.ruleEffectLabel")}
                    value={ruleEffect}
                    onChange={(e) => setRuleEffect(e.target.value === "allow" ? "allow" : "read_only_lock")}
                  >
                    <option value="read_only_lock">{t("fox.settings.effectReadOnlyLock")}</option>
                    <option value="allow">{t("fox.settings.effectAllow")}</option>
                  </select>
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
                      <div className="fox-settings-row-meta">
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
                        className="fox-briefing-icon-btn ui-focus-ring"
                        aria-label={`${t("fox.settings.deleteRule")}: ${rule.label}`}
                        title={t("fox.settings.deleteRule")}
                        disabled={busyKey === `rule:${rule.id}`}
                        onClick={() => { void handleDeleteRule(rule.id); }}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 2. Declarative Tier 1 Routines */}
          <section
            className="settings-card fox-settings-section"
            data-testid="fox-settings-routines"
            data-search-id="fox-routines"
          >
            <div className="fox-settings-section-head">
              <div>
                <h3 className="fox-settings-section-title">{t("fox.settings.routinesTitle")}</h3>
                <p className="fox-settings-section-desc">{t("fox.settings.routinesDesc")}</p>
              </div>
              <button
                type="button"
                className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                data-testid="fox-add-routine-toggle"
                onClick={() => setRoutineFormOpen((prev) => !prev)}
              >
                <Plus size={13} aria-hidden="true" />
                <span>{t("fox.settings.addRoutine")}</span>
              </button>
            </div>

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
                      <span className="fox-settings-pill fox-settings-pill-tier1">
                        <Lock size={10} aria-hidden="true" />
                        <span>{t("fox.settings.tier1Badge")}</span>
                      </span>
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
                        className="fox-briefing-icon-btn ui-focus-ring"
                        aria-label={`${t("fox.settings.deleteRoutine")}: ${routine.name}`}
                        title={t("fox.settings.deleteRoutine")}
                        disabled={busyKey === `routine:${routine.id}`}
                        onClick={() => { void handleDeleteRoutine(routine.id); }}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {/* 3. Quiet Hours & Attention Budget */}
          <section
            className="settings-card fox-settings-section"
            data-testid="fox-settings-attention"
            data-search-id="fox-quiet-hours"
          >
            <div className="fox-settings-section-head">
              <div>
                <h3 className="fox-settings-section-title">{t("fox.settings.attentionTitle")}</h3>
                <p className="fox-settings-section-desc">{t("fox.settings.attentionDesc")}</p>
              </div>
            </div>

            <div className="fox-settings-guarantee" data-testid="fox-quiet-hours-guarantee">
              {t("fox.settings.quietGuarantee", { count: snapshot.activeAuthorizedMissionsCount })}
            </div>

            <div className="fox-settings-row">
              <div className="fox-settings-row-main">
                <div className="fox-settings-row-title">{t("fox.settings.quietHoursEnable")}</div>
                <div className="fox-settings-row-meta">{t("fox.settings.quietHoursRangeLabel")}</div>
              </div>
              <div className="fox-settings-row-actions">
                <input
                  type="time"
                  className="fox-settings-time"
                  aria-label={t("fox.settings.quietStartLabel")}
                  value={snapshot.attention.quietHours.start}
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
                  onChange={(e) => {
                    void patchFoxSettings("attention:quietEnd", {
                      attention: { quietHours: { end: e.target.value } },
                    });
                  }}
                />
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
              </div>
            </div>

            <div className="fox-settings-row">
              <div className="fox-settings-row-main">
                <div className="fox-settings-row-title">{t("fox.settings.dailyCapLabel")}</div>
                <div className="fox-settings-row-meta">
                  {t("fox.settings.usageToday", {
                    sent: snapshot.proactiveUsageToday.sentCount,
                    cap: snapshot.attention.dailyProactiveCap,
                    quietSuppressed: snapshot.proactiveUsageToday.suppressedQuietCount,
                    budgetSuppressed: snapshot.proactiveUsageToday.suppressedBudgetCount,
                  })}
                </div>
              </div>
              <select
                className="fox-settings-select"
                aria-label={t("fox.settings.dailyCapLabel")}
                value={String(snapshot.attention.dailyProactiveCap)}
                onChange={(e) => {
                  const nextCap = Number(e.target.value);
                  if (Number.isFinite(nextCap)) {
                    void patchFoxSettings("attention:cap", { attention: { dailyProactiveCap: nextCap } });
                  }
                }}
              >
                {DAILY_CAP_OPTIONS.map((cap) => (
                  <option key={cap} value={String(cap)}>
                    {cap} / day
                  </option>
                ))}
              </select>
            </div>
          </section>

          {/* 4. v2.5 Multi-Role Roster Readiness */}
          <section
            className="settings-card fox-settings-section"
            data-testid="fox-settings-roster"
            data-search-id="fox-roster"
          >
            <div className="fox-settings-section-head">
              <div>
                <h3 className="fox-settings-section-title">{t("fox.settings.rosterTitle")}</h3>
                <p className="fox-settings-section-desc">{t("fox.settings.rosterDesc")}</p>
              </div>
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
            </div>

            <ul className="fox-settings-list">
              {snapshot.roster.profiles.map((profile) => (
                <li key={profile.id} className="fox-settings-row" data-testid={`fox-roster-profile-${profile.id}`}>
                  <div className="fox-settings-row-main">
                    <div className="fox-settings-row-title-line">
                      <span className="fox-settings-row-title">{profile.name}</span>
                      <span className="fox-settings-pill">@{profile.persona.slug}</span>
                      {profile.defaultReadOnly && (
                        <span className="fox-settings-pill fox-settings-pill-tier1">
                          {t("fox.settings.tier1Badge")}
                        </span>
                      )}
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
          </section>
        </>
      )}
    </div>
  );
}
