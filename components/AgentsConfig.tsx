"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Bot, Check, Copy, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/field";
import { ThemedSelect } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { toast } from "@/components/ui/toast";
import { readVisibleModelKeys } from "@/components/ChatInput-model-options";
import { useI18n } from "@/lib/i18n";
import {
  AGENT_ROLE_SHORTCUTS,
  addToken,
  BUILTIN_TOOL_OPTIONS,
  parseSpawnsField,
  serializeSpawnsField,
  toggleToken,
  TOOL_PRESETS,
  validateAgentDraftName,
  type SpawnsMode,
} from "@/lib/agents-editor-helpers";
import type { RuntimeModelEntry } from "./ModelsConfig-types";
import { SettingsStatusStrip } from "./settings/SettingsPrimitives";

type AgentInfo = {
  name: string;
  description: string;
  model?: string[];
  tools?: string[];
  spawns?: string[] | "*";
  thinkingLevel?: string;
  blocking?: boolean;
  prewalk?: boolean | string;
  advisor?: boolean | string;
  source: "bundled" | "user" | "project";
  scope: string;
  filePath: string;
  valid: boolean;
  enabled: boolean;
  body?: string;
  rawFrontmatter?: Record<string, unknown>;
};

type AgentsResponse = {
  agents?: AgentInfo[];
  diagnostics?: Array<{ type?: string; message?: string }>;
  error?: string;
};

type TriFlagMode = "default" | "true" | "false" | "custom";

type ScopeFilter = "all" | "bundled" | "user" | "project";

const THINKING_LEVELS = ["", "auto", "off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const compactSelectStyle = {
  minHeight: 32,
  padding: "4px 28px 4px 10px",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-control)",
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 12,
} as const;

function shorten(p: string) {
  const h = p.replace(/^[^:]*:/, "");
  if (h.length > 48) return "…" + h.slice(-47);
  return h;
}

function fileStem(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const fileName = normalized.slice(normalized.lastIndexOf("/") + 1);
  return fileName.toLowerCase().endsWith(".md") ? fileName.slice(0, -3) : fileName;
}

function decodeTriFlag(value: boolean | string | undefined): { mode: TriFlagMode; custom: string } {
  if (value === true) return { mode: "true", custom: "" };
  if (value === false) return { mode: "false", custom: "" };
  if (typeof value === "string" && value.trim()) return { mode: "custom", custom: value.trim() };
  return { mode: "default", custom: "" };
}

