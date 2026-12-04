"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useI18n } from "@/lib/i18n";
import { formatApiError } from "@/lib/i18n/api-error";
import { Dialog, DialogContent } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { toast } from "@/components/ui/toast";
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  FileCode2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { SettingsSegmented, SettingsStatusStrip } from "./settings/SettingsPrimitives";
import { SettingsTabs, type SettingsTab } from "./SettingsTabs";
import type {
  CuratedSkillPreset,
  ExternalSkillCandidate,
  SkillActivationMode,
  SkillInfo as Skill,
  SkillInstallScope,
  SkillSearchResult,
  SkillSimulateResult,
  SkillTriggerConfig,
  SkillUpdateResult,
} from "@/lib/api-types";

type SkillFilterTab = "all" | "project" | "global" | "conditional" | "manual";
type AddSubTab = "curated" | "import" | "registry";

function SkillsConfigSurface({
  embedded,
  isMobile,
  onClose,
  children,
}: {
  embedded: boolean;
  isMobile: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  if (embedded) return <>{children}</>;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        ariaLabel={t("skillsConfig.title")}
        style={{
          width: isMobile ? "calc(100vw - 16px)" : 920,
          maxWidth: "calc(100vw - 16px)",
          height: isMobile ? "calc((100dvh / var(--ui-scale)) - 16px)" : "calc(82vh / var(--ui-scale))",
          maxHeight: "calc((100dvh / var(--ui-scale)) - 16px)",
          padding: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

function shortenPath(p: string): string {
  return p.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

function sourceLabel(skill: Skill): "global" | "project" | "path" {
  const src = skill.sourceInfo?.source;
  const scope = skill.sourceInfo?.scope;
  if (scope === "project" || src === "project") return "project";
  if (scope === "user" || src === "user") return "global";
  return "path";
}

function hasAnyTriggerClient(trigger?: SkillTriggerConfig): boolean {
  if (!trigger) return false;
  return Boolean(
    trigger.keywords?.length ||
      trigger.promptPatterns?.length ||
      trigger.globs?.length ||
      trigger.projectFiles?.length ||
      trigger.projectDeps?.length ||
      trigger.codePatterns?.length ||
      trigger.astPatterns?.length,
  );
}

function effectiveActivationMode(skill: Skill): SkillActivationMode {
  if (skill.activationMode) return skill.activationMode;
  if (!skill.disableModelInvocation) return "always";
  if (skill.triggerEnabled !== false && hasAnyTriggerClient(skill.trigger)) {
    return "conditional";
  }
  return "manual";
}

function parseListInput(raw: string): string[] | undefined {
  const items = raw
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function formatListInput(items?: string[]): string {
  return (items ?? []).join(", ");
}

function deriveDefaultKeywords(skillName: string): string[] {
  const parts = skillName
    .toLowerCase()
    .split(/[-_]+/)
    .filter((token) => token.length >= 2);
  return parts.length > 0 ? [...new Set(parts.slice(0, 4))] : [skillName];
}

const SOURCE_LABEL_KEYS: Record<"global" | "project" | "path", string> = {
  global: "skillsConfig.scopeGlobal",
  project: "skillsConfig.scopeProject",
  path: "skillsConfig.scopePath",
};

function updateKey(skill: Skill): string | null {
  return skill.install
    ? `${skill.install.scope}\0${skill.install.package}`
    : null;
}

function shortVersion(version: string | undefined, t: (key: string) => string): string {
  return version ? version.slice(0, 8) : t("skillsConfig.unknownVersion");
}

interface SkillAuditIssueView {
  code: string;
  severity: "error" | "warning";
  detail?: string;
}

interface SkillAuditEntryView {
  slug: string;
  name: string;
  filePath: string;
  editable: boolean;
  readOnlyReason?: "lockfile" | "symlink";
  score: number;
  health: "healthy" | "needs_polish" | "fragmented_or_memory";
  issues: SkillAuditIssueView[];
  overlapPeers?: string[];
}

interface SkillAuditReportView {
  totalSkills: number;
  editableCount: number;
  healthyCount: number;
  needsPolishCount: number;
  fragmentedOrMemoryCount: number;
  overlapClusterCount: number;
  entries: SkillAuditEntryView[];
}

const SKILL_ISSUE_LABEL_KEYS: Record<string, string> = {
  invalid_frontmatter: "skillsConfig.auditIssueInvalidFrontmatter",
  name_slug_mismatch: "skillsConfig.auditIssueNameSlugMismatch",
  missing_description: "skillsConfig.auditIssueMissingDescription",
  description_too_long: "skillsConfig.auditIssueDescriptionTooLong",
  description_missing_trigger: "skillsConfig.auditIssueDescriptionMissingTrigger",
  description_unsafe_chars: "skillsConfig.auditIssueDescriptionUnsafeChars",
  too_short_like_memory: "skillsConfig.auditIssueTooShortLikeMemory",
  missing_workflow_structure: "skillsConfig.auditIssueMissingWorkflowStructure",
  too_large: "skillsConfig.auditIssueTooLarge",
  overlaps_existing_skill: "skillsConfig.auditIssueOverlapsExisting",
  duplicate_across_roots: "skillsConfig.auditIssueDuplicateAcrossRoots",
};

function modeLabelKey(mode: SkillActivationMode): string {
  if (mode === "conditional") return "skillsConfig.modeConditional";
  if (mode === "manual") return "skillsConfig.modeManual";
  return "skillsConfig.modeAlways";
}

function SkillDetail({
  skill,
  cwd,
  auditEntry,
  onToggle,
  onSaveModeAndTrigger,
  onMoveScope,
  onSavedContent,
  toggling,
  moving,
  saveError,
  updateStatus,
  checkingUpdate,
  updating,
  updateError,
  onCheckUpdate,
  onUpdate,
}: {
  skill: Skill;
  cwd: string | null;
  auditEntry?: SkillAuditEntryView;
  onToggle: (skill: Skill) => void;
  onSaveModeAndTrigger: (
    skill: Skill,
    activationMode: SkillActivationMode,
    trigger?: SkillTriggerConfig | null,
  ) => Promise<boolean>;
  onMoveScope: (skill: Skill, targetScope: "project" | "global") => Promise<void>;
  onSavedContent: () => Promise<unknown>;
  toggling: boolean;
  moving: boolean;
  saveError: string | null;
  updateStatus?: SkillUpdateResult;
  checkingUpdate: boolean;
  updating: boolean;
  updateError: string | null;
  onCheckUpdate: () => void;
  onUpdate: () => void;
}) {
  const { t } = useI18n();
  const label = sourceLabel(skill);
  const enabled = !skill.disableModelInvocation;
  const mode = effectiveActivationMode(skill);
  const readOnly = skill.togglable === false;
  const toggleTitle = readOnly
    ? t("skillsConfig.toggleReadOnly")
    : enabled
      ? t("skillsConfig.visibleInPrompt")
      : t("skillsConfig.hiddenFromPrompt");

  const [showTriggerEditor, setShowTriggerEditor] = useState(
    mode === "conditional" || hasAnyTriggerClient(skill.trigger),
  );
  const [showAdvanced, setShowAdvanced] = useState(
    Boolean(
      skill.trigger?.promptPatterns?.length ||
        skill.trigger?.codePatterns?.length ||
        skill.trigger?.astPatterns?.length ||
        skill.trigger?.agents?.length,
    ),
  );
  const [keywordsText, setKeywordsText] = useState(formatListInput(skill.trigger?.keywords));
  const [globsText, setGlobsText] = useState(formatListInput(skill.trigger?.globs));
  const [projectFilesText, setProjectFilesText] = useState(formatListInput(skill.trigger?.projectFiles));
  const [projectDepsText, setProjectDepsText] = useState(formatListInput(skill.trigger?.projectDeps));
  const [promptPatternsText, setPromptPatternsText] = useState(
    formatListInput(skill.trigger?.promptPatterns),
  );
  const [codePatternsText, setCodePatternsText] = useState(
    formatListInput(skill.trigger?.codePatterns),
  );
  const [astPatternsText, setAstPatternsText] = useState(formatListInput(skill.trigger?.astPatterns));
  const [agentsText, setAgentsText] = useState(formatListInput(skill.trigger?.agents));
  const [repeatMode, setRepeatMode] = useState<"once" | "after-gap" | "always">(
    skill.trigger?.repeatMode ?? "once",
  );
  const [savingTriggers, setSavingTriggers] = useState(false);

  const [showMarkdown, setShowMarkdown] = useState(false);
  const [mdLoading, setMdLoading] = useState(false);
  const [mdSaving, setMdSaving] = useState(false);
  const [mdContent, setMdContent] = useState<string | null>(null);
  const [mdError, setMdError] = useState<string | null>(null);

  useEffect(() => {
    setKeywordsText(formatListInput(skill.trigger?.keywords));
    setGlobsText(formatListInput(skill.trigger?.globs));
    setProjectFilesText(formatListInput(skill.trigger?.projectFiles));
    setProjectDepsText(formatListInput(skill.trigger?.projectDeps));
    setPromptPatternsText(formatListInput(skill.trigger?.promptPatterns));
    setCodePatternsText(formatListInput(skill.trigger?.codePatterns));
    setAstPatternsText(formatListInput(skill.trigger?.astPatterns));
    setAgentsText(formatListInput(skill.trigger?.agents));
    setRepeatMode(skill.trigger?.repeatMode ?? "once");
  }, [skill.trigger]);

  function buildDraftTrigger(fallbackKeywords = false): SkillTriggerConfig {
    const keywords =
      parseListInput(keywordsText) ?? (fallbackKeywords ? deriveDefaultKeywords(skill.name) : undefined);
    const globs = parseListInput(globsText);
    const projectFiles = parseListInput(projectFilesText);
    const projectDeps = parseListInput(projectDepsText);
    const promptPatterns = parseListInput(promptPatternsText);
    const codePatterns = parseListInput(codePatternsText);
    const astPatterns = parseListInput(astPatternsText);
    const agents = parseListInput(agentsText);
    return {
      ...(keywords ? { keywords } : {}),
      ...(globs ? { globs } : {}),
      ...(projectFiles ? { projectFiles } : {}),
      ...(projectDeps ? { projectDeps } : {}),
      ...(promptPatterns ? { promptPatterns } : {}),
      ...(codePatterns ? { codePatterns } : {}),
      ...(astPatterns ? { astPatterns } : {}),
      ...(agents ? { agents } : {}),
      repeatMode,
    };
  }

  async function handleModeChange(nextMode: SkillActivationMode) {
    if (nextMode === mode || readOnly || toggling || savingTriggers) return;
    if (nextMode === "conditional") {
      setShowTriggerEditor(true);
      const draft = buildDraftTrigger(true);
      if (!keywordsText.trim() && draft.keywords?.length) {
        setKeywordsText(draft.keywords.join(", "));
      }
      setSavingTriggers(true);
      try {
        await onSaveModeAndTrigger(skill, "conditional", draft);
      } finally {
        setSavingTriggers(false);
      }
      return;
    }
    setSavingTriggers(true);
    try {
      await onSaveModeAndTrigger(skill, nextMode);
    } finally {
      setSavingTriggers(false);
    }
  }

  async function handleSaveTriggers() {
    if (readOnly || savingTriggers) return;
    setSavingTriggers(true);
    try {
      const draft = buildDraftTrigger(false);
      const ok = await onSaveModeAndTrigger(skill, "conditional", draft);
      if (ok) toast.success(t("skillsConfig.triggersSaved"));
    } finally {
      setSavingTriggers(false);
    }
  }

  async function toggleMarkdownEditor() {
    if (showMarkdown) {
      setShowMarkdown(false);
      return;
    }
    setShowMarkdown(true);
    if (mdContent !== null) return;
    setMdLoading(true);
    setMdError(null);
    try {
      const res = await fetch("/api/skills/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "read_content", filePath: skill.filePath, cwd }),
      });
      const data = (await res.json()) as { content?: string; error?: string };
      if (!res.ok || typeof data.content !== "string") {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setMdContent(data.content);
    } catch (err) {
      setMdError(err instanceof Error ? err.message : String(err));
    } finally {
      setMdLoading(false);
    }
  }

  async function handleSaveMarkdown() {
    if (readOnly || mdContent === null || mdSaving) return;
    setMdSaving(true);
    setMdError(null);
    try {
      const res = await fetch("/api/skills/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_content",
          filePath: skill.filePath,
          content: mdContent,
          cwd,
        }),
      });
      const data = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !data.success) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      toast.success(t("skillsConfig.markdownSaved"));
      await onSavedContent();
    } catch (err) {
      setMdError(err instanceof Error ? err.message : String(err));
    } finally {
      setMdSaving(false);
    }
  }

  function displayPath(p: string): string {
    if (label === "project" && cwd && p.startsWith(cwd)) {
      const rel = p.slice(cwd.length).replace(/^[/\\]/, "");
      return `./${rel}`;
    }
    return shortenPath(p);
  }

  const canMoveToProject = !readOnly && Boolean(cwd) && label === "global";
  const canPromoteToGlobal = !readOnly && label === "project";

  return (
    <div className="ext-detail-stack">
      <div className="ext-detail-head">
        <div className="ext-detail-head-copy">
          <div className="ext-detail-title-row">
            <h3 className="ext-detail-title">{skill.name}</h3>
            <span className={`ext-scope-pill${label === "project" ? " ext-scope-pill--project" : ""}`}>
              {t(SOURCE_LABEL_KEYS[label])}
            </span>
            {skill.sourceInfo?.source && (
              <span className="ext-scope-pill">{skill.sourceInfo.source}</span>
            )}
            <span className={`skill-mode-pill skill-mode-pill--${mode}`}>
              {mode === "conditional" && <Zap size={10} aria-hidden="true" style={{ marginRight: 3 }} />}
              {t(modeLabelKey(mode))}
            </span>
            {skill.overridesGlobal && (
              <span className="ext-status-pill ext-status-pill--warning">
                {t("skillsConfig.overridesGlobalBadge")}
              </span>
            )}
          </div>
          <div className="ext-detail-path-row">
            <span className="ext-detail-path" title={skill.filePath}>
              {displayPath(skill.filePath)}
            </span>
          </div>
        </div>
        <div className="ext-detail-actions">
          {canMoveToProject && (
            <button
              type="button"
              onClick={() => void onMoveScope(skill, "project")}
              disabled={moving}
              className="ext-btn ext-btn--sm ui-focus-ring"
            >
              <ArrowRightLeft size={12} aria-hidden="true" />
              <span>{moving ? t("skillsConfig.movingScope") : t("skillsConfig.moveToProject")}</span>
            </button>
          )}
          {canPromoteToGlobal && (
            <button
              type="button"
              onClick={() => void onMoveScope(skill, "global")}
              disabled={moving}
              className="ext-btn ext-btn--sm ui-focus-ring"
            >
              <ArrowRightLeft size={12} aria-hidden="true" />
              <span>{moving ? t("skillsConfig.movingScope") : t("skillsConfig.promoteToGlobal")}</span>
            </button>
          )}
          <span title={toggleTitle}>
            <ToggleSwitch
              checked={enabled}
              disabled={toggling || readOnly}
              aria-label={skill.name}
              onChange={() => onToggle(skill)}
            />
          </span>
        </div>
      </div>

      {saveError && <SettingsStatusStrip tone="danger">{saveError}</SettingsStatusStrip>}

      {readOnly && (
        <SettingsStatusStrip tone="info">{t("skillsConfig.toggleReadOnly")}</SettingsStatusStrip>
      )}

      {!readOnly && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="ext-meta-key">{t("skillsConfig.modeLabel")}</span>
            <SettingsSegmented<SkillActivationMode>
              size="sm"
              aria-label={t("skillsConfig.modeLabel")}
              value={mode}
              disabled={toggling || savingTriggers}
              onChange={(next) => void handleModeChange(next)}
              options={[
                { value: "always", label: t("skillsConfig.modeAlways") },
                { value: "conditional", label: t("skillsConfig.modeConditional") },
                { value: "manual", label: t("skillsConfig.modeManual") },
              ]}
            />
          </div>
          {!showTriggerEditor && (
            <button
              type="button"
              onClick={() => setShowTriggerEditor(true)}
              className="ext-btn ext-btn--sm ui-focus-ring"
            >
              <Zap size={12} aria-hidden="true" />
              <span>{t("skillsConfig.triggerConfigBtn")}</span>
            </button>
          )}
        </div>
      )}

      <div className="ext-meta-list">
        <div className="ext-meta-row">
          <div className="ext-meta-key">{t("skillsConfig.name")}</div>
          <div className="ext-meta-val ext-meta-val--mono">{skill.name}</div>
        </div>
        <div className="ext-meta-row">
          <div className="ext-meta-key">{t("skillsConfig.description")}</div>
          <div className="ext-meta-val ext-meta-val--muted">{skill.description}</div>
        </div>
        {skill.install?.skillsShUrl && (
          <div className="ext-meta-row">
            <div className="ext-meta-key">{t("skillsConfig.source")}</div>
            <div className="ext-meta-val">
              <a
                href={skill.install.skillsShUrl}
                target="_blank"
                rel="noreferrer"
                title={skill.install.skillsShUrl}
                className="ext-hint-link ext-meta-val--mono"
              >
                {skill.install.skillsShUrl.replace(/^https?:\/\//, "")} ↗
              </a>
            </div>
          </div>
        )}
        {skill.install && (
          <div className="ext-meta-row">
            <div className="ext-meta-key">{t("skillsConfig.version")}</div>
            <div className="ext-meta-val" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span className="ext-meta-val--mono">
                {shortVersion(updateStatus?.currentVersion ?? skill.install.versionHash, t)}
              </span>
              {skill.install.canCheckForUpdates && (
                <button
                  type="button"
                  onClick={onCheckUpdate}
                  disabled={checkingUpdate || updating}
                  className="ext-btn ext-btn--sm ui-focus-ring"
                >
                  {t("skillsConfig.check")}
                </button>
              )}
              {updateStatus?.state === "update-available" && (
                <span className="ext-status-pill ext-status-pill--warning" style={{ fontFamily: "var(--font-mono)" }}>
                  {shortVersion(updateStatus.latestVersion, t)}
                </span>
              )}
              {(checkingUpdate || (updateStatus && updateStatus.state !== "update-available")) && (
                <span
                  className={`ext-status-pill${
                    checkingUpdate
                      ? ""
                      : updateStatus?.state === "up-to-date"
                        ? " ext-status-pill--success"
                        : updateStatus?.state === "error"
                          ? " ext-status-pill--danger"
                          : ""
                  }`}
                >
                  {checkingUpdate
                    ? t("skillsConfig.checking")
                    : updateStatus?.state === "up-to-date"
                      ? t("skillsConfig.upToDate")
                      : updateStatus?.state === "unsupported"
                        ? t("skillsConfig.checksUnavailable")
                        : updateStatus?.message || t("skillsConfig.checkFailed")}
                </span>
              )}
              {updateStatus?.state === "update-available" && (
                <button
                  type="button"
                  onClick={onUpdate}
                  disabled={updating || checkingUpdate}
                  className="ext-btn ext-btn--sm ext-btn--primary ui-focus-ring"
                >
                  {updating ? t("skillsConfig.updating") : t("skillsConfig.update")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {updateError && <SettingsStatusStrip tone="danger">{updateError}</SettingsStatusStrip>}

      {!readOnly && showTriggerEditor && (
        <div className="skill-trigger-card" data-testid="skill-trigger-editor">
          <div className="skill-trigger-head">
            <span className="skill-trigger-title">{t("skillsConfig.triggerEditorTitle")}</span>
            <span className="skill-trigger-meta">
              {skill.syncedRulePath
                ? `${t("skillsConfig.syncedRulePathLabel")}: ${shortenPath(skill.syncedRulePath)}`
                : t("skillsConfig.promptChannelOnly")}
            </span>
          </div>

          <div className="skill-trigger-grid">
            <label className="skill-trigger-field">
              <span className="ext-field-label">{t("skillsConfig.triggerKeywordsLabel")}</span>
              <input
                type="text"
                className="ext-input"
                value={keywordsText}
                onChange={(e) => setKeywordsText(e.target.value)}
                placeholder={t("skillsConfig.triggerKeywordsPlaceholder")}
              />
            </label>
            <label className="skill-trigger-field">
              <span className="ext-field-label">{t("skillsConfig.triggerGlobsLabel")}</span>
              <input
                type="text"
                className="ext-input"
                value={globsText}
                onChange={(e) => setGlobsText(e.target.value)}
                placeholder={t("skillsConfig.triggerGlobsPlaceholder")}
              />
            </label>
            <label className="skill-trigger-field">
              <span className="ext-field-label">{t("skillsConfig.triggerProjectFilesLabel")}</span>
              <input
                type="text"
                className="ext-input"
                value={projectFilesText}
                onChange={(e) => setProjectFilesText(e.target.value)}
                placeholder={t("skillsConfig.triggerProjectFilesPlaceholder")}
              />
            </label>
            <label className="skill-trigger-field">
              <span className="ext-field-label">{t("skillsConfig.triggerProjectDepsLabel")}</span>
              <input
                type="text"
                className="ext-input"
                value={projectDepsText}
                onChange={(e) => setProjectDepsText(e.target.value)}
                placeholder={t("skillsConfig.triggerProjectDepsPlaceholder")}
              />
            </label>
          </div>

          <button
            type="button"
            className="skill-advanced-toggle ui-focus-ring"
            onClick={() => setShowAdvanced((v) => !v)}
          >
            {showAdvanced ? (
              <ChevronUp size={12} aria-hidden="true" style={{ verticalAlign: "-2px", marginRight: 4 }} />
            ) : (
              <ChevronDown size={12} aria-hidden="true" style={{ verticalAlign: "-2px", marginRight: 4 }} />
            )}
            <span>{t("skillsConfig.triggerAdvancedToggle")}</span>
          </button>

          {showAdvanced && (
            <div className="skill-trigger-grid">
              <label className="skill-trigger-field">
                <span className="ext-field-label">{t("skillsConfig.triggerPromptRegexLabel")}</span>
                <input
                  type="text"
                  className="ext-input"
                  value={promptPatternsText}
                  onChange={(e) => setPromptPatternsText(e.target.value)}
                  placeholder="CVE-\d{4}-\d+, GHSA-[a-z0-9-]+"
                />
              </label>
              <label className="skill-trigger-field">
                <span className="ext-field-label">{t("skillsConfig.triggerCodePatternsLabel")}</span>
                <input
                  type="text"
                  className="ext-input"
                  value={codePatternsText}
                  onChange={(e) => setCodePatternsText(e.target.value)}
                  placeholder="<For\s+each="
                />
              </label>
              <label className="skill-trigger-field">
                <span className="ext-field-label">{t("skillsConfig.triggerAstPatternsLabel")}</span>
                <input
                  type="text"
                  className="ext-input"
                  value={astPatternsText}
                  onChange={(e) => setAstPatternsText(e.target.value)}
                  placeholder="Box::leak($X)"
                />
              </label>
              <label className="skill-trigger-field">
                <span className="ext-field-label">{t("skillsConfig.triggerAgentsLabel")}</span>
                <input
                  type="text"
                  className="ext-input"
                  value={agentsText}
                  onChange={(e) => setAgentsText(e.target.value)}
                  placeholder="main, reviewer"
                />
              </label>
              <div className="skill-trigger-field">
                <span className="ext-field-label">{t("skillsConfig.triggerRepeatLabel")}</span>
                <SettingsSegmented<"once" | "after-gap" | "always">
                  size="sm"
                  aria-label={t("skillsConfig.triggerRepeatLabel")}
                  value={repeatMode}
                  onChange={setRepeatMode}
                  options={[
                    { value: "once", label: "once" },
                    { value: "after-gap", label: "after-gap" },
                    { value: "always", label: "always" },
                  ]}
                />
              </div>
            </div>
          )}

          <div className="skill-trigger-actions">
            <span />
            <button
              type="button"
              onClick={() => void handleSaveTriggers()}
              disabled={savingTriggers}
              data-testid="skill-save-triggers-btn"
              className="ext-btn ext-btn--primary ext-btn--sm ui-focus-ring"
            >
              {savingTriggers ? t("skillsConfig.savingTriggers") : t("skillsConfig.saveAndSyncTriggers")}
            </button>
          </div>
        </div>
      )}

      {!readOnly && (
        <div className="skill-md-card">
          <div className="skill-trigger-head">
            <span className="skill-trigger-title">
              <FileCode2 size={13} aria-hidden="true" style={{ verticalAlign: "-2px", marginRight: 6 }} />
              {t("skillsConfig.markdownEditorTitle")}
            </span>
            <button
              type="button"
              onClick={() => void toggleMarkdownEditor()}
              className="ext-btn ext-btn--sm ui-focus-ring"
            >
              {showMarkdown ? t("skillsConfig.markdownHide") : t("skillsConfig.markdownShow")}
            </button>
          </div>
          {showMarkdown && (
            <>
              {mdError && <SettingsStatusStrip tone="danger">{mdError}</SettingsStatusStrip>}
              {mdLoading ? (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{t("skillsConfig.loading")}</div>
              ) : (
                <>
                  <textarea
                    className="ext-textarea skill-md-textarea"
                    value={mdContent ?? ""}
                    onChange={(e) => setMdContent(e.target.value)}
                    aria-label={t("skillsConfig.markdownEditorTitle")}
                  />
                  <div className="skill-trigger-actions">
                    <span />
                    <button
                      type="button"
                      onClick={() => void handleSaveMarkdown()}
                      disabled={mdSaving || mdContent === null}
                      className="ext-btn ext-btn--primary ext-btn--sm ui-focus-ring"
                    >
                      {mdSaving ? t("skillsConfig.savingTriggers") : t("skillsConfig.markdownSave")}
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {auditEntry && (
        <div
          className={`skill-audit-card is-${auditEntry.health}`}
          data-testid="skill-audit-card"
        >
          <div className="skill-audit-head">
            <span className="skill-audit-title">{t("skillsConfig.auditCardTitle")}</span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="skill-audit-score">{auditEntry.score}/100</span>
              <span
                className={`ext-status-pill${
                  auditEntry.health === "healthy"
                    ? " ext-status-pill--success"
                    : auditEntry.health === "needs_polish"
                      ? " ext-status-pill--warning"
                      : " ext-status-pill--danger"
                }`}
              >
                {auditEntry.health === "healthy"
                  ? t("skillsConfig.auditStatusHealthy")
                  : auditEntry.health === "needs_polish"
                    ? t("skillsConfig.auditStatusNeedsPolish")
                    : t("skillsConfig.auditStatusFragmented")}
              </span>
            </div>
          </div>
          {!auditEntry.editable && (
            <div className="skill-audit-readonly">{t("skillsConfig.auditReadOnlyHint")}</div>
          )}
          {auditEntry.issues.length > 0 && (
            <ul className="skill-audit-issues">
              {auditEntry.issues.map((issue, idx) => {
                const labelKey = SKILL_ISSUE_LABEL_KEYS[issue.code];
                const issueLabel = labelKey ? t(labelKey) : issue.code;
                return (
                  <li key={`${issue.code}-${idx}`} className={`skill-audit-issue is-${issue.severity}`}>
                    <span>{issueLabel}</span>
                    {issue.detail && <span className="skill-audit-issue-detail"> ({issue.detail})</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function RecallSimulatorPanel({ cwd }: { cwd: string | null }) {
  const { t } = useI18n();
  const [prompt, setPrompt] = useState("");
  const [pathsRaw, setPathsRaw] = useState("");
  const [running, setRunning] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [result, setResult] = useState<SkillSimulateResult | null>(null);

  const runSimulation = useCallback(async () => {
    setRunning(true);
    setSimError(null);
    try {
      const filePaths = parseListInput(pathsRaw) ?? [];
      const res = await fetch("/api/skills/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, prompt, filePaths }),
      });
      const data = (await res.json()) as SkillSimulateResult & { error?: string };
      if (!res.ok || data.error) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setResult(data);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }, [cwd, prompt, pathsRaw]);

  return (
    <div className="ext-detail-stack" data-testid="skills-recall-simulator">
      <div className="ext-detail-head" style={{ paddingBottom: 12 }}>
        <div className="ext-detail-head-copy">
          <h3 className="ext-detail-title" style={{ fontFamily: "inherit" }}>
            {t("skillsConfig.simTitle")}
          </h3>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {t("skillsConfig.simSubtitle")}
          </div>
        </div>
      </div>

      <div className="skill-sim-card">
        <label className="skill-trigger-field">
          <span className="ext-field-label">{t("skillsConfig.simPromptLabel")}</span>
          <textarea
            className="ext-textarea"
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t("skillsConfig.simPromptPlaceholder")}
          />
        </label>
        <label className="skill-trigger-field">
          <span className="ext-field-label">{t("skillsConfig.simPathsLabel")}</span>
          <input
            type="text"
            className="ext-input"
            value={pathsRaw}
            onChange={(e) => setPathsRaw(e.target.value)}
            placeholder={t("skillsConfig.simPathsPlaceholder")}
          />
        </label>
        <div className="skill-trigger-actions">
          <span />
          <button
            type="button"
            onClick={() => void runSimulation()}
            disabled={running}
            data-testid="skills-simulate-run-btn"
            className="ext-btn ext-btn--primary ui-focus-ring"
          >
            <Play size={12} aria-hidden="true" />
            <span>{running ? t("skillsConfig.simRunning") : t("skillsConfig.simRun")}</span>
          </button>
        </div>
      </div>

      {simError && <SettingsStatusStrip tone="danger">{simError}</SettingsStatusStrip>}

      {result && (
        <div className="ext-detail-stack" style={{ gap: 10 }}>
          <div className="skill-trigger-title">
            {t("skillsConfig.simMatchesTitle", { count: result.recalled.length })}
          </div>
          {result.recalled.length === 0 ? (
            <SettingsStatusStrip tone="info">{t("skillsConfig.simNoMatches")}</SettingsStatusStrip>
          ) : (
            result.recalled.map((match) => (
              <div key={match.filePath} className="skill-sim-result">
                <div className="ext-detail-title-row" style={{ justifyContent: "space-between" }}>
                  <div className="ext-detail-title-row">
                    <span className="ext-detail-title" style={{ fontSize: 13 }}>
                      {match.name}
                    </span>
                    <span
                      className={`ext-scope-pill${match.tier === "project" ? " ext-scope-pill--project" : ""}`}
                    >
                      {match.tier}
                    </span>
                  </div>
                  <span className="ext-status-pill ext-status-pill--success">
                    {t("skillsConfig.simMatchScore", { score: match.score })}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{match.description}</div>
                <div className="skill-sim-reasons">
                  {match.reasons.map((r) => (
                    <span key={r} className="skill-reason-chip">
                      {r}
                    </span>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function AddSkillPanel({
  cwd,
  installedPackages,
  onInstalled,
}: {
  cwd: string | null;
  installedPackages: Record<SkillInstallScope, ReadonlySet<string>>;
  onInstalled: () => void;
}) {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<AddSubTab>("curated");
  const [scope, setScope] = useState<SkillInstallScope>("global");

  // Curated + Local Imports state
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [presets, setPresets] = useState<CuratedSkillPreset[]>([]);
  const [localImports, setLocalImports] = useState<ExternalSkillCandidate[]>([]);
  const [originFilter, setOriginFilter] = useState<string>("all");
  const [importMode, setImportMode] = useState<SkillActivationMode>("conditional");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // skills.sh + Custom Create state
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SkillSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [newlyInstalledPkgs, setNewlyInstalledPkgs] = useState<Set<string>>(new Set());
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newKeywords, setNewKeywords] = useState("");
  const [newGlobs, setNewGlobs] = useState("");
  const [newBody, setNewBody] = useState("## When to Use\n\n## Steps\n1. \n");
  const [newMode, setNewMode] = useState<SkillActivationMode>("conditional");
  const [creating, setCreating] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const url = cwd ? `/api/skills/catalog?cwd=${encodeURIComponent(cwd)}` : "/api/skills/catalog";
      const res = await fetch(url);
      const data = (await res.json()) as {
        presets?: CuratedSkillPreset[];
        localImports?: ExternalSkillCandidate[];
        error?: string;
      };
      if (!res.ok || data.error) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setPresets(data.presets ?? []);
      setLocalImports(data.localImports ?? []);
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : String(err));
    } finally {
      setCatalogLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    if (subTab === "registry") inputRef.current?.focus();
  }, [subTab]);

  const installPreset = useCallback(
    async (preset: CuratedSkillPreset) => {
      setBusyKey(`preset:${preset.id}`);
      setActionError(null);
      try {
        const res = await fetch("/api/skills/catalog", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "install_preset",
            presetId: preset.id,
            scope,
            cwd,
            activationMode: preset.recommendedMode,
          }),
        });
        const data = (await res.json()) as { success?: boolean; error?: string };
        if (!res.ok || data.error || !data.success) {
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }
        onInstalled();
        await loadCatalog();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyKey(null);
      }
    },
    [scope, cwd, onInstalled, loadCatalog],
  );

  const importLocalSkill = useCallback(
    async (candidate: ExternalSkillCandidate) => {
      setBusyKey(`import:${candidate.filePath}`);
      setActionError(null);
      try {
        const res = await fetch("/api/skills/catalog", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "import_local",
            sourcePath: candidate.filePath,
            targetScope: scope,
            cwd,
            activationMode: importMode,
          }),
        });
        const data = (await res.json()) as { success?: boolean; error?: string };
        if (!res.ok || data.error || !data.success) {
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }
        onInstalled();
        await loadCatalog();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyKey(null);
      }
    },
    [scope, cwd, importMode, onInstalled, loadCatalog],
  );

  const search = useCallback(async (q: string) => {
    if (!q.trim()) return;
    setSearching(true);
    setSearchError(null);
    setResults([]);
    try {
      const res = await fetch("/api/skills/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q.trim() }),
      });
      const d = (await res.json()) as {
        results?: SkillSearchResult[];
        error?: string;
        code?: string;
      };
      if (d.error) {
        setSearchError(formatApiError(d));
        return;
      }
      setResults(d.results ?? []);
      if ((d.results ?? []).length === 0) setSearchError(t("skillsConfig.noSkillsFound"));
    } catch (e) {
      setSearchError(String(e));
    } finally {
      setSearching(false);
    }
  }, [t]);

  const install = useCallback(
    async (pkg: string) => {
      setInstalling(pkg);
      setInstallError(null);
      try {
        const res = await fetch("/api/skills/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ package: pkg, scope, cwd }),
        });
        const d = (await res.json()) as { success?: boolean; error?: string; code?: string };
        if (!res.ok || d.error) {
          setInstallError(formatApiError(d.error ? d : `HTTP ${res.status}`));
          return;
        }
        setNewlyInstalledPkgs((prev) => new Set(prev).add(`${scope}:${pkg}`));
        onInstalled();
      } catch (e) {
        setInstallError(String(e));
      } finally {
        setInstalling(null);
      }
    },
    [onInstalled, scope, cwd],
  );

  const handleCreateCustom = useCallback(async () => {
    if (creating) return;
    setCreating(true);
    setActionError(null);
    try {
      const keywords = parseListInput(newKeywords);
      const globs = parseListInput(newGlobs);
      const trigger: SkillTriggerConfig | undefined =
        newMode === "conditional"
          ? {
              keywords: keywords ?? deriveDefaultKeywords(newSlug || "skill"),
              ...(globs ? { globs } : {}),
            }
          : undefined;
      const res = await fetch("/api/skills/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          slug: newSlug,
          description: newDesc,
          body: newBody,
          scope,
          cwd,
          activationMode: newMode,
          trigger,
        }),
      });
      const data = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !data.success) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setNewSlug("");
      setNewDesc("");
      setNewKeywords("");
      setNewGlobs("");
      onInstalled();
      toast.success(t("skillsConfig.toggleSuccessTitle"));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }, [creating, newKeywords, newGlobs, newMode, newSlug, newDesc, newBody, scope, cwd, onInstalled, t]);

  const installPath =
    subTab === "registry"
      ? scope === "project" && cwd
        ? `${shortenPath(cwd)}/.agents/skills/`
        : "~/.agents/skills/"
      : scope === "project" && cwd
        ? `${shortenPath(cwd)}/.omp/skills/`
        : "~/.omp/agent/skills/";

  const scopeOptions = cwd
    ? [
        { value: "global" as const, label: t("skillsConfig.scopeGlobal") },
        { value: "project" as const, label: t("skillsConfig.scopeProject") },
      ]
    : [{ value: "global" as const, label: t("skillsConfig.scopeGlobal") }];

  const filteredImports = useMemo(() => {
    if (originFilter === "all") return localImports;
    if (originFilter === "agy") {
      return localImports.filter((i) => i.origin === "agy-builtin" || i.origin === "agy-plugin");
    }
    if (originFilter === "codex") {
      return localImports.filter((i) => i.origin === "codex" || i.origin === "codex-system");
    }
    return localImports.filter((i) => i.origin === originFilter);
  }, [localImports, originFilter]);

  return (
    <div className="ext-detail-stack">
      <div className="ext-detail-head" style={{ paddingBottom: 12 }}>
        <div className="ext-detail-head-copy">
          <h3 className="ext-detail-title" style={{ fontFamily: "inherit" }}>
            {t("skillsConfig.addSkillTitle")}
          </h3>
        </div>
        <SettingsSegmented<AddSubTab>
          size="sm"
          aria-label={t("skillsConfig.addSkillTitle")}
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: "curated", label: t("skillsConfig.addTabCurated") },
            { value: "import", label: t("skillsConfig.addTabImport") },
            { value: "registry", label: t("skillsConfig.addTabRegistry") },
          ]}
        />
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <SettingsSegmented<SkillInstallScope>
          size="sm"
          aria-label={t("skillsConfig.title")}
          value={scope}
          onChange={setScope}
          options={scopeOptions}
        />
        <span className="ext-detail-path">→ {installPath}</span>
      </div>

      {actionError && <SettingsStatusStrip tone="danger">{actionError}</SettingsStatusStrip>}
      {catalogError && subTab !== "registry" && (
        <SettingsStatusStrip tone="danger">{catalogError}</SettingsStatusStrip>
      )}

      {subTab === "curated" && (
        <div className="ext-detail-stack" style={{ gap: 10 }} data-testid="skills-curated-list">
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {t("skillsConfig.curatedSubtitle")}
          </div>
          {catalogLoading ? (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{t("skillsConfig.loading")}</div>
          ) : (
            <div className="skill-preset-list">
              {presets.map((preset) => {
                const already = preset.installedScopes.includes(scope);
                const isBusy = busyKey === `preset:${preset.id}`;
                return (
                  <div key={preset.id} className="skill-preset-card">
                    <div className="skill-preset-head">
                      <div className="skill-preset-meta">
                        <span className="ext-detail-title" style={{ fontSize: 13 }}>
                          {preset.name}
                        </span>
                        <span className="ext-scope-pill">{preset.ecosystem}</span>
                        <span className={`skill-mode-pill skill-mode-pill--${preset.recommendedMode}`}>
                          {t(modeLabelKey(preset.recommendedMode))}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={already || isBusy || busyKey !== null}
                        onClick={() => void installPreset(preset)}
                        className={`ext-btn ext-btn--sm ui-focus-ring${already ? " ext-status-pill--success" : " ext-btn--primary"}`}
                      >
                        {already
                          ? t("skillsConfig.installed")
                          : isBusy
                            ? t("skillsConfig.installing")
                            : t("skillsConfig.install")}
                      </button>
                    </div>
                    <div className="skill-preset-summary">{preset.summary}</div>
                    {preset.defaultTrigger?.keywords?.length && (
                      <div className="skill-sim-reasons">
                        {preset.defaultTrigger.keywords.slice(0, 5).map((kw) => (
                          <span key={kw} className="skill-reason-chip">
                            {kw}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === "import" && (
        <div className="ext-detail-stack" style={{ gap: 10 }} data-testid="skills-local-import">
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {t("skillsConfig.importSubtitle")}
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <SettingsSegmented<string>
              size="sm"
              aria-label="Source filter"
              value={originFilter}
              onChange={setOriginFilter}
              options={[
                { value: "all", label: t("skillsConfig.filterAll") },
                { value: "agy", label: "AGY" },
                { value: "claude", label: "Claude" },
                { value: "codex", label: "Codex" },
                { value: "grok", label: "Grok" },
                { value: "agents", label: ".agents" },
              ]}
            />
            <SettingsSegmented<SkillActivationMode>
              size="sm"
              aria-label={t("skillsConfig.modeLabel")}
              value={importMode}
              onChange={setImportMode}
              options={[
                { value: "conditional", label: t("skillsConfig.modeConditional") },
                { value: "always", label: t("skillsConfig.modeAlways") },
                { value: "manual", label: t("skillsConfig.modeManual") },
              ]}
            />
          </div>
          {catalogLoading ? (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{t("skillsConfig.loading")}</div>
          ) : filteredImports.length === 0 ? (
            <SettingsStatusStrip tone="info">{t("skillsConfig.importEmpty")}</SettingsStatusStrip>
          ) : (
            <div className="skill-preset-list">
              {filteredImports.map((cand) => {
                const already = scope === "project" ? cand.alreadyInProject : cand.alreadyInGlobal;
                const isBusy = busyKey === `import:${cand.filePath}`;
                return (
                  <div key={cand.filePath} className="skill-preset-card">
                    <div className="skill-preset-head">
                      <div className="skill-preset-meta">
                        <span className="ext-detail-title" style={{ fontSize: 13 }}>
                          {cand.name}
                        </span>
                        <span className="ext-scope-pill">
                          {cand.origin}
                          {cand.originDetail ? `/${cand.originDetail}` : ""}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={already || isBusy || busyKey !== null}
                        onClick={() => void importLocalSkill(cand)}
                        className={`ext-btn ext-btn--sm ui-focus-ring${already ? " ext-status-pill--success" : ""}`}
                      >
                        {already
                          ? t("skillsConfig.importedInScope", { scope: t(scope === "project" ? "skillsConfig.scopeProject" : "skillsConfig.scopeGlobal") })
                          : isBusy
                            ? t("skillsConfig.importing")
                            : t("skillsConfig.importAction")}
                      </button>
                    </div>
                    {cand.description && <div className="skill-preset-summary">{cand.description}</div>}
                    <div className="ext-detail-path" title={cand.filePath}>
                      {shortenPath(cand.filePath)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === "registry" && (
        <div className="ext-detail-stack" style={{ gap: 12 }}>
          <div className="ext-search-row">
            <input
              aria-label={t("skillsConfig.searchSkills") || "Search skills"}
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void search(query);
              }}
              placeholder={t("skillsConfig.searchPlaceholder")}
              className="ext-input"
              style={{ fontFamily: "inherit" }}
            />
            <button
              type="button"
              onClick={() => void search(query)}
              disabled={searching || !query.trim()}
              className="ext-btn ext-btn--primary ui-focus-ring"
            >
              {searching ? t("skillsConfig.searching") : t("skillsConfig.search")}
            </button>
          </div>

          {searchError && <SettingsStatusStrip tone="danger">{searchError}</SettingsStatusStrip>}
          {installError && <SettingsStatusStrip tone="danger">{installError}</SettingsStatusStrip>}

          {results.length > 0 ? (
            <div className="ext-search-results">
              {results.map((r) => {
                const isInstalled =
                  installedPackages[scope].has(r.package) ||
                  newlyInstalledPkgs.has(`${scope}:${r.package}`);
                const isInstalling = installing === r.package;
                const atIdx = r.package.indexOf("@");
                const repopart = atIdx > -1 ? r.package.slice(0, atIdx) : r.package;
                const skillpart = atIdx > -1 ? r.package.slice(atIdx + 1) : null;
                return (
                  <div key={r.package} className="ext-search-result-row">
                    <div className="ext-search-result-main">
                      <div className="ext-search-result-title">{skillpart ?? repopart}</div>
                      <div className="ext-search-result-meta">
                        <span className="ext-meta-val--mono">{repopart}</span>
                        <span>{r.installs}</span>
                        {r.url && (
                          <a href={r.url} target="_blank" rel="noreferrer" className="ext-hint-link">
                            skills.sh ↗
                          </a>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => !isInstalled && !isInstalling && void install(r.package)}
                      disabled={isInstalled || isInstalling || installing !== null}
                      className={`ext-btn ext-btn--sm ui-focus-ring${isInstalled ? " ext-status-pill--success" : ""}`}
                    >
                      {isInstalled
                        ? t("skillsConfig.installed")
                        : isInstalling
                          ? t("skillsConfig.installing")
                          : t("skillsConfig.install")}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            !searchError &&
            !searching && (
              <div style={{ fontSize: 13, color: "var(--text-dim)", lineHeight: 1.7 }}>
                {(() => {
                  const [before, after] = t("skillsConfig.searchHint").split("{site}");
                  return (
                    <>
                      {before}
                      <a href="https://skills.sh" target="_blank" rel="noreferrer" className="ext-hint-link">
                        skills.sh
                      </a>
                      {after}
                    </>
                  );
                })()}
              </div>
            )
          )}

          <div className="skill-trigger-card">
            <div className="skill-trigger-head">
              <span className="skill-trigger-title">{t("skillsConfig.createTitle")}</span>
              <button
                type="button"
                onClick={() => setShowCreateForm((v) => !v)}
                className="ext-btn ext-btn--sm ui-focus-ring"
              >
                {showCreateForm ? t("skillsConfig.markdownHide") : t("skillsConfig.createTitle")}
              </button>
            </div>
            {showCreateForm && (
              <div className="ext-detail-stack" style={{ gap: 10 }}>
                <div className="skill-trigger-grid">
                  <label className="skill-trigger-field">
                    <span className="ext-field-label">{t("skillsConfig.createSlugLabel")}</span>
                    <input
                      type="text"
                      className="ext-input"
                      value={newSlug}
                      onChange={(e) => setNewSlug(e.target.value)}
                      placeholder="my-workflow-skill"
                    />
                  </label>
                  <div className="skill-trigger-field">
                    <span className="ext-field-label">{t("skillsConfig.modeLabel")}</span>
                    <SettingsSegmented<SkillActivationMode>
                      size="sm"
                      aria-label={t("skillsConfig.modeLabel")}
                      value={newMode}
                      onChange={setNewMode}
                      options={[
                        { value: "conditional", label: t("skillsConfig.modeConditional") },
                        { value: "always", label: t("skillsConfig.modeAlways") },
                        { value: "manual", label: t("skillsConfig.modeManual") },
                      ]}
                    />
                  </div>
                </div>
                <label className="skill-trigger-field">
                  <span className="ext-field-label">{t("skillsConfig.createDescLabel")}</span>
                  <input
                    type="text"
                    className="ext-input"
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                    placeholder="Use when..."
                  />
                </label>
                {newMode === "conditional" && (
                  <div className="skill-trigger-grid">
                    <label className="skill-trigger-field">
                      <span className="ext-field-label">{t("skillsConfig.triggerKeywordsLabel")}</span>
                      <input
                        type="text"
                        className="ext-input"
                        value={newKeywords}
                        onChange={(e) => setNewKeywords(e.target.value)}
                        placeholder={t("skillsConfig.triggerKeywordsPlaceholder")}
                      />
                    </label>
                    <label className="skill-trigger-field">
                      <span className="ext-field-label">{t("skillsConfig.triggerGlobsLabel")}</span>
                      <input
                        type="text"
                        className="ext-input"
                        value={newGlobs}
                        onChange={(e) => setNewGlobs(e.target.value)}
                        placeholder={t("skillsConfig.triggerGlobsPlaceholder")}
                      />
                    </label>
                  </div>
                )}
                <label className="skill-trigger-field">
                  <span className="ext-field-label">{t("skillsConfig.createBodyLabel")}</span>
                  <textarea
                    className="ext-textarea"
                    rows={5}
                    value={newBody}
                    onChange={(e) => setNewBody(e.target.value)}
                  />
                </label>
                <div className="skill-trigger-actions">
                  <span />
                  <button
                    type="button"
                    disabled={creating || !newSlug.trim() || !newDesc.trim()}
                    onClick={() => void handleCreateCustom()}
                    className="ext-btn ext-btn--primary ext-btn--sm ui-focus-ring"
                  >
                    {creating ? t("skillsConfig.creatingSkill") : t("skillsConfig.createSubmit")}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function SkillsConfig({
  cwd,
  onClose,
  onSelectTab,
  embedded = false,
}: {
  cwd: string | null;
  onClose: () => void;
  onSelectTab?: (tab: SettingsTab) => void;
  embedded?: boolean;
}) {
  const isMobile = useIsMobile();
  const { t, tn } = useI18n();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [tierFilter, setTierFilter] = useState<SkillFilterTab>("all");
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState<Set<string>>(new Set());
  const [syncingAll, setSyncingAll] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [addMode, setAddMode] = useState(false);
  const [simulateMode, setSimulateMode] = useState(false);
  const [updateStatuses, setUpdateStatuses] = useState<Record<string, SkillUpdateResult>>({});
  const [checkingUpdates, setCheckingUpdates] = useState<Set<string>>(new Set());
  const [checkingAll, setCheckingAll] = useState(false);
  const [updatingSkill, setUpdatingSkill] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [auditReport, setAuditReport] = useState<SkillAuditReportView | null>(null);
  const [organizingSkills, setOrganizingSkills] = useState(false);

  const loadAudit = useCallback(async () => {
    try {
      const res = await fetch(cwd ? `/api/skills/audit?cwd=${encodeURIComponent(cwd)}` : "/api/skills/audit");
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as SkillAuditReportView | null;
      if (data && Array.isArray(data.entries)) {
        setAuditReport(data);
      }
    } catch {
      // Optional audit metadata; keep silent if unmocked/offline.
    }
  }, [cwd]);

  const loadSkills = useCallback(async (preferredSelected?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(cwd ? `/api/skills?cwd=${encodeURIComponent(cwd)}` : "/api/skills");
      const d = (await res.json()) as { skills?: Skill[]; error?: string; code?: string };
      if (!res.ok || d.error) throw new Error(formatApiError(d.error ? d : `HTTP ${res.status}`));
      const list = d.skills ?? [];
      setSkills(list);
      if (preferredSelected) {
        setSelected(preferredSelected);
      } else if (list.length > 0 && !selected) {
        setSelected(list[0].filePath);
      }
      return list;
    } catch (e) {
      setError(String(e));
      return [];
    } finally {
      setLoading(false);
    }
  }, [cwd, selected]);

  useEffect(() => {
    setUpdateStatuses({});
    setUpdateError(null);
    setAuditReport(null);
    void loadSkills();
    void loadAudit();
  }, [cwd]); // eslint-disable-line react-hooks/exhaustive-deps

  const checkForUpdates = useCallback(async (skill?: Skill) => {
    const targets = skill
      ? [skill]
      : skills.filter((item) => Boolean(item.install));
    const keys = targets
      .map(updateKey)
      .filter((key): key is string => Boolean(key));
    if (keys.length === 0) return;

    setUpdateError(null);
    setCheckingUpdates((current) => new Set([...current, ...keys]));
    if (!skill) setCheckingAll(true);
    try {
      const res = await fetch("/api/skills/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          package: skill?.install?.package,
          scope: skill?.install?.scope,
        }),
      });
      const data = (await res.json()) as {
        updates?: SkillUpdateResult[];
        error?: string;
      };
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
      setUpdateStatuses((current) => {
        const next = { ...current };
        for (const update of data.updates ?? []) {
          next[`${update.scope}\0${update.package}`] = update;
        }
        return next;
      });
    } catch (e) {
      setUpdateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckingUpdates((current) => {
        const next = new Set(current);
        for (const key of keys) next.delete(key);
        return next;
      });
      if (!skill) setCheckingAll(false);
    }
  }, [cwd, skills]);

  const updateInstalledSkill = useCallback(async (skill: Skill) => {
    if (!skill.install) return;
    const key = updateKey(skill)!;
    setUpdatingSkill(key);
    setUpdateError(null);
    try {
      const res = await fetch("/api/skills/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          package: skill.install.package,
          scope: skill.install.scope,
        }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        skill?: Skill;
        error?: string;
      };
      if (!res.ok || data.error || !data.success) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      await loadSkills();
      const versionHash = data.skill?.install?.versionHash;
      setUpdateStatuses((current) => ({
        ...current,
        [key]: {
          package: skill.install!.package,
          scope: skill.install!.scope,
          state: "up-to-date",
          currentVersion: versionHash,
          latestVersion: versionHash,
        },
      }));
    } catch (e) {
      setUpdateError(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdatingSkill(null);
    }
  }, [cwd, loadSkills]);

  const toggle = useCallback(async (skill: Skill) => {
    const next = !skill.disableModelInvocation;
    setToggling((s) => new Set(s).add(skill.filePath));
    setSaveError(null);
    try {
      const res = await fetch("/api/skills", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filePath: skill.filePath,
          disableModelInvocation: next,
          cwd,
        }),
      });
      const d = (await res.json()) as {
        success?: boolean;
        error?: string;
        activationMode?: SkillActivationMode;
        trigger?: SkillTriggerConfig;
        triggerEnabled?: boolean;
        syncedRulePath?: string;
      };
      if (!res.ok || d.error) {
        const msg = d.error ?? `HTTP ${res.status}`;
        setSaveError(msg);
        toast.error(t("skillsConfig.toggleErrorTitle"), msg);
        return;
      }
      setSkills((prev) =>
        prev.map((s) =>
          s.filePath === skill.filePath
            ? {
                ...s,
                disableModelInvocation: next,
                activationMode:
                  d.activationMode ??
                  (!next
                    ? "always"
                    : s.triggerEnabled && hasAnyTriggerClient(s.trigger)
                      ? "conditional"
                      : "manual"),
                ...(d.trigger ? { trigger: d.trigger } : {}),
                ...(d.triggerEnabled !== undefined ? { triggerEnabled: d.triggerEnabled } : {}),
                syncedRulePath: d.syncedRulePath,
              }
            : s,
        ),
      );
      toast.success(t("skillsConfig.toggleSuccessTitle"));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSaveError(msg);
      toast.error(t("skillsConfig.toggleErrorTitle"), msg);
    } finally {
      setToggling((s) => {
        const n = new Set(s);
        n.delete(skill.filePath);
        return n;
      });
    }
  }, [cwd, t]);

  const saveModeAndTrigger = useCallback(
    async (
      skill: Skill,
      activationMode: SkillActivationMode,
      trigger?: SkillTriggerConfig | null,
    ): Promise<boolean> => {
      setToggling((s) => new Set(s).add(skill.filePath));
      setSaveError(null);
      try {
        const res = await fetch("/api/skills", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filePath: skill.filePath,
            activationMode,
            ...(trigger !== undefined ? { trigger } : {}),
            cwd,
          }),
        });
        const d = (await res.json()) as {
          success?: boolean;
          error?: string;
          disableModelInvocation?: boolean;
          activationMode?: SkillActivationMode;
          trigger?: SkillTriggerConfig;
          triggerEnabled?: boolean;
          syncedRulePath?: string;
        };
        if (!res.ok || d.error) {
          const msg = d.error ?? `HTTP ${res.status}`;
          setSaveError(msg);
          toast.error(t("skillsConfig.toggleErrorTitle"), msg);
          return false;
        }
        setSkills((prev) =>
          prev.map((s) =>
            s.filePath === skill.filePath
              ? {
                  ...s,
                  disableModelInvocation: d.disableModelInvocation ?? activationMode !== "always",
                  activationMode: d.activationMode ?? activationMode,
                  ...(d.trigger !== undefined ? { trigger: d.trigger } : {}),
                  ...(d.triggerEnabled !== undefined ? { triggerEnabled: d.triggerEnabled } : {}),
                  syncedRulePath: d.syncedRulePath,
                }
              : s,
          ),
        );
        return true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setSaveError(msg);
        toast.error(t("skillsConfig.toggleErrorTitle"), msg);
        return false;
      } finally {
        setToggling((s) => {
          const n = new Set(s);
          n.delete(skill.filePath);
          return n;
        });
      }
    },
    [cwd, t],
  );

  const moveScope = useCallback(
    async (skill: Skill, targetScope: "project" | "global") => {
      setMoving((s) => new Set(s).add(skill.filePath));
      setSaveError(null);
      try {
        const res = await fetch("/api/skills/manage", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "move",
            filePath: skill.filePath,
            targetScope,
            cwd,
          }),
        });
        const d = (await res.json()) as {
          success?: boolean;
          newFilePath?: string;
          error?: string;
        };
        if (!res.ok || d.error || !d.success) {
          const msg = d.error ?? `HTTP ${res.status}`;
          setSaveError(msg);
          toast.error(t("skillsConfig.toggleErrorTitle"), msg);
          return;
        }
        toast.success(t("skillsConfig.moveSuccess"));
        await loadSkills(d.newFilePath);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setSaveError(msg);
        toast.error(t("skillsConfig.toggleErrorTitle"), msg);
      } finally {
        setMoving((s) => {
          const n = new Set(s);
          n.delete(skill.filePath);
          return n;
        });
      }
    },
    [cwd, loadSkills, t],
  );

  const syncAllTriggers = useCallback(async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    try {
      const res = await fetch("/api/skills/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", cwd }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        syncedRules?: string[];
        error?: string;
      };
      if (!res.ok || !data.success) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      toast.success(t("skillsConfig.syncAllSuccess", { count: data.syncedRules?.length ?? 0 }));
      await loadSkills();
    } catch (err) {
      toast.error(t("skillsConfig.toggleErrorTitle"), err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingAll(false);
    }
  }, [cwd, loadSkills, syncingAll, t]);

  const filteredSkills = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return skills.filter((skill) => {
      if (tierFilter === "project" && sourceLabel(skill) !== "project") return false;
      if (tierFilter === "global" && sourceLabel(skill) !== "global") return false;
      if (tierFilter === "conditional" && effectiveActivationMode(skill) !== "conditional") return false;
      if (tierFilter === "manual" && effectiveActivationMode(skill) !== "manual") return false;
      if (!q) return true;
      return (
        skill.name.toLowerCase().includes(q) ||
        (skill.description ?? "").toLowerCase().includes(q)
      );
    });
  }, [skills, filter, tierFilter]);

  const activeCount = useMemo(
    () => skills.filter((skill) => !skill.disableModelInvocation).length,
    [skills],
  );

  const budgetCounts = useMemo(() => {
    let always = 0;
    let conditional = 0;
    let manual = 0;
    for (const s of skills) {
      const m = effectiveActivationMode(s);
      if (m === "always") always += 1;
      else if (m === "conditional") conditional += 1;
      else manual += 1;
    }
    return { always, conditional, manual };
  }, [skills]);

  const availableCount = useMemo(
    () =>
      Object.values(updateStatuses).filter(
        (status) => status.state === "update-available",
      ).length,
    [updateStatuses],
  );

  const hasInstallableSkills = useMemo(
    () => skills.some((skill) => Boolean(skill.install)),
    [skills],
  );

  const auditLookup = useMemo(() => {
    const byPath = new Map<string, SkillAuditEntryView>();
    const bySlug = new Map<string, SkillAuditEntryView>();
    for (const entry of auditReport?.entries ?? []) {
      byPath.set(entry.filePath, entry);
      if (!bySlug.has(entry.slug)) bySlug.set(entry.slug, entry);
    }
    return { byPath, bySlug };
  }, [auditReport]);

  const editableIssueCount = useMemo(
    () => (auditReport ? auditReport.entries.filter((e) => e.editable && e.health !== "healthy").length : 0),
    [auditReport],
  );

  const handleOrganizeSkills = useCallback(async () => {
    if (organizingSkills) return;
    setOrganizingSkills(true);
    try {
      const res = await fetch("/api/omp-memory/distill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", focus: "skill_audit", since: "incremental" }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || data.error) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      if (onSelectTab) {
        onSelectTab("fox");
      } else {
        toast.success(t("skillsConfig.auditStartedToast"));
      }
    } catch (err) {
      toast.error(t("skillsConfig.auditOrganizeBtn"), err instanceof Error ? err.message : String(err));
    } finally {
      setOrganizingSkills(false);
    }
  }, [onSelectTab, organizingSkills, t]);

  const selectedSkill = skills.find((s) => s.filePath === selected) ?? null;
  const selectedAudit = selectedSkill
    ? (auditLookup.byPath.get(selectedSkill.filePath) ?? auditLookup.bySlug.get(selectedSkill.name))
    : undefined;

  const toolbarNode = (
    <div
      className="ext-toolbar"
      style={!embedded ? { padding: "10px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0 } : undefined}
    >
      <div className="ext-toolbar-meta">
        <span className="ext-summary-pill">
          {t("skillsConfig.countSummary", { active: activeCount, total: skills.length })}
        </span>
        {editableIssueCount > 0 && (
          <span className="ext-summary-pill ext-summary-pill--warning" data-testid="skills-audit-summary-pill">
            {t("skillsConfig.auditIssuesPill", { count: editableIssueCount })}
          </span>
        )}
        <div className="ext-search-box">
          <Search size={13} aria-hidden="true" style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          <input
            type="text"
            className="ext-search-input"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("skillsConfig.filterPlaceholder")}
            aria-label={t("skillsConfig.filterPlaceholder")}
          />
          {filter && (
            <button
              type="button"
              className="ext-search-clear"
              onClick={() => setFilter("")}
              aria-label={t("toast.dismiss")}
            >
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <div className="ext-toolbar-actions">
        <button
          type="button"
          onClick={() => {
            setSimulateMode((v) => !v);
            setAddMode(false);
          }}
          data-testid="skills-test-recall-btn"
          className={`ext-btn ui-focus-ring${simulateMode ? " ext-btn--primary" : ""}`}
        >
          <Play size={12} aria-hidden="true" />
          <span>{t("skillsConfig.testRecallBtn")}</span>
        </button>
        <button
          type="button"
          onClick={() => void syncAllTriggers()}
          disabled={syncingAll}
          className="ext-btn ui-focus-ring"
        >
          <RefreshCw size={12} aria-hidden="true" />
          <span>{t("skillsConfig.syncAllBtn")}</span>
        </button>
        {hasInstallableSkills && (
          <button
            type="button"
            onClick={() => void checkForUpdates()}
            disabled={checkingAll || updatingSkill !== null}
            className="ext-btn ui-focus-ring"
          >
            {checkingAll ? t("skillsConfig.checking") : t("skillsConfig.checkUpdates")}
          </button>
        )}
        {availableCount > 0 && (
          <span className="ext-summary-pill ext-summary-pill--warning">
            {tn("skillsConfig.updateCount", availableCount)}
          </span>
        )}
        {editableIssueCount > 0 && (
          <button
            type="button"
            onClick={() => void handleOrganizeSkills()}
            disabled={organizingSkills}
            data-testid="skills-audit-organize-btn"
            className="ext-btn ui-focus-ring"
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>{organizingSkills ? t("skillsConfig.auditOrganizing") : t("skillsConfig.auditOrganizeBtn")}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setAddMode(true);
            setSimulateMode(false);
          }}
          data-testid="skills-add-btn"
          className="ext-btn ext-btn--primary ui-focus-ring"
        >
          <Plus size={13} aria-hidden="true" />
          <span>{t("skillsConfig.addCustomSkill")}</span>
        </button>
      </div>
    </div>
  );

  const tierBarNode = (
    <div
      className="skill-tier-bar"
      style={!embedded ? { padding: "8px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0 } : undefined}
    >
      <SettingsSegmented<SkillFilterTab>
        size="sm"
        aria-label={t("skillsConfig.modeLabel")}
        value={tierFilter}
        onChange={setTierFilter}
        options={[
          { value: "all", label: t("skillsConfig.filterAll") },
          { value: "project", label: t("skillsConfig.filterProject") },
          { value: "global", label: t("skillsConfig.filterGlobal") },
          { value: "conditional", label: t("skillsConfig.filterConditional") },
          { value: "manual", label: t("skillsConfig.filterManual") },
        ]}
      />
      <span className="skill-budget-strip">
        {t("skillsConfig.budgetSummary", budgetCounts)}
      </span>
    </div>
  );

  const workbenchNode = (
    <div className={`ext-workbench${embedded ? "" : " ext-workbench--dialog"}`}>
      <div className="ext-workbench-grid">
        <div className="ext-workbench-rail">
          <div className="ext-workbench-rail-scroll">
            {loading ? (
              <div style={{ padding: "10px 8px", fontSize: 12, color: "var(--text-muted)" }}>
                {t("skillsConfig.loading")}
              </div>
            ) : error ? (
              <div style={{ padding: "10px 8px", fontSize: 11.5, color: "var(--status-error)" }}>
                {error}
              </div>
            ) : skills.length === 0 ? (
              <div style={{ padding: "10px 8px", fontSize: 11.5, color: "var(--text-dim)" }}>
                {t("skillsConfig.noSkillsFound")}
              </div>
            ) : filteredSkills.length === 0 ? (
              <div style={{ padding: "10px 8px", fontSize: 11.5, color: "var(--text-dim)" }}>
                {t("skillsConfig.noFilterMatch")}
              </div>
            ) : (
              (() => {
                const groups: { label: string; skills: typeof skills }[] = [];
                const groupDefinitions = [
                  {
                    label: "skillsConfig.groupProjectSkillsSh",
                    matches: (skill: Skill) =>
                      sourceLabel(skill) === "project" &&
                      Boolean(skill.install?.skillsShUrl),
                  },
                  {
                    label: "skillsConfig.scopeProject",
                    matches: (skill: Skill) =>
                      sourceLabel(skill) === "project" &&
                      !skill.install?.skillsShUrl,
                  },
                  {
                    label: "skillsConfig.groupGlobalSkillsSh",
                    matches: (skill: Skill) =>
                      sourceLabel(skill) === "global" &&
                      Boolean(skill.install?.skillsShUrl),
                  },
                  {
                    label: "skillsConfig.scopeGlobal",
                    matches: (skill: Skill) =>
                      sourceLabel(skill) === "global" &&
                      !skill.install?.skillsShUrl,
                  },
                  {
                    label: "skillsConfig.scopePath",
                    matches: (skill: Skill) => sourceLabel(skill) === "path",
                  },
                ];
                for (const { label, matches } of groupDefinitions) {
                  const grpSkills = filteredSkills.filter(matches);
                  if (grpSkills.length > 0) groups.push({ label, skills: grpSkills });
                }
                return groups.map(({ label: grpLabel, skills: grpSkills }) => {
                  const orderedSkills = [
                    ...grpSkills.filter((skill) => effectiveActivationMode(skill) === "always"),
                    ...grpSkills.filter((skill) => effectiveActivationMode(skill) === "conditional"),
                    ...grpSkills.filter((skill) => effectiveActivationMode(skill) === "manual"),
                  ];
                  return (
                    <div key={grpLabel} className="ext-workbench-group">
                      <div className="ext-workbench-group-label">{t(grpLabel)}</div>
                      {orderedSkills.map((skill, index) => {
                        const isSelected = !addMode && !simulateMode && selected === skill.filePath;
                        const skillMode = effectiveActivationMode(skill);
                        const isManual = skillMode === "manual";
                        const isConditional = skillMode === "conditional";
                        const firstDormant =
                          isManual &&
                          (index === 0 || effectiveActivationMode(orderedSkills[index - 1]) !== "manual");
                        const dormantCount = firstDormant
                          ? orderedSkills.filter((c) => effectiveActivationMode(c) === "manual").length
                          : 0;
                        const key = updateKey(skill);
                        const status = key ? updateStatuses[key] : undefined;
                        const skillAudit =
                          auditLookup.byPath.get(skill.filePath) ?? auditLookup.bySlug.get(skill.name);
                        const dotClass =
                          skillMode === "always"
                            ? "ext-list-dot--active"
                            : isConditional
                              ? "ext-list-dot--installed"
                              : "ext-list-dot--dormant";
                        return (
                          <Fragment key={skill.filePath}>
                            {firstDormant && (
                              <div className="ext-workbench-dormant-label">
                                {t("skillsConfig.dormant", { count: dormantCount })}
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setSelected(skill.filePath);
                                setAddMode(false);
                                setSimulateMode(false);
                              }}
                              className={`ext-list-item ui-focus-ring${isSelected ? " is-selected" : ""}`}
                            >
                              <span aria-hidden="true" className={`ext-list-dot ${dotClass}`} />
                              <span className="ext-list-copy">
                                <span className={`ext-list-title${isManual ? " is-dormant" : ""}`}>
                                  {skill.name}
                                </span>
                              </span>
                              {skill.overridesGlobal && (
                                <span
                                  className="ext-list-override"
                                  title={t("skillsConfig.overridesGlobalBadge")}
                                >
                                  ovr
                                </span>
                              )}
                              {isConditional && (
                                <span
                                  className="ext-list-bolt"
                                  title={t("skillsConfig.modeConditional")}
                                  aria-label={t("skillsConfig.modeConditional")}
                                >
                                  ⚡
                                </span>
                              )}
                              {skillAudit?.health === "fragmented_or_memory" && (
                                <span
                                  className="ext-list-audit-badge"
                                  title={`${skillAudit.score}/100`}
                                  aria-label={t("skillsConfig.auditStatusFragmented")}
                                >
                                  !
                                </span>
                              )}
                              {status?.state === "update-available" && (
                                <span title={t("skillsConfig.updateAvailable")} className="ext-list-update">
                                  ↑
                                </span>
                              )}
                            </button>
                          </Fragment>
                        );
                      })}
                    </div>
                  );
                });
              })()
            )}
          </div>
        </div>

        <div className="ext-workbench-detail">
          {addMode ? (
            <AddSkillPanel
              cwd={cwd}
              installedPackages={{
                global: new Set(
                  skills
                    .filter((skill) => skill.install?.scope === "global")
                    .map((skill) => skill.install!.package),
                ),
                project: new Set(
                  skills
                    .filter((skill) => skill.install?.scope === "project")
                    .map((skill) => skill.install!.package),
                ),
              }}
              onInstalled={() => {
                void loadSkills();
              }}
            />
          ) : simulateMode ? (
            <RecallSimulatorPanel cwd={cwd} />
          ) : loading ? (
            <div className="ext-skeleton-stack">
              <div className="skeleton" style={{ height: 18, width: "40%" }} />
              <div className="skeleton" style={{ height: 12, width: "70%" }} />
              <div className="skeleton" style={{ height: 12, width: "55%" }} />
              <div className="skeleton" style={{ height: 90, width: "100%" }} />
            </div>
          ) : selectedSkill ? (
            <SkillDetail
              key={selectedSkill.filePath}
              skill={selectedSkill}
              cwd={cwd}
              auditEntry={selectedAudit}
              onToggle={toggle}
              onSaveModeAndTrigger={saveModeAndTrigger}
              onMoveScope={moveScope}
              onSavedContent={() => loadSkills(selectedSkill.filePath)}
              toggling={toggling.has(selectedSkill.filePath)}
              moving={moving.has(selectedSkill.filePath)}
              saveError={saveError}
              updateStatus={
                updateKey(selectedSkill)
                  ? updateStatuses[updateKey(selectedSkill)!]
                  : undefined
              }
              checkingUpdate={
                updateKey(selectedSkill)
                  ? checkingUpdates.has(updateKey(selectedSkill)!)
                  : false
              }
              updating={updatingSkill === updateKey(selectedSkill)}
              updateError={updateError}
              onCheckUpdate={() => void checkForUpdates(selectedSkill)}
              onUpdate={() => void updateInstalledSkill(selectedSkill)}
            />
          ) : (
            <div className="ext-empty-state">{t("skillsConfig.selectSkill")}</div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <SkillsConfigSurface embedded={embedded} isMobile={isMobile} onClose={onClose}>
      {!embedded && (
        <div className="ext-dialog-header">
          <div className="ext-dialog-header-main">
            <span id="skills-config-title" className="ext-dialog-title">
              {t("skillsConfig.title")}
            </span>
            {cwd && <code className="ext-dialog-path">{shortenPath(cwd)}</code>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("skillsConfig.close")}
            className="ext-dialog-close"
          >
            ×
          </button>
        </div>
      )}
      {!embedded && onSelectTab && <SettingsTabs active="skills" onSelect={onSelectTab} />}

      {embedded ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {toolbarNode}
          {tierBarNode}
          {workbenchNode}
        </div>
      ) : (
        <>
          {toolbarNode}
          {tierBarNode}
          {workbenchNode}
        </>
      )}

      {!embedded && (
        <div className="ext-dialog-footer">
          <div className="ext-dialog-footer-meta">
            {availableCount > 0 && (
              <span style={{ color: "var(--status-warning)" }}>
                {tn("skillsConfig.updateCount", availableCount)}
              </span>
            )}
          </div>
          <button type="button" onClick={onClose} className="ext-btn ui-focus-ring">
            {t("skillsConfig.close")}
          </button>
        </div>
      )}
    </SkillsConfigSurface>
  );
}
