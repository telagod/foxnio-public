"use client";

import { useEffect, useState, type CSSProperties } from "react";
import {
  Activity,
  AtSign,
  BookOpen,
  Code2,
  Compass,
  FlaskConical,
  GitBranch,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCog,
  Users,
  X,
} from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type {
  FoxEmployeeCategory,
  FoxEmployeeLiveSummary,
  FoxEmployeeTemplate,
} from "@/lib/fox/types";
import type {
  FoxEmployeeDetailResult,
  FoxEmployeeMutationOutcome,
  HireFoxEmployeeInput,
  ResetEmployeeContextOutcome,
  UpdateFoxEmployeeInput,
} from "@/hooks/useFoxState";
import { StateDot } from "./SessionSidebar-hovercard";

export interface FoxTeamProjectOption {
  path: string;
  name: string;
}

export interface FoxTeamPanelProps {
  employees: FoxEmployeeLiveSummary[];
  templates?: FoxEmployeeTemplate[];
  availableProjects?: FoxTeamProjectOption[];
  openHireNonce?: number;
  onHire: (input: HireFoxEmployeeInput) => Promise<FoxEmployeeMutationOutcome>;
  onUpdate: (id: string, patch: UpdateFoxEmployeeInput) => Promise<FoxEmployeeMutationOutcome>;
  onFire: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onResetContext: (id: string) => Promise<ResetEmployeeContextOutcome>;
  onLoadDetail?: (id: string) => Promise<FoxEmployeeDetailResult>;
  onMentionEmployee?: (employee: FoxEmployeeLiveSummary) => void;
  onInspectWorker?: (sessionId: string) => void;
}

const CATEGORIES: readonly FoxEmployeeCategory[] = [
  "engineering",
  "review",
  "testing",
  "ops",
  "research",
  "custom",
];

/** Render the role icon matching an AI employee's `avatarVariant`. */
export function renderFoxEmployeeIcon(variant: string | undefined, size = 14) {
  switch (variant) {
    case "code":
      return <Code2 size={size} aria-hidden="true" />;
    case "shield":
      return <ShieldCheck size={size} aria-hidden="true" />;
    case "flask":
      return <FlaskConical size={size} aria-hidden="true" />;
    case "pulse":
      return <Activity size={size} aria-hidden="true" />;
    case "compass":
      return <Compass size={size} aria-hidden="true" />;
    case "book":
      return <BookOpen size={size} aria-hidden="true" />;
    case "fox":
      return <Sparkles size={size} aria-hidden="true" />;
    default:
      return <UserCog size={size} aria-hidden="true" />;
  }
}

/** Build a safe `--emp-accent` inline CSS custom property from a validated token name. */
export function foxEmployeeAccentStyle(token: string | undefined): CSSProperties | undefined {
  if (!token || !/^--[a-zA-Z0-9-]+$/.test(token)) return undefined;
  return { "--emp-accent": `var(${token})` } as CSSProperties;
}

const renderAvatarIcon = renderFoxEmployeeIcon;
const accentStyleOf = foxEmployeeAccentStyle;

function parseSkillsCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function toggleListValue(list: string[], value: string): string[] {
  return list.includes(value)
    ? list.filter((item) => item !== value)
    : [...list, value];
}

