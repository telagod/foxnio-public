"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useI18n } from "@/lib/i18n";
import { formatApiError } from "@/lib/i18n/api-error";
import { Dialog, DialogContent } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { toast } from "@/components/ui/toast";
import { Plus, Search, Sparkles, X } from "lucide-react";
import { SettingsSegmented, SettingsStatusStrip } from "./settings/SettingsPrimitives";
import { SettingsTabs, type SettingsTab } from "./SettingsTabs";
import type {
  SkillInfo as Skill,
  SkillInstallScope,
  SkillSearchResult,
  SkillUpdateResult,
} from "@/lib/api-types";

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
          width: isMobile ? "calc(100vw - 16px)" : 860,
          maxWidth: "calc(100vw - 16px)",
          height: isMobile ? "calc((100dvh / var(--ui-scale)) - 16px)" : "calc(78vh / var(--ui-scale))",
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
  // Match common home dir patterns: /Users/xxx, /home/xxx
  return p.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

function sourceLabel(skill: Skill): string {
  const src = skill.sourceInfo?.source;
  const scope = skill.sourceInfo?.scope;
  if (scope === "user" || src === "user") return "global";
  if (scope === "project" || src === "project") return "project";
  return "path";
}

const SOURCE_LABEL_KEYS: Record<string, string> = {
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

function SkillDetail({
  skill,
  cwd,
  auditEntry,
  onToggle,
  toggling,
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
  toggling: boolean;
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
  const readOnly = skill.togglable === false;
  const toggleTitle = readOnly
    ? t("skillsConfig.toggleReadOnly")
    : enabled
      ? t("skillsConfig.visibleInPrompt")
      : t("skillsConfig.hiddenFromPrompt");

  function displayPath(p: string): string {
    if (label === "project" && cwd && p.startsWith(cwd)) {
      const rel = p.slice(cwd.length).replace(/^[/\\]/, "");
      return `./${rel}`;
    }
    return shortenPath(p);
  }

  return (
    <div className="ext-detail-stack">
      <div className="ext-detail-head">
        <div className="ext-detail-head-copy">
          <div className="ext-detail-title-row">
            <h3 className="ext-detail-title">{skill.name}</h3>
            <span className={`ext-scope-pill${label === "project" ? " ext-scope-pill--project" : ""}`}>
              {t(SOURCE_LABEL_KEYS[label])}
            </span>
          </div>
          <div className="ext-detail-path-row">
            <span className="ext-detail-path" title={skill.filePath}>
              {displayPath(skill.filePath)}
            </span>
          </div>
        </div>
        <div className="ext-detail-actions">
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
        // Visible too: a disabled control's title is unreachable by keyboard and touch.
        <SettingsStatusStrip tone="info">{t("skillsConfig.toggleReadOnly")}</SettingsStatusStrip>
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
                const label = labelKey ? t(labelKey) : issue.code;
                return (
                  <li key={`${issue.code}-${idx}`} className={`skill-audit-issue is-${issue.severity}`}>
                    <span>{label}</span>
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

function AddSkillPanel({
  cwd,
  installedPackages,
  onInstalled,
}: {
  /** null: the user level only (no project scope). */
  cwd: string | null;
  installedPackages: Record<SkillInstallScope, ReadonlySet<string>>;
  onInstalled: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SkillSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [newlyInstalledPkgs, setNewlyInstalledPkgs] = useState<Set<string>>(new Set());
  const [scope, setScope] = useState<"global" | "project">("global");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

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

  const installPath =
    scope === "project" && cwd
      ? `${shortenPath(cwd)}/.agents/skills/`
      : "~/.agents/skills/";

  const scopeOptions = cwd
    ? [
        { value: "global" as const, label: t("skillsConfig.scopeGlobal") },
        { value: "project" as const, label: t("skillsConfig.scopeProject") },
      ]
    : [{ value: "global" as const, label: t("skillsConfig.scopeGlobal") }];

  return (
    <div className="ext-detail-stack">
      <div className="ext-detail-head" style={{ paddingBottom: 12 }}>
        <div className="ext-detail-head-copy">
          <h3 className="ext-detail-title" style={{ fontFamily: "inherit" }}>
            {t("skillsConfig.addSkillTitle")}
          </h3>
        </div>
      </div>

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

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <SettingsSegmented<"global" | "project">
          size="sm"
          aria-label={t("skillsConfig.title")}
          value={scope}
          onChange={setScope}
          options={scopeOptions}
        />
        <span className="ext-detail-path">→ {installPath}</span>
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
    </div>
  );
}

export function SkillsConfig({
  cwd,
  onClose,
  onSelectTab,
  embedded = false,
}: {
  /** null: the user level only, as a request without a cwd lists and changes it. */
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
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [saveError, setSaveError] = useState<string | null>(null);
  const [addMode, setAddMode] = useState(false);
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

  const loadSkills = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(cwd ? `/api/skills?cwd=${encodeURIComponent(cwd)}` : "/api/skills");
      const d = (await res.json()) as { skills?: Skill[]; error?: string; code?: string };
      if (!res.ok || d.error) throw new Error(formatApiError(d.error ? d : `HTTP ${res.status}`));
      const list = d.skills ?? [];
      setSkills(list);
      if (list.length > 0 && !selected) setSelected(list[0].filePath);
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
      const d = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || d.error) {
        const msg = d.error ?? `HTTP ${res.status}`;
        setSaveError(msg);
        toast.error(t("skillsConfig.toggleErrorTitle"), msg);
        return;
      }
      setSkills((prev) =>
        prev.map((s) =>
          s.filePath === skill.filePath
            ? { ...s, disableModelInvocation: next }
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

  const filteredSkills = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(q) ||
        (skill.description ?? "").toLowerCase().includes(q),
    );
  }, [skills, filter]);

  const activeCount = useMemo(
    () => skills.filter((skill) => !skill.disableModelInvocation).length,
    [skills],
  );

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
    <div className="ext-toolbar" style={!embedded ? { padding: "10px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0 } : undefined}>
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
          onClick={() => setAddMode(true)}
          className="ext-btn ext-btn--primary ui-focus-ring"
        >
          <Plus size={13} aria-hidden="true" />
          <span>{t("skillsConfig.addCustomSkill")}</span>
        </button>
      </div>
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
                // label values are i18n keys, resolved with t() at render.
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
                return groups.map(({ label: grpLabel, skills: grpSkills }) => (
                  <div key={grpLabel} className="ext-workbench-group">
                    <div className="ext-workbench-group-label">{t(grpLabel)}</div>
                    {[
                      ...grpSkills.filter((skill) => !skill.disableModelInvocation),
                      ...grpSkills.filter((skill) => skill.disableModelInvocation),
                    ].map((skill, index, orderedSkills) => {
                      const isSelected = !addMode && selected === skill.filePath;
                      const disabled = skill.disableModelInvocation;
                      const firstDormant =
                        disabled && (index === 0 || !orderedSkills[index - 1].disableModelInvocation);
                      const dormantCount = firstDormant
                        ? orderedSkills.filter((candidate) => candidate.disableModelInvocation).length
                        : 0;
                      const key = updateKey(skill);
                      const status = key ? updateStatuses[key] : undefined;
                      const skillAudit = auditLookup.byPath.get(skill.filePath) ?? auditLookup.bySlug.get(skill.name);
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
                            }}
                            className={`ext-list-item ui-focus-ring${isSelected ? " is-selected" : ""}`}
                          >
                            <span
                              aria-hidden="true"
                              className={`ext-list-dot${disabled ? " ext-list-dot--dormant" : " ext-list-dot--active"}`}
                            />
                            <span className="ext-list-copy">
                              <span className={`ext-list-title${disabled ? " is-dormant" : ""}`}>
                                {skill.name}
                              </span>
                            </span>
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
                ));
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
              toggling={toggling.has(selectedSkill.filePath)}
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
          {workbenchNode}
        </div>
      ) : (
        <>
          {toolbarNode}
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