function encodeTriFlag(mode: TriFlagMode, custom: string): boolean | string | undefined {
  if (mode === "true") return true;
  if (mode === "false") return false;
  if (mode === "custom") {
    const trimmed = custom.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

/** `userOnly`: the user level alone (a cluster member's settings, spec K7), with no project scope to offer. */
export function AgentsConfig({ cwd, userOnly = false }: { cwd: string | null; userOnly?: boolean }) {
  const { t, tn } = useI18n();
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [runtimeModels, setRuntimeModels] = useState<RuntimeModelEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<Array<{ type?: string; message?: string }>>([]);
  const [search, setSearch] = useState("");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createScope, setCreateScope] = useState<"user" | "project">("user");
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [workspaceUnavailable, setWorkspaceUnavailable] = useState(false);
  const [workspaceCheckPending, setWorkspaceCheckPending] = useState(Boolean(cwd));

  const selectedRef = useRef<string | null>(null);
  const creatingRef = useRef(false);
  creatingRef.current = creating;
  const loadGenerationRef = useRef(0);
  const mutationGenerationRef = useRef(0);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;

  // Core structured form fields
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [modelsList, setModelsList] = useState<string[]>([]);
  const [customModelDraft, setCustomModelDraft] = useState("");
  const [thinkingLevel, setThinkingLevel] = useState("");
  const [toolsList, setToolsList] = useState<string[]>([]);
  const [customToolDraft, setCustomToolDraft] = useState("");
  const [spawnsMode, setSpawnsMode] = useState<SpawnsMode>("none");
  const [spawnsNames, setSpawnsNames] = useState<string[]>([]);
  const [customSpawnDraft, setCustomSpawnDraft] = useState("");
  const [blocking, setBlocking] = useState(false);
  const [advisorMode, setAdvisorMode] = useState<TriFlagMode>("default");
  const [advisorCustom, setAdvisorCustom] = useState("");
  const [prewalkMode, setPrewalkMode] = useState<TriFlagMode>("default");
  const [prewalkCustom, setPrewalkCustom] = useState("");
  const [body, setBody] = useState("");

  function fillForm(a: AgentInfo) {
    setName(a.name);
    setNameTouched(false);
    setDescription(a.description);
    setModelsList(Array.isArray(a.model) ? [...a.model] : []);
    setCustomModelDraft("");
    setThinkingLevel(a.thinkingLevel ?? "");
    setToolsList(Array.isArray(a.tools) ? [...a.tools] : []);
    setCustomToolDraft("");
    const parsedSpawns = parseSpawnsField(a.spawns);
    setSpawnsMode(parsedSpawns.mode);
    setSpawnsNames(parsedSpawns.names);
    setCustomSpawnDraft("");
    setBlocking(Boolean(a.blocking));
    const adv = decodeTriFlag(a.advisor);
    setAdvisorMode(adv.mode);
    setAdvisorCustom(adv.custom);
    const pw = decodeTriFlag(a.prewalk);
    setPrewalkMode(pw.mode);
    setPrewalkCustom(pw.custom);
    setBody(a.body ?? "");
  }

  function clearForm() {
    setName("");
    setNameTouched(false);
    setDescription("");
    setModelsList([]);
    setCustomModelDraft("");
    setThinkingLevel("");
    setToolsList([]);
    setCustomToolDraft("");
    setSpawnsMode("none");
    setSpawnsNames([]);
    setCustomSpawnDraft("");
    setBlocking(false);
    setAdvisorMode("default");
    setAdvisorCustom("");
    setPrewalkMode("default");
    setPrewalkCustom("");
    setBody("");
  }

  const load = useCallback(async (forceSelect = false) => {
    const generation = ++loadGenerationRef.current;
    const requestCwd = cwd;
    const isCurrent = () => loadGenerationRef.current === generation && cwdRef.current === requestCwd;
    setLoading(true);
    setMessage(null);
    setWorkspaceCheckPending(Boolean(requestCwd));
    try {
      const params = new URLSearchParams();
      if (cwd) params.set("cwd", cwd);
      let res = await fetch(`/api/agents?${params.toString()}`);
      let data = (await res.json()) as AgentsResponse;
      if (!isCurrent()) return;
      if (!res.ok || data.error) {
        if (!requestCwd || res.status !== 403) throw new Error(data.error || `HTTP ${res.status}`);
        res = await fetch("/api/agents");
        data = (await res.json()) as AgentsResponse;
        if (!isCurrent()) return;
        if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
        setWorkspaceUnavailable(true);
        setWorkspaceCheckPending(false);
        setMessage(t("agentsConfig.workspaceUnavailableWarning"));
      } else {
        setWorkspaceUnavailable(false);
        setWorkspaceCheckPending(false);
      }
      const list = Array.isArray(data.agents) ? data.agents : [];
      if (!isCurrent()) return;
      setAgents(list);
      const nextDiagnostics = Array.isArray(data.diagnostics) ? data.diagnostics : [];
      setDiagnostics(nextDiagnostics);
      const diagnosticErrors = nextDiagnostics
        .filter((diagnostic) => diagnostic.type === "error" && typeof diagnostic.message === "string")
        .map((diagnostic) => diagnostic.message as string);
      if (diagnosticErrors.length > 0 && list.length === 0) setMessage(diagnosticErrors.join("; "));
      if (forceSelect || !creatingRef.current) {
        const currentName = selectedRef.current;
        const chosen = (currentName ? list.find((a) => a.name === currentName) : undefined) ?? list[0] ?? null;
        selectedRef.current = chosen?.name ?? null;
        setSelected(chosen?.name ?? null);
        if (chosen) fillForm(chosen);
        else clearForm();
      }
    } catch (e) {
      if (!isCurrent()) return;
      const msg = e instanceof Error ? e.message : String(e);
      setWorkspaceCheckPending(false);
      setMessage(msg);
    } finally {
      if (isCurrent()) {
        setLoading(false);
        setWorkspaceCheckPending(false);
      }
    }
  }, [cwd, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/models")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { modelList?: RuntimeModelEntry[] } | null) => {
        if (!cancelled && Array.isArray(data?.modelList)) {
          setRuntimeModels(data.modelList);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    mutationGenerationRef.current += 1;
    setWorkspaceUnavailable(false);
    setWorkspaceCheckPending(Boolean(cwd));
    setSaving(false);
  }, [cwd]);

  const canEditProject = Boolean(cwd && !workspaceUnavailable && !workspaceCheckPending);
  useEffect(() => {
    setCreateScope(canEditProject ? "project" : "user");
  }, [canEditProject]);

  const counts = useMemo(() => {
    let bundled = 0;
    let user = 0;
    let project = 0;
    for (const a of agents) {
      if (a.scope === "bundled") bundled += 1;
      else if (a.scope === "user") user += 1;
      else if (a.scope === "project") project += 1;
    }
    return { total: agents.length, bundled, user, project };
  }, [agents]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return agents.filter((a) => {
      if (scopeFilter !== "all" && a.scope !== scopeFilter) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q)
        || a.description.toLowerCase().includes(q)
        || (a.model ?? []).some((m) => m.toLowerCase().includes(q))
        || (a.tools ?? []).some((tool) => tool.toLowerCase().includes(q))
      );
    });
  }, [agents, search, scopeFilter]);

  const active = useMemo(
    () => (creating || !selected ? null : agents.find((a) => a.name === selected) ?? null),
    [agents, selected, creating],
  );
  const isBundledActive = active?.scope === "bundled";
  const activeProjectUnavailable = active?.scope === "project" && !canEditProject;

  const quickModelOptions = useMemo(() => {
    const visibleKeys = readVisibleModelKeys();
    const pool = visibleKeys === null
      ? runtimeModels
      : runtimeModels.filter((m) => visibleKeys.has(`${m.provider}:${m.id}`));
    const finalPool = pool.length > 0 ? pool : runtimeModels;
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: t("agentsConfig.addModelPlaceholder") },
      ...AGENT_ROLE_SHORTCUTS.filter((role) => !modelsList.includes(role)).map((role) => ({
        value: role,
        label: role,
      })),
    ];
    for (const item of finalPool) {
      const selector = `${item.provider}/${item.id}`;
      if (!modelsList.includes(selector)) {
        options.push({
          value: selector,
          label: `${item.name || item.id} · ${selector}`,
        });
      }
    }
    return options;
  }, [runtimeModels, modelsList, t]);

  const allToolChips = useMemo(() => {
    const seen = new Set<string>(BUILTIN_TOOL_OPTIONS);
    const extra: string[] = [];
    for (const tool of toolsList) {
      if (!seen.has(tool)) {
        seen.add(tool);
        extra.push(tool);
      }
    }
    return [...BUILTIN_TOOL_OPTIONS, ...extra];
  }, [toolsList]);

  const spawnableAgents = useMemo(() => {
    const currentTrimmed = name.trim();
    const seen = new Set<string>();
    const list: string[] = [];
    for (const a of agents) {
      if (a.name === currentTrimmed || seen.has(a.name)) continue;
      seen.add(a.name);
      list.push(a.name);
    }
    for (const custom of spawnsNames) {
      if (!seen.has(custom)) {
        seen.add(custom);
        list.push(custom);
      }
    }
    return list;
  }, [agents, spawnsNames, name]);

  const advancedActiveCount = useMemo(() => {
    let count = 0;
    if (blocking) count += 1;
    if (advisorMode !== "default") count += 1;
    if (prewalkMode !== "default") count += 1;
    return count;
  }, [blocking, advisorMode, prewalkMode]);

  const nameErrorKey = useMemo(() => {
    if (!nameTouched) return null;
    const code = validateAgentDraftName(name);
    if (code === "required") return "agentsConfig.nameRequired";
    if (code === "pattern") return "agentsConfig.namePatternError";
    if (code === "reserved") return "agentsConfig.nameReservedError";
    return null;
  }, [name, nameTouched]);

  const pick = (a: AgentInfo) => {
    selectedRef.current = a.name;
    setCreating(false);
    setSelected(a.name);
    fillForm(a);
    setMessage(null);
  };

  const startCreate = () => {
    selectedRef.current = null;
    setCreating(true);
    setSelected(null);
    clearForm();
    setMessage(null);
    setCreateScope(canEditProject ? "project" : "user");
  };

  const cancelCreate = () => {
    setCreating(false);
    setMessage(null);
    if (agents[0]) {
      selectedRef.current = agents[0].name;
      setSelected(agents[0].name);
      fillForm(agents[0]);
    } else {
      selectedRef.current = null;
      clearForm();
      setSelected(null);
    }
  };

  const unpack = async () => {
    const requestGeneration = ++mutationGenerationRef.current;
    const requestCwd = cwd;
    const isCurrent = () => mutationGenerationRef.current === requestGeneration && cwdRef.current === requestCwd;
    setSaving(true);
    setMessage(null);
    try {
      const scope: "user" | "project" = canEditProject ? "project" : "user";
      const res = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unpack", scope, cwd: scope === "project" ? cwd : undefined }),
      });
      const data = (await res.json()) as { error?: string; total?: number; written?: number };
      if (!res.ok || data.error) {
        if (isCurrent() && res.status === 403 && scope === "project") setWorkspaceUnavailable(true);
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      if (!isCurrent()) return;
      const count = data.written ?? data.total ?? 0;
      toast.success(t("agentsConfig.unpackedToast", { count }));
      await load();
    } catch (e) {
      if (!isCurrent()) return;
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      if (isCurrent()) setSaving(false);
    }
  };

  const save = async () => {
    setNameTouched(true);
    const trimmedName = name.trim();
    const nameCode = validateAgentDraftName(trimmedName);
    if (nameCode === "required") { setMessage(t("agentsConfig.nameRequired")); return; }
    if (nameCode === "pattern") { setMessage(t("agentsConfig.namePatternError")); return; }
    if (nameCode === "reserved") { setMessage(t("agentsConfig.nameReservedError")); return; }
    if (!description.trim()) { setMessage(t("agentsConfig.descriptionRequired")); return; }

    const requestGeneration = ++mutationGenerationRef.current;
    const requestCwd = cwd;
    const isCurrent = () => mutationGenerationRef.current === requestGeneration && cwdRef.current === requestCwd;
    setSaving(true);
    setMessage(null);
    try {
      const finalModels = customModelDraft.trim() ? addToken(modelsList, customModelDraft) : modelsList;
      const finalTools = customToolDraft.trim() ? addToken(toolsList, customToolDraft) : toolsList;
      const finalSpawnNames = customSpawnDraft.trim() ? addToken(spawnsNames, customSpawnDraft) : spawnsNames;
      const finalSpawns = serializeSpawnsField(spawnsMode, finalSpawnNames);

      const payload: Record<string, unknown> = {
        description: description.trim(),
        body: body || undefined,
        blocking: blocking || undefined,
        advisor: encodeTriFlag(advisorMode, advisorCustom),
        prewalk: encodeTriFlag(prewalkMode, prewalkCustom),
      };
      if (!creating && active?.rawFrontmatter) payload.existingFrontmatter = active.rawFrontmatter;
      if (finalModels.length > 0) payload.model = finalModels;
      if (finalTools.length > 0) payload.tools = finalTools;
      if (finalSpawns !== undefined) payload.spawns = finalSpawns;
      if (thinkingLevel) payload.thinkingLevel = thinkingLevel;

      const scope: "user" | "project" = creating
        ? createScope
        : active && active.scope !== "bundled"
          ? (active.scope as "user" | "project")
          : canEditProject
            ? "project"
            : "user";
      if (scope === "project" && !canEditProject) {
        setMessage(t("agentsConfig.selectWorkspaceRequired"));
        return;
      }

      const previousName = creating || isBundledActive || !active ? undefined : fileStem(active.filePath);
      const res = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: scope === "project" ? cwd : undefined,
          scope,
          name: trimmedName,
          previousName,
          agent: payload,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok || data.error) {
        if (isCurrent() && res.status === 403 && scope === "project") setWorkspaceUnavailable(true);
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      if (!isCurrent()) return;
      toast.success(
        creating
          ? t("agentsConfig.agentCreatedToast", { name: trimmedName })
          : t("agentsConfig.agentSavedToast", { name: trimmedName }),
      );
      selectedRef.current = trimmedName;
      setCreating(false);
      setSelected(trimmedName);
      await load(true);
    } catch (e) {
      if (!isCurrent()) return;
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      if (isCurrent()) setSaving(false);
    }
  };

  const confirmRemove = async () => {
    if (!active || active.scope === "bundled" || activeProjectUnavailable) return;
    const requestGeneration = ++mutationGenerationRef.current;
    const requestCwd = cwd;
    const isCurrent = () => mutationGenerationRef.current === requestGeneration && cwdRef.current === requestCwd;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch("/api/agents", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: active.scope === "project" ? cwd : undefined,
          scope: active.scope,
          name: fileStem(active.filePath),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok || data.error) {
        if (isCurrent() && res.status === 403 && active.scope === "project") setWorkspaceUnavailable(true);
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      if (!isCurrent()) return;
      toast.success(t("agentsConfig.agentRemovedToast", { name: active.name }));
      setDeleteDialogOpen(false);
      selectedRef.current = null;
      setSelected(null);
      clearForm();
      await load();
    } catch (e) {
      if (!isCurrent()) return;
      setDeleteDialogOpen(false);
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      if (isCurrent()) setSaving(false);
    }
  };

  const copyPath = async (p: string) => {
    try {
      await navigator.clipboard.writeText(p);
      toast.success(t("agentsConfig.pathCopied"));
    } catch {
      setMessage(p);
    }
  };

  const hasDiagnosticError = diagnostics.some((diagnostic) => diagnostic.type === "error");
  const promptLines = body ? body.split(/\r?\n/).length : 0;

  return (
    <div className="agents-root">
      <div className="ext-toolbar">
        <div className="agents-scope-pills" role="group" aria-label={t("agentsConfig.scopeFilterAria")}>
          <button
            type="button"
            aria-pressed={scopeFilter === "all"}
            onClick={() => setScopeFilter("all")}
            className={`agents-scope-pill ui-focus-ring${scopeFilter === "all" ? " is-active" : ""}`}
          >
            {t("agentsConfig.scopeAllFilter", { count: counts.total })}
          </button>
          <button
            type="button"
            aria-pressed={scopeFilter === "bundled"}
            onClick={() => setScopeFilter("bundled")}
            className={`agents-scope-pill ui-focus-ring${scopeFilter === "bundled" ? " is-active" : ""}`}
          >
            {t("agentsConfig.scopeBundled")} ({counts.bundled})
          </button>
          <button
            type="button"
            aria-pressed={scopeFilter === "user"}
            onClick={() => setScopeFilter("user")}
            className={`agents-scope-pill ui-focus-ring${scopeFilter === "user" ? " is-active" : ""}`}
          >
            {t("agentsConfig.scopeUserShort")} ({counts.user})
          </button>
          {(!userOnly || counts.project > 0) && (
            <button
              type="button"
              aria-pressed={scopeFilter === "project"}
              onClick={() => setScopeFilter("project")}
              className={`agents-scope-pill ui-focus-ring${scopeFilter === "project" ? " is-active" : ""}`}
            >
              {t("agentsConfig.scopeProjectShort")} ({counts.project})
            </button>
          )}
        </div>
        <div className="ext-toolbar-actions">
          <button
            className="agent-config-action ext-btn ui-focus-ring"
            type="button"
            onClick={() => void load()}
            disabled={loading}
            title={t("agentsConfig.reload")}
            aria-label={t("agentsConfig.reload")}
          >
            <RefreshCw size={13} aria-hidden="true" />
          </button>
          <button
            className="agent-config-action ext-btn ui-focus-ring"
            type="button"
            onClick={() => void unpack()}
            disabled={saving || workspaceCheckPending}
            title={workspaceUnavailable ? t("agentsConfig.workspaceUnavailableWarning") : workspaceCheckPending ? t("agentsConfig.loadingAgents") : t("agentsConfig.unpackBundled")}
          >
            {t("agentsConfig.unpackBundled")}
          </button>
          <button
            className="agent-config-action ext-btn ext-btn--primary ui-focus-ring"
            type="button"
            onClick={startCreate}
            disabled={workspaceCheckPending}
            title={workspaceCheckPending ? t("agentsConfig.loadingAgents") : t("agentsConfig.newAgent")}
          >
            <Plus size={13} aria-hidden="true" /> {t("agentsConfig.newAgent")}
          </button>
        </div>
      </div>

      {workspaceUnavailable && (
        <SettingsStatusStrip tone="warning" icon={<AlertCircle size={14} aria-hidden="true" />}>
          {t("agentsConfig.workspaceUnavailableWarning")}
        </SettingsStatusStrip>
      )}

      {diagnostics.length > 0 && (
        <SettingsStatusStrip tone={hasDiagnosticError ? "danger" : "info"}>
          {diagnostics.map((diagnostic, index) => (
            <div key={`${diagnostic.type ?? "diagnostic"}-${index}`}>
              {diagnostic.type === "error"
                ? t("agentsConfig.diagnosticError")
                : diagnostic.type === "warning"
                  ? t("agentsConfig.diagnosticWarning")
                  : ""}
              {diagnostic.message ?? t("agentsConfig.diagnosticIssue")}
            </div>
          ))}
        </SettingsStatusStrip>
      )}

      <div className="agents-master-detail">
        <div className="agents-list-card">
          <div className="agents-rail-search">
            <Search size={13} aria-hidden="true" style={{ color: "var(--text-dim)", flexShrink: 0 }} />
            <input
              className="agent-config-search agents-rail-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("agentsConfig.searchPlaceholder")}
              aria-label={t("agentsConfig.filterAgentsAria")}
            />
            {search && (
              <button
                className="agent-config-action agents-rail-clear"
                type="button"
                onClick={() => setSearch("")}
                aria-label={t("agentsConfig.clear")}
              >
                ×
              </button>
            )}
          </div>
          <div className="agents-list-head">
            <span>{tn("agentsConfig.agentsCount", filtered.length)}</span>
            {loading && <span style={{ color: "var(--text-dim)" }}>{t("agentsConfig.loadingAgents")}</span>}
          </div>
          <div className="agents-list-scroll">
            {filtered.length === 0 ? (
              <div className="agents-list-empty">
                {loading ? t("agentsConfig.loadingAgents") : search || scopeFilter !== "all" ? t("agentsConfig.noMatch") : t("agentsConfig.noAgentsFound")}
              </div>
            ) : (
              filtered.map((a) => {
                const isSelected = !creating && selected === a.name;
                const dotClass = !a.valid
                  ? " agent-config-dot--error"
                  : a.enabled
                    ? " agent-config-dot--enabled"
                    : "";
                return (
                  <button
                    key={a.name}
                    className={`agent-config-row ui-focus-ring${isSelected ? " is-selected" : ""}`}
                    type="button"
                    onClick={() => pick(a)}
                  >
                    <span aria-hidden="true" className={`agent-config-dot${dotClass}`} />
                    <span className="agent-config-copy">
                      <span className="agent-config-head">
                        <span className="agent-config-name">{a.name}</span>
                        <span className={`ext-scope-pill${a.scope === "project" ? " ext-scope-pill--project" : ""}`}>
                          {a.scope === "bundled"
                            ? t("agentsConfig.scopeBundled")
                            : a.scope === "user"
                              ? t("agentsConfig.scopeUserShort")
                              : t("agentsConfig.scopeProjectShort")}
                        </span>
                        {!a.valid && <AlertCircle size={11} aria-hidden="true" style={{ color: "var(--status-error, #e5484d)" }} />}
                      </span>
                      <span className="agent-config-desc">{a.description || "—"}</span>
                      {a.model && a.model.length > 0 && (
                        <span className="agents-row-meta">{a.model[0]}</span>
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="agents-detail-card">
          {creating || active ? (
            <>
              {isBundledActive && (
                <div className="agents-bundled-banner">
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>
                    {t("agentsConfig.bundledReadOnlyWarning", {
                      scope: canEditProject ? t("agentsConfig.scopeProject") : t("agentsConfig.scopeUser"),
                    })}
                  </span>
                </div>
              )}
              <div className="agents-detail-body">
                <div className="agents-detail-top">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="agents-detail-title">
                      <Bot size={14} aria-hidden="true" />
                      <span>{creating ? t("agentsConfig.newAgent") : active?.name}</span>
                    </div>
                    {!creating && active ? (
                      <div className="agents-detail-path-row">
                        <span className="agents-detail-path">{shorten(active.filePath)}</span>
                        <button
                          className="agent-config-action ext-btn ext-btn--sm ui-focus-ring"
                          type="button"
                          onClick={() => void copyPath(active.filePath)}
                          title={t("agentsConfig.copyFilePath")}
                        >
                          <Copy size={11} aria-hidden="true" /> {t("agentsConfig.copy")}
                        </button>
                      </div>
                    ) : (
                      <div className="agents-detail-subtitle">{t("agentsConfig.createAgentDesc")}</div>
                    )}
                  </div>
                  {creating && (
                    <label className="agents-scope-picker">
                      {t("agentsConfig.scope")}
                      <ThemedSelect
                        aria-label={t("agentsConfig.scope")}
                        value={createScope}
                        onChange={(nextValue) => setCreateScope(nextValue as "user" | "project")}
                        style={{ ...compactSelectStyle, fontSize: 11, minHeight: 28 }}
                        options={[
                          { value: "user", label: t("agentsConfig.scopeUser") },
                          ...(!userOnly ? [{ value: "project", label: t("agentsConfig.scopeProject"), disabled: !canEditProject }] : []),
                        ]}
                      />
                    </label>
                  )}
                </div>

                <label className="ext-field">
                  <span className="ext-field-label">{t("agentsConfig.name")}</span>
                  <input
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (!nameTouched) setNameTouched(true);
                    }}
                    onBlur={() => setNameTouched(true)}
                    placeholder="code-auditor"
                    className="ext-input"
                  />
                  {nameErrorKey && (
                    <span className="agents-field-error">{t(nameErrorKey)}</span>
                  )}
                </label>

                <label className="ext-field">
                  <span className="ext-field-label">{t("agentsConfig.description")}</span>
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={t("agentsConfig.descPlaceholder")}
                    rows={2}
                    className="ext-textarea"
                  />
                </label>

                {/* Form grid 1: Model roles & Thinking level */}
                <div className="agents-form-grid">
                  <div className="ext-field">
                    <span className="ext-field-label">{t("agentsConfig.modelListLabel")}</span>
                    <div className="agents-chip-list">
                      {modelsList.length === 0 ? (
                        <span className="agents-empty-hint">{t("agentsConfig.modelInheritsDefault")}</span>
                      ) : (
                        modelsList.map((entry) => (
                          <button
                            key={entry}
                            type="button"
                            onClick={() => setModelsList((curr) => curr.filter((x) => x !== entry))}
                            className="agents-token-chip ui-focus-ring"
                            aria-label={`Remove model ${entry}`}
                            title={entry}
                          >
                            <span style={{ fontFamily: "var(--font-mono)" }}>{entry}</span>
                            <X size={11} aria-hidden="true" />
                          </button>
                        ))
                      )}
                    </div>
                    <div className="agents-add-row">
                      <ThemedSelect
                        aria-label={t("agentsConfig.addModelPresetAria")}
                        value=""
                        onChange={(val) => {
                          if (val) setModelsList((curr) => addToken(curr, val));
                        }}
                        style={{ ...compactSelectStyle, flex: "1 1 130px" }}
                        options={quickModelOptions}
                      />
                      <input
                        value={customModelDraft}
                        onChange={(e) => setCustomModelDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && customModelDraft.trim()) {
                            e.preventDefault();
                            setModelsList((curr) => addToken(curr, customModelDraft));
                            setCustomModelDraft("");
                          }
                        }}
                        placeholder={t("agentsConfig.customModelPlaceholder")}
                        aria-label={t("agentsConfig.customModelPlaceholder")}
                        className="ext-input"
                        style={{ flex: "1 1 110px", fontFamily: "var(--font-mono)" }}
                      />
                      <button
                        type="button"
                        disabled={!customModelDraft.trim()}
                        onClick={() => {
                          setModelsList((curr) => addToken(curr, customModelDraft));
                          setCustomModelDraft("");
                        }}
                        className="cmp-icon-btn ui-focus-ring"
                        title={t("agentsConfig.addToken")}
                        aria-label={t("agentsConfig.addToken")}
                      >
                        <Plus size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <label className="ext-field">
                    <span className="ext-field-label">{t("agentsConfig.thinkingLevel")}</span>
                    <ThemedSelect
                      aria-label={t("agentsConfig.thinkingLevel")}
                      value={thinkingLevel}
                      onChange={(nextValue) => setThinkingLevel(nextValue)}
                      style={compactSelectStyle}
                      options={THINKING_LEVELS.map((lv) => ({ value: lv, label: lv || t("agentsConfig.defaultThinking") }))}
                    />
                  </label>
                </div>

                {/* Form grid 2: Tools & Subagent spawning */}
                <div className="agents-form-grid">
                  <div className="ext-field">
                    <div className="agents-field-head">
                      <span className="ext-field-label">{t("agentsConfig.toolsLabel")}</span>
                      <div className="agents-presets-inline">
                        <button
                          type="button"
                          onClick={() => setToolsList([])}
                          className={`agents-mini-link ui-focus-ring${toolsList.length === 0 ? " is-active" : ""}`}
                        >
                          {t("agentsConfig.toolsDefaultPreset")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setToolsList([...TOOL_PRESETS.readonly])}
                          className="agents-mini-link ui-focus-ring"
                        >
                          {t("agentsConfig.toolsReadonlyPreset")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setToolsList([...TOOL_PRESETS.coding])}
                          className="agents-mini-link ui-focus-ring"
                        >
                          {t("agentsConfig.toolsCodingPreset")}
                        </button>
                      </div>
                    </div>
                    <div className="agents-chip-list" role="group" aria-label={t("agentsConfig.toolsLabel")}>
                      {allToolChips.map((tool) => {
                        const checked = toolsList.includes(tool);
                        return (
                          <button
                            key={tool}
                            type="button"
                            aria-pressed={checked}
                            onClick={() => setToolsList((curr) => toggleToken(curr, tool))}
                            className={`agents-chip ui-focus-ring${checked ? " is-active" : ""}`}
                          >
                            {tool}
                          </button>
                        );
                      })}
                    </div>
                    {toolsList.length === 0 && (
                      <span className="agents-empty-hint">{t("agentsConfig.toolsInheritsAllHint")}</span>
                    )}
                    <div className="agents-add-row">
                      <input
                        value={customToolDraft}
                        onChange={(e) => setCustomToolDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && customToolDraft.trim()) {
                            e.preventDefault();
                            setToolsList((curr) => addToken(curr, customToolDraft));
                            setCustomToolDraft("");
                          }
                        }}
                        placeholder={t("agentsConfig.customToolPlaceholder")}
                        aria-label={t("agentsConfig.customToolPlaceholder")}
                        className="ext-input"
                        style={{ fontFamily: "var(--font-mono)" }}
                      />
                      <button
                        type="button"
                        disabled={!customToolDraft.trim()}
                        onClick={() => {
                          setToolsList((curr) => addToken(curr, customToolDraft));
                          setCustomToolDraft("");
                        }}
                        className="cmp-icon-btn ui-focus-ring"
                        title={t("agentsConfig.addToolAria")}
                        aria-label={t("agentsConfig.addToolAria")}
                      >
                        <Plus size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="ext-field">
                    <span className="ext-field-label">{t("agentsConfig.spawnsLabel")}</span>
                    <div className="agents-spawns-segmented" role="group" aria-label={t("agentsConfig.spawnsLabel")}>
                      {(["none", "all", "specific"] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          aria-pressed={spawnsMode === mode}
                          onClick={() => setSpawnsMode(mode)}
                          className={`agents-seg-btn ui-focus-ring${spawnsMode === mode ? " is-active" : ""}`}
                        >
                          {mode === "none"
                            ? t("agentsConfig.spawnsNone")
                            : mode === "all"
                              ? t("agentsConfig.spawnsAny")
                              : t("agentsConfig.spawnsSpecific")}
                        </button>
                      ))}
                    </div>
                    {spawnsMode === "specific" && (
                      <>
                        <div className="agents-chip-list">
                          {spawnableAgents.map((agentName) => {
                            const picked = spawnsNames.includes(agentName);
                            return (
                              <button
                                key={agentName}
                                type="button"
                                aria-pressed={picked}
                                onClick={() => setSpawnsNames((curr) => toggleToken(curr, agentName))}
                                className={`agents-chip ui-focus-ring${picked ? " is-active" : ""}`}
                              >
                                {agentName}
                              </button>
                            );
                          })}
                        </div>
                        <div className="agents-add-row">
                          <input
                            value={customSpawnDraft}
                            onChange={(e) => setCustomSpawnDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && customSpawnDraft.trim()) {
                                e.preventDefault();
                                setSpawnsNames((curr) => addToken(curr, customSpawnDraft));
                                setCustomSpawnDraft("");
                              }
                            }}
                            placeholder={t("agentsConfig.customSpawnPlaceholder")}
                            aria-label={t("agentsConfig.customSpawnPlaceholder")}
                            className="ext-input"
                            style={{ fontFamily: "var(--font-mono)" }}
                          />
                          <button
                            type="button"
                            disabled={!customSpawnDraft.trim()}
                            onClick={() => {
                              setSpawnsNames((curr) => addToken(curr, customSpawnDraft));
                              setCustomSpawnDraft("");
                            }}
                            className="cmp-icon-btn ui-focus-ring"
                            title={t("agentsConfig.addSpawnAria")}
                            aria-label={t("agentsConfig.addSpawnAria")}
                          >
                            <Plus size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Collapsible Advanced OMP execution flags */}
                <details className="roles-advanced-details">
                  <summary className="roles-advanced-summary">
                    <span>{t("agentsConfig.advancedBehaviorTitle")}</span>
                    {advancedActiveCount > 0 && (
                      <span className="roles-count-tag">{advancedActiveCount}</span>
                    )}
                  </summary>
                  <div className="settings-group-card">
                    <div className="roles-row roles-row--compact">
                      <div className="roles-row-info">
                        <span className="roles-row-title" style={{ fontSize: 12 }}>{t("agentsConfig.blockingLabel")}</span>
                        <p className="roles-row-desc">{t("agentsConfig.blockingDesc")}</p>
                      </div>
                      <ToggleSwitch
                        aria-label={t("agentsConfig.blockingLabel")}
                        checked={blocking}
                        onChange={setBlocking}
                      />
                    </div>
                    <div className="agents-adv-flag-row">
                      <div className="roles-row-info">
                        <span className="roles-row-title" style={{ fontSize: 12 }}>{t("agentsConfig.advisorFlagLabel")}</span>
                        <p className="roles-row-desc">{t("agentsConfig.advisorFlagDesc")}</p>
                      </div>
                      <div className="agents-adv-flag-controls">
                        <ThemedSelect
                          aria-label={t("agentsConfig.advisorFlagLabel")}
                          value={advisorMode}
                          onChange={(val) => setAdvisorMode(val as TriFlagMode)}
                          style={{ ...compactSelectStyle, width: "100%" }}
                          options={[
                            { value: "default", label: t("agentsConfig.flagDefault") },
                            { value: "true", label: t("agentsConfig.flagEnabled") },
                            { value: "false", label: t("agentsConfig.flagDisabled") },
                            { value: "custom", label: t("agentsConfig.flagCustom") },
                          ]}
                        />
                        {advisorMode === "custom" && (
                          <input
                            value={advisorCustom}
                            onChange={(e) => setAdvisorCustom(e.target.value)}
                            placeholder="@advisor"
                            aria-label={t("agentsConfig.advisorCustomAria")}
                            className="ext-input"
                            style={{ fontFamily: "var(--font-mono)" }}
                          />
                        )}
                      </div>
                    </div>
                    <div className="agents-adv-flag-row">
                      <div className="roles-row-info">
                        <span className="roles-row-title" style={{ fontSize: 12 }}>{t("agentsConfig.prewalkFlagLabel")}</span>
                        <p className="roles-row-desc">{t("agentsConfig.prewalkFlagDesc")}</p>
                      </div>
                      <div className="agents-adv-flag-controls">
                        <ThemedSelect
                          aria-label={t("agentsConfig.prewalkFlagLabel")}
                          value={prewalkMode}
                          onChange={(val) => setPrewalkMode(val as TriFlagMode)}
                          style={{ ...compactSelectStyle, width: "100%" }}
                          options={[
                            { value: "default", label: t("agentsConfig.flagDefault") },
                            { value: "true", label: t("agentsConfig.flagEnabled") },
                            { value: "false", label: t("agentsConfig.flagDisabled") },
                            { value: "custom", label: t("agentsConfig.flagCustom") },
                          ]}
                        />
                        {prewalkMode === "custom" && (
                          <input
                            value={prewalkCustom}
                            onChange={(e) => setPrewalkCustom(e.target.value)}
                            placeholder="@smol"
                            aria-label={t("agentsConfig.prewalkCustomAria")}
                            className="ext-input"
                            style={{ fontFamily: "var(--font-mono)" }}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                </details>

                <label className="ext-field">
                  <div className="agents-field-head">
                    <span className="ext-field-label">{t("agentsConfig.systemPrompt")}</span>
                    <span className="agents-prompt-meta">
                      {t("agentsConfig.promptStats", { lines: promptLines, chars: body.length })}
                    </span>
                  </div>
                  <textarea
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder={t("agentsConfig.systemPromptPlaceholder")}
                    rows={6}
                    className="ext-textarea agents-prompt-textarea"
                  />
                </label>

                <div className="agents-actions-row">
                  <button
                    className="agent-config-action ext-btn ext-btn--primary ui-focus-ring"
                    type="button"
                    onClick={() => void save()}
                    disabled={saving || workspaceCheckPending || activeProjectUnavailable}
                    title={workspaceCheckPending ? t("agentsConfig.loadingAgents") : activeProjectUnavailable ? t("agentsConfig.workspaceUnavailableWarning") : creating ? t("agentsConfig.create") : isBundledActive ? t("agentsConfig.saveCopy") : t("agentsConfig.save")}
                  >
                    <Check size={13} aria-hidden="true" />{" "}
                    {creating
                      ? t("agentsConfig.create")
                      : isBundledActive
                        ? t("agentsConfig.saveCopy")
                        : t("agentsConfig.save")}
                  </button>
                  {creating ? (
                    <button
                      className="agent-config-action ext-btn ui-focus-ring"
                      type="button"
                      onClick={cancelCreate}
                      disabled={saving}
                    >
                      {t("agentsConfig.cancel")}
                    </button>
                  ) : (
                    <>
                      {active && (
                        <button
                          className="agent-config-action ext-btn ui-focus-ring"
                          type="button"
                          onClick={() => fillForm(active)}
                          disabled={saving}
                        >
                          {t("agentsConfig.reset")}
                        </button>
                      )}
                      <button
                        className="agent-config-action ext-btn ext-btn--danger ui-focus-ring"
                        type="button"
                        onClick={() => setDeleteDialogOpen(true)}
                        disabled={saving || isBundledActive || activeProjectUnavailable}
                        title={isBundledActive ? t("agentsConfig.templatesNotice") : activeProjectUnavailable ? t("agentsConfig.workspaceUnavailableWarning") : t("agentsConfig.remove")}
                      >
                        <Trash2 size={13} aria-hidden="true" /> {t("agentsConfig.remove")}
                      </button>
                    </>
                  )}
                </div>

                {message && (
                  <SettingsStatusStrip
                    tone={message.toLowerCase().includes("fail") || message.toLowerCase().includes("error") ? "danger" : "info"}
                    action={(
                      <button
                        type="button"
                        className="ext-btn ext-btn--sm"
                        onClick={() => setMessage(null)}
                        aria-label={t("toast.dismiss")}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    )}
                  >
                    {message}
                  </SettingsStatusStrip>
                )}

                <p className="agents-footnote">{t("agentsConfig.atomicNotice")}</p>
              </div>
            </>
          ) : (
            <div className="agents-empty">
              <Bot size={22} aria-hidden="true" style={{ color: "var(--text-dim)" }} />
              <div style={{ fontSize: 12.5 }}>{loading ? t("agentsConfig.loadingAgents") : filtered.length ? t("agentsConfig.selectAgentToEdit") : t("agentsConfig.noAgentsYet")}</div>
              <div className="agents-empty-sub">{t("agentsConfig.templatesNotice")}</div>
              <button
                className="agent-config-action ext-btn ext-btn--primary ui-focus-ring"
                type="button"
                onClick={startCreate}
                disabled={workspaceCheckPending}
                title={workspaceCheckPending ? t("agentsConfig.loadingAgents") : t("agentsConfig.newAgent")}
              >
                <Plus size={13} aria-hidden="true" /> {t("agentsConfig.newAgent")}
              </button>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        title={active ? t("agentsConfig.removeConfirmTitle", { name: active.name }) : ""}
        description={active ? t("agentsConfig.removeConfirmBody", { name: active.name }) : ""}
        confirmLabel={t("agentsConfig.remove")}
        cancelLabel={t("agentsConfig.cancel")}
        danger
        onConfirm={() => void confirmRemove()}
      />
    </div>
  );
}