export function FoxTeamPanel({
  employees,
  templates: templatesProp,
  availableProjects = [],
  openHireNonce = 0,
  onHire,
  onUpdate,
  onFire,
  onResetContext,
  onLoadDetail,
  onMentionEmployee,
  onInspectWorker,
}: FoxTeamPanelProps) {
  const { t } = useI18n();
  const [hireOpen, setHireOpen] = useState(false);

  useEffect(() => {
    if (openHireNonce > 0) setHireOpen(true);
  }, [openHireNonce]);
  const [hireTab, setHireTab] = useState<"templates" | "custom">("templates");
  const [fetchedTemplates, setFetchedTemplates] = useState<FoxEmployeeTemplate[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; isError?: boolean } | null>(null);
  const [confirmFireId, setConfirmFireId] = useState<string | null>(null);

  // Custom hire form state
  const [customName, setCustomName] = useState("");
  const [customSlug, setCustomSlug] = useState("");
  const [customRole, setCustomRole] = useState("");
  const [customCategory, setCustomCategory] = useState<FoxEmployeeCategory>("engineering");
  const [customModel, setCustomModel] = useState("");
  const [customSkills, setCustomSkills] = useState("");
  const [customInstructions, setCustomInstructions] = useState("");
  const [customReadOnly, setCustomReadOnly] = useState(true);
  const [customProjects, setCustomProjects] = useState<string[]>([]);

  // Inline editor state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState("");
  const [editCategory, setEditCategory] = useState<FoxEmployeeCategory>("custom");
  const [editModel, setEditModel] = useState("");
  const [editSkills, setEditSkills] = useState("");
  const [editInstructions, setEditInstructions] = useState("");
  const [editReadOnly, setEditReadOnly] = useState(true);
  const [editProjects, setEditProjects] = useState<string[]>([]);
  const [editMemory, setEditMemory] = useState("");
  const [editMemoryLoaded, setEditMemoryLoaded] = useState(false);
  const [editLoading, setEditLoading] = useState(false);

  const templates = templatesProp ?? fetchedTemplates;

  useEffect(() => {
    if (templatesProp) return;
    let cancelled = false;
    fetch("/api/fox/employees", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { templates?: FoxEmployeeTemplate[] } | null) => {
        if (!cancelled && data && Array.isArray(data.templates)) {
          setFetchedTemplates(data.templates);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [templatesProp]);

  const activeCount = employees.filter((e) => e.enabled).length;
  const specializedActiveCount = employees.filter((e) => e.enabled && e.id !== "fox-coordinator").length;

  const resetCustomForm = () => {
    setCustomName("");
    setCustomSlug("");
    setCustomRole("");
    setCustomCategory("engineering");
    setCustomModel("");
    setCustomSkills("");
    setCustomInstructions("");
    setCustomReadOnly(true);
    setCustomProjects([]);
  };

  const handleHireTemplate = async (tpl: FoxEmployeeTemplate) => {
    if (busyKey) return;
    setBusyKey(`hire:${tpl.templateId}`);
    setFeedback(null);
    try {
      const outcome = await onHire({ templateId: tpl.templateId });
      if (!outcome.ok) {
        setFeedback({ text: outcome.error ?? "Failed to hire employee", isError: true });
      } else {
        setHireOpen(false);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleHireCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyKey || !customName.trim()) return;
    setBusyKey("hire:custom");
    setFeedback(null);
    try {
      const outcome = await onHire({
        name: customName.trim(),
        ...(customSlug.trim() ? { slug: customSlug.trim() } : {}),
        ...(customRole.trim() ? { role: customRole.trim() } : {}),
        category: customCategory,
        defaultReadOnly: customReadOnly,
        ...(customModel.trim() ? { defaultModel: customModel.trim() } : {}),
        ...(customInstructions.trim() ? { instructions: customInstructions.trim() } : {}),
        boundSkills: parseSkillsCsv(customSkills),
        ...(customProjects.length > 0 ? { allowedProjects: customProjects } : {}),
      });
      if (!outcome.ok) {
        setFeedback({ text: outcome.error ?? "Failed to create employee", isError: true });
        return;
      }
      resetCustomForm();
      setHireOpen(false);
    } finally {
      setBusyKey(null);
    }
  };

  const openEditor = async (emp: FoxEmployeeLiveSummary) => {
    if (editingId === emp.id) {
      setEditingId(null);
      return;
    }
    setEditingId(emp.id);
    setEditRole(emp.role);
    setEditCategory(emp.category ?? "custom");
    setEditModel(emp.defaultModel ?? "");
    setEditSkills((emp.boundSkills ?? []).join(", "));
    setEditInstructions(emp.instructions ?? "");
    setEditReadOnly(emp.defaultReadOnly);
    setEditProjects(emp.allowedProjects ?? []);
    setEditMemory("");
    setEditMemoryLoaded(false);
    setFeedback(null);
    if (!onLoadDetail) return;
    setEditLoading(true);
    try {
      const detail = await onLoadDetail(emp.id);
      if (detail.ok && detail.memory) {
        setEditMemory(detail.memory.content);
        setEditMemoryLoaded(true);
      }
    } finally {
      setEditLoading(false);
    }
  };

  const handleSaveEditor = async (emp: FoxEmployeeLiveSummary) => {
    if (busyKey) return;
    setBusyKey(`save:${emp.id}`);
    setFeedback(null);
    try {
      const outcome = await onUpdate(emp.id, {
        role: editRole.trim() || emp.role,
        category: editCategory,
        defaultModel: editModel.trim() || null,
        boundSkills: parseSkillsCsv(editSkills),
        instructions: editInstructions,
        defaultReadOnly: editReadOnly,
        allowedProjects: editProjects,
        ...(editMemoryLoaded ? { memoryContent: editMemory } : {}),
      });
      if (!outcome.ok) {
        setFeedback({ text: outcome.error ?? "Save failed", isError: true });
        return;
      }
      setEditingId(null);
    } finally {
      setBusyKey(null);
    }
  };

  const handleReset = async (emp: FoxEmployeeLiveSummary) => {
    if (busyKey) return;
    setBusyKey(`reset:${emp.id}`);
    setFeedback(null);
    try {
      const res = await onResetContext(emp.id);
      if (!res.ok) {
        setFeedback({ text: res.error ?? "Reset failed", isError: true });
      } else {
        setFeedback({ text: t("fox.team.contextResetDone", { count: res.archivedCount ?? 0 }) });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleEnabled = async (emp: FoxEmployeeLiveSummary) => {
    if (busyKey) return;
    setBusyKey(`toggle:${emp.id}`);
    setFeedback(null);
    try {
      const res = await onUpdate(emp.id, { enabled: !emp.enabled });
      if (!res.ok) {
        setFeedback({ text: res.error ?? "Update failed", isError: true });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmFire = async (emp: FoxEmployeeLiveSummary) => {
    if (busyKey) return;
    setBusyKey(`fire:${emp.id}`);
    setFeedback(null);
    try {
      const res = await onFire(emp.id);
      if (!res.ok) {
        setFeedback({ text: res.error ?? "Fire failed", isError: true });
      } else {
        setConfirmFireId(null);
        if (editingId === emp.id) setEditingId(null);
      }
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="fox-wb-panel fox-team-panel" data-testid="fox-team-panel">
      <div className="fox-team-toolbar">
        <div>
          <div className="fox-wb-title">{t("fox.team.title")}</div>
          <div className="fox-wb-subtitle">
            {t("fox.team.subtitle", { active: activeCount, total: employees.length })}
          </div>
        </div>
        <button
          type="button"
          className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
          data-testid="fox-team-hire-toggle"
          onClick={() => setHireOpen((prev) => !prev)}
        >
          {hireOpen ? <X size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
          <span>{hireOpen ? t("fox.team.closeHire") : t("fox.team.hireButton")}</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`fox-team-feedback${feedback.isError ? " is-error" : ""}`}
          data-testid="fox-team-feedback"
        >
          {feedback.text}
        </div>
      )}

      {hireOpen && (
        <div className="fox-hire-drawer" data-testid="fox-hire-drawer">
          <div className="fox-hire-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={hireTab === "templates"}
              className={`fox-hire-tab-btn ui-focus-ring${hireTab === "templates" ? " active" : ""}`}
              data-testid="fox-hire-tab-templates"
              onClick={() => setHireTab("templates")}
            >
              {t("fox.team.tabTemplates")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={hireTab === "custom"}
              className={`fox-hire-tab-btn ui-focus-ring${hireTab === "custom" ? " active" : ""}`}
              data-testid="fox-hire-tab-custom"
              onClick={() => setHireTab("custom")}
            >
              {t("fox.team.tabCustom")}
            </button>
          </div>

          {hireTab === "templates" ? (
            <div className="fox-hire-template-grid">
              {templates.map((tpl) => {
                const existing = employees.find((e) => e.persona.slug === tpl.slug);
                const alreadyActive = Boolean(existing && existing.enabled);
                const inactiveBuiltIn = Boolean(existing && !existing.enabled);
                return (
                  <div
                    key={tpl.templateId}
                    className="fox-hire-template-card"
                    data-testid={`fox-hire-template-${tpl.templateId}`}
                  >
                    <div>
                      <div className="fox-hire-template-head">
                        <div className="fox-emp-title-row">
                          <span className="fox-emp-avatar" style={accentStyleOf(tpl.accentToken)}>
                            {renderAvatarIcon(tpl.avatarVariant)}
                          </span>
                          <span className="fox-emp-name">{tpl.name}</span>
                          <span className="fox-emp-slug-badge">@{tpl.slug}</span>
                        </div>
                        <button
                          type="button"
                          className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                          data-testid={`fox-hire-template-btn-${tpl.templateId}`}
                          disabled={alreadyActive || busyKey !== null}
                          onClick={() => { void handleHireTemplate(tpl); }}
                        >
                          {alreadyActive
                            ? t("fox.team.hiredBadge")
                            : inactiveBuiltIn
                              ? t("fox.team.reactivateBtn")
                              : t("fox.team.hireTemplateBtn")}
                        </button>
                      </div>
                      <div className="fox-hire-template-role">{tpl.role}</div>
                    </div>
                    <div className="fox-emp-skills">
                      <span className={`fox-emp-badge${tpl.defaultReadOnly ? " is-readonly" : ""}`}>
                        {tpl.defaultReadOnly ? t("fox.team.readOnlyBadge") : t("fox.team.writableBadge")}
                      </span>
                      {tpl.boundSkills.map((sk) => (
                        <span key={sk} className="fox-emp-skill-chip">{sk}</span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <form
              className="fox-hire-form"
              data-testid="fox-hire-custom-form"
              onSubmit={(e) => { void handleHireCustom(e); }}
            >
              <div className="fox-hire-form-row">
                <label className="fox-team-field">
                  <span>{t("fox.team.fieldName")}</span>
                  <input
                    type="text"
                    required
                    className="fox-team-input ui-focus-ring"
                    data-testid="fox-hire-name"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="Builder"
                  />
                </label>
                <label className="fox-team-field">
                  <span>{t("fox.team.fieldSlug")}</span>
                  <input
                    type="text"
                    className="fox-team-input ui-focus-ring"
                    data-testid="fox-hire-slug"
                    value={customSlug}
                    onChange={(e) => setCustomSlug(e.target.value)}
                    placeholder="builder"
                  />
                </label>
              </div>
              <div className="fox-hire-form-row">
                <label className="fox-team-field">
                  <span>{t("fox.team.fieldRole")}</span>
                  <input
                    type="text"
                    className="fox-team-input ui-focus-ring"
                    data-testid="fox-hire-role"
                    value={customRole}
                    onChange={(e) => setCustomRole(e.target.value)}
                    placeholder="Feature implementation & refactor engineer"
                  />
                </label>
                <label className="fox-team-field">
                  <span>{t("fox.team.fieldCategory")}</span>
                  <select
                    className="fox-team-select ui-focus-ring"
                    data-testid="fox-hire-category"
                    value={customCategory}
                    onChange={(e) => setCustomCategory(e.target.value as FoxEmployeeCategory)}
                  >
                    {CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>{t(`fox.team.category.${cat}`)}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="fox-hire-form-row">
                <label className="fox-team-field">
                  <span>{t("fox.team.fieldSkills")}</span>
                  <input
                    type="text"
                    className="fox-team-input ui-focus-ring"
                    data-testid="fox-hire-skills"
                    value={customSkills}
                    onChange={(e) => setCustomSkills(e.target.value)}
                    placeholder="code-review, tests"
                  />
                </label>
                <label className="fox-team-field">
                  <span>{t("fox.team.fieldModel")}</span>
                  <input
                    type="text"
                    className="fox-team-input ui-focus-ring"
                    data-testid="fox-hire-model"
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                  />
                </label>
              </div>
              <label className="fox-team-field">
                <span>{t("fox.team.fieldInstructions")}</span>
                <textarea
                  className="fox-team-textarea ui-focus-ring"
                  data-testid="fox-hire-instructions"
                  value={customInstructions}
                  onChange={(e) => setCustomInstructions(e.target.value)}
                />
              </label>
              <label className="fox-team-check-row">
                <input
                  type="checkbox"
                  data-testid="fox-hire-readonly"
                  checked={customReadOnly}
                  onChange={(e) => setCustomReadOnly(e.target.checked)}
                />
                <span>{t("fox.team.fieldReadOnly")}</span>
              </label>
              {availableProjects.length > 0 && (
                <div className="fox-team-field">
                  <span>{t("fox.team.fieldAllowedProjects")}</span>
                  <div className="fox-team-project-pills">
                    {availableProjects.map((proj) => {
                      const selected = customProjects.includes(proj.path);
                      return (
                        <button
                          key={proj.path}
                          type="button"
                          className={`fox-team-project-pill ui-focus-ring${selected ? " selected" : ""}`}
                          onClick={() => setCustomProjects((prev) => toggleListValue(prev, proj.path))}
                        >
                          {proj.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="fox-emp-actions">
                <button
                  type="submit"
                  className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                  data-testid="fox-hire-submit"
                  disabled={!customName.trim() || busyKey !== null}
                >
                  {t("fox.team.createSubmit")}
                </button>
                <button
                  type="button"
                  className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                  onClick={() => { resetCustomForm(); setHireOpen(false); }}
                >
                  {t("fox.team.cancel")}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {specializedActiveCount === 0 && !hireOpen && (
        <div className="fox-wb-muted" data-testid="fox-team-empty-hint">
          <Users size={13} style={{ marginRight: 6, verticalAlign: "-2px" }} aria-hidden="true" />
          <span>{t("fox.team.empty")}</span>
        </div>
      )}

      <ul className="fox-team-list" data-testid="fox-team-list">
        {employees.map((emp) => {
          const isCoordinator = emp.id === "fox-coordinator";
          const isEditing = editingId === emp.id;
          const confirmingFire = confirmFireId === emp.id;
          const slug = emp.persona.slug;
          return (
            <li
              key={emp.id}
              className={`fox-emp-card${emp.enabled ? "" : " is-paused"}`}
              data-testid={`fox-emp-card-${emp.id}`}
            >
              <div className="fox-emp-card-head">
                <div className="fox-emp-ident">
                  <span className="fox-emp-avatar" style={accentStyleOf(emp.persona.accentToken)}>
                    {renderAvatarIcon(emp.persona.avatarVariant)}
                  </span>
                  <div>
                    <div className="fox-emp-title-row">
                      <span className="fox-emp-name">{emp.name}</span>
                      <span className="fox-emp-slug-badge">@{slug}</span>
                      {isCoordinator ? (
                        <span className="fox-emp-badge">{t("fox.team.coordinatorBadge")}</span>
                      ) : emp.builtIn ? (
                        <span className="fox-emp-badge">{t("fox.team.builtInBadge")}</span>
                      ) : null}
                      {emp.hiredBy === "auto" && (
                        <span className="fox-emp-badge" data-testid={`fox-emp-autohired-${emp.id}`}>
                          {t("fox.team.autoHiredBadge")}
                        </span>
                      )}
                      {!emp.enabled && (
                        <span className="fox-emp-badge is-readonly">{t("fox.team.pausedBadge")}</span>
                      )}
                    </div>
                    <div className="fox-emp-role">{emp.role}</div>
                  </div>
                </div>
                <div className="fox-emp-badges">
                  <span className={`fox-emp-badge${emp.defaultReadOnly ? " is-readonly" : ""}`}>
                    {emp.defaultReadOnly ? t("fox.team.readOnlyBadge") : t("fox.team.writableBadge")}
                  </span>
                  {emp.category && (
                    <span className="fox-emp-badge">{t(`fox.team.category.${emp.category}`)}</span>
                  )}
                  {emp.unreadInboxCount > 0 && (
                    <span className="fox-fleet-chip-unread">
                      {t("fox.team.unreadEvents", { count: emp.unreadInboxCount })}
                    </span>
                  )}
                </div>
              </div>

              {(emp.boundSkills?.length ?? 0) > 0 && (
                <div className="fox-emp-skills">
                  {emp.boundSkills!.map((sk) => (
                    <span key={sk} className="fox-emp-skill-chip">{sk}</span>
                  ))}
                </div>
              )}

              {emp.activeWorkers.length > 0 ? (
                <div className="fox-emp-workers">
                  {emp.activeWorkers.map((w) => {
                    const dotState = w.status === "needs_input"
                      ? "warning"
                      : w.status === "error"
                        ? "error"
                        : w.status === "running"
                          ? "ongoing"
                          : "done";
                    return (
                      <button
                        key={w.workerId}
                        type="button"
                        className="fox-emp-worker-chip ui-focus-ring"
                        data-testid={`fox-emp-worker-${w.workerId}`}
                        onClick={() => onInspectWorker?.(w.sessionId)}
                      >
                        <StateDot state={dotState} size={9} />
                        <span>{w.projectName}</span>
                        {w.branch && (
                          <span className="fox-fleet-chip-branch">
                            <GitBranch size={9} aria-hidden="true" />
                            <span>{w.branch}</span>
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="fox-wb-muted">{t("fox.team.noSessions")}</div>
              )}

              {!isEditing && emp.memoryPreview && (
                <div className="fox-project-card-preview">{emp.memoryPreview}</div>
              )}

              <div className="fox-emp-actions">
                {!isCoordinator && emp.enabled && onMentionEmployee && (
                  <button
                    type="button"
                    className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                    data-testid={`fox-emp-assign-${emp.id}`}
                    onClick={() => onMentionEmployee(emp)}
                  >
                    <AtSign size={11} aria-hidden="true" />
                    <span>{t("fox.team.assignAction", { slug })}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                  data-testid={`fox-emp-edit-${emp.id}`}
                  onClick={() => { void openEditor(emp); }}
                >
                  <Settings2 size={11} aria-hidden="true" />
                  <span>{t("fox.team.editAction")}</span>
                </button>
                {!isCoordinator && (
                  <>
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                      data-testid={`fox-emp-reset-${emp.id}`}
                      disabled={busyKey !== null}
                      onClick={() => { void handleReset(emp); }}
                    >
                      <RotateCcw size={11} aria-hidden="true" />
                      <span>{t("fox.team.resetContext")}</span>
                    </button>
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                      data-testid={`fox-emp-toggle-${emp.id}`}
                      disabled={busyKey !== null}
                      onClick={() => { void handleToggleEnabled(emp); }}
                    >
                      {emp.enabled ? <Pause size={11} aria-hidden="true" /> : <Play size={11} aria-hidden="true" />}
                      <span>{emp.enabled ? t("fox.team.pauseAction") : t("fox.team.resumeAction")}</span>
                    </button>
                    {confirmingFire ? (
                      <>
                        <button
                          type="button"
                          className="fox-approval-btn fox-approval-btn-deny ui-focus-ring"
                          data-testid={`fox-emp-fire-confirm-${emp.id}`}
                          disabled={busyKey !== null}
                          onClick={() => { void handleConfirmFire(emp); }}
                        >
                          <span>{t("fox.team.fireConfirm", { slug })}</span>
                        </button>
                        <button
                          type="button"
                          className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                          onClick={() => setConfirmFireId(null)}
                        >
                          <span>{t("fox.team.cancel")}</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="fox-approval-btn fox-approval-btn-deny ui-focus-ring"
                        data-testid={`fox-emp-fire-${emp.id}`}
                        disabled={busyKey !== null}
                        onClick={() => setConfirmFireId(emp.id)}
                      >
                        <Trash2 size={11} aria-hidden="true" />
                        <span>{t("fox.team.fireAction")}</span>
                      </button>
                    )}
                  </>
                )}
              </div>

              {isEditing && (
                <div className="fox-emp-editor" data-testid={`fox-emp-editor-${emp.id}`}>
                  <div className="fox-hire-form-row">
                    <label className="fox-team-field">
                      <span>{t("fox.team.fieldRole")}</span>
                      <input
                        type="text"
                        className="fox-team-input ui-focus-ring"
                        data-testid={`fox-emp-edit-role-${emp.id}`}
                        value={editRole}
                        onChange={(e) => setEditRole(e.target.value)}
                      />
                    </label>
                    <label className="fox-team-field">
                      <span>{t("fox.team.fieldModel")}</span>
                      <input
                        type="text"
                        className="fox-team-input ui-focus-ring"
                        data-testid={`fox-emp-edit-model-${emp.id}`}
                        value={editModel}
                        onChange={(e) => setEditModel(e.target.value)}
                      />
                    </label>
                  </div>
                  <label className="fox-team-field">
                    <span>{t("fox.team.fieldSkills")}</span>
                    <input
                      type="text"
                      className="fox-team-input ui-focus-ring"
                      data-testid={`fox-emp-edit-skills-${emp.id}`}
                      value={editSkills}
                      onChange={(e) => setEditSkills(e.target.value)}
                    />
                  </label>
                  <label className="fox-team-field">
                    <span>{t("fox.team.fieldInstructions")}</span>
                    <textarea
                      className="fox-team-textarea ui-focus-ring"
                      data-testid={`fox-emp-edit-instructions-${emp.id}`}
                      value={editInstructions}
                      onChange={(e) => setEditInstructions(e.target.value)}
                    />
                  </label>
                  <label className="fox-team-check-row">
                    <input
                      type="checkbox"
                      checked={editReadOnly}
                      onChange={(e) => setEditReadOnly(e.target.checked)}
                    />
                    <span>{t("fox.team.fieldReadOnly")}</span>
                  </label>
                  {availableProjects.length > 0 && (
                    <div className="fox-team-field">
                      <span>{t("fox.team.fieldAllowedProjects")}</span>
                      <div className="fox-team-project-pills">
                        {availableProjects.map((proj) => {
                          const selected = editProjects.includes(proj.path);
                          return (
                            <button
                              key={proj.path}
                              type="button"
                              className={`fox-team-project-pill ui-focus-ring${selected ? " selected" : ""}`}
                              onClick={() => setEditProjects((prev) => toggleListValue(prev, proj.path))}
                            >
                              {proj.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <label className="fox-team-field">
                    <span>{t("fox.team.fieldMemory")}</span>
                    <textarea
                      className="fox-team-textarea fox-team-textarea-mono ui-focus-ring"
                      data-testid={`fox-emp-edit-memory-${emp.id}`}
                      disabled={editLoading}
                      value={editMemory}
                      onChange={(e) => setEditMemory(e.target.value)}
                    />
                  </label>
                  <div className="fox-emp-actions">
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
                      data-testid={`fox-emp-save-${emp.id}`}
                      disabled={busyKey !== null}
                      onClick={() => { void handleSaveEditor(emp); }}
                    >
                      {busyKey === `save:${emp.id}` ? t("fox.team.saving") : t("fox.team.save")}
                    </button>
                    <button
                      type="button"
                      className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
                      onClick={() => setEditingId(null)}
                    >
                      {t("fox.team.cancel")}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
