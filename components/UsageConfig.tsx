"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, RefreshCw, Search, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { ThemedSelect } from "@/components/ui/primitives";
import { formatCurrency, formatTokens } from "@/lib/usage-chart-helpers";
import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { computeTimeRangeBounds } from "@/lib/usage-aggregate";
import { deviceUsageReport } from "@/lib/usage-device";
import type {
  HostUsageSummary,
  UsageBreakdownView,
  UsageGranularity,
  UsageMetricView,
  UsageReport,
  UsageTimeRange,
} from "@/lib/usage-types";
import {
  SettingsPageHeader,
  SettingsSegmented,
  SettingsStatusStrip,
} from "./settings/SettingsPrimitives";
import { UsageChart, type UsageChartMode } from "./settings/UsageChart";

/** How long after a report with a host still syncing the next one is fetched. */
const HOST_SYNC_POLL_MS = 2000;
const VISIBLE_ROWS_LIMIT = 25;

export function UsageConfig() {
  const { t, locale } = useI18n();

  const [timeRange, setTimeRange] = useState<UsageTimeRange>("30d");
  const [granularity, setGranularity] = useState<UsageGranularity>("daily");
  const [metricView, setMetricView] = useState<UsageMetricView>(() => isEmbeddedCore() ? "tokens" : "cost");
  const [chartMode, setChartMode] = useState<UsageChartMode>("bars");
  const [breakdownView, setBreakdownView] = useState<UsageBreakdownView>("model");
  const [highlightedProvider, setHighlightedProvider] = useState<string | null>(null);
  const [breakdownQuery, setBreakdownQuery] = useState("");
  const [showAllRows, setShowAllRows] = useState(false);

  const [report, setReport] = useState<UsageReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const requestRef = useRef<AbortController | null>(null);
  // Per-component SWR cache keeps range/granularity switching instant without leaking across mounts.
  const reportCacheRef = useRef<Map<string, UsageReport>>(new Map());
  const apiGranularity: "daily" | "monthly" = granularity === "monthly" ? "monthly" : "daily";
  const cacheKey = `${timeRange}|${apiGranularity}`;

  const fetchUsage = useCallback(
    // `poll` refetches behind the page: no spinner, and an earlier failure stays up until an answer arrives.
    async (mode: "load" | "refresh" | "poll" = "load") => {
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      const { signal } = controller;

      const cached = mode === "load" ? reportCacheRef.current.get(cacheKey) : undefined;
      if (cached) {
        setReport(cached);
        setLoading(false);
        setError(null);
      } else if (mode === "refresh") {
        reportCacheRef.current.delete(cacheKey);
        setRefreshing(true);
      } else if (mode === "load") {
        setLoading(true);
      }
      if (mode !== "poll") setError(null);

      try {
        const params = new URLSearchParams({
          range: timeRange,
          granularity: apiGranularity,
        });
        if (mode === "refresh") params.set("refresh", "true");
        const bounds = isEmbeddedCore() ? computeTimeRangeBounds(timeRange) : null;
        if (bounds) {
          params.set("from", String(bounds.startMs));
          params.set("to", String(bounds.endMs));
        }

        const res = await fetch(`/api/usage?${params.toString()}`, { signal });
        if (!res.ok) {
          throw new Error(`Failed to fetch usage: ${res.statusText}`);
        }
        const body = await res.json();
        if (signal.aborted) return;
        const data: UsageReport = bounds ? deviceUsageReport(body, timeRange, apiGranularity, bounds) : body;
        reportCacheRef.current.set(cacheKey, data);
        setReport(data);
        setError(null);
      } catch (err) {
        if (signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!signal.aborted && mode !== "poll") {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [timeRange, apiGranularity, cacheKey],
  );

  useEffect(() => {
    void fetchUsage("load");
    return () => {
      requestRef.current?.abort();
    };
  }, [fetchUsage]);

  // The server answers after 10 s at most and lets slower hosts finish behind the report.
  const hostsSyncing = report?.hostBreakdown?.some((host) => host.state === "syncing") ?? false;
  useEffect(() => {
    if (!hostsSyncing || loading || refreshing) return;
    let cancelled = false;
    let timer: number | undefined;
    const poll = () => {
      timer = window.setTimeout(async () => {
        await fetchUsage("poll");
        if (!cancelled) poll();
      }, HOST_SYNC_POLL_MS);
    };
    poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hostsSyncing, loading, refreshing, fetchUsage]);

  const points = useMemo(() => {
    if (!report) return [];
    const label = new Intl.DateTimeFormat(locale, report.granularity === "monthly"
      ? { month: "short", year: "numeric" }
      : { month: "short", day: "numeric" });
    return report.timeSeries.map((point) => ({ ...point, label: label.format(point.timestamp) }));
  }, [report, locale]);
  const dateRangeSubtitle = points.length > 1
    ? `${points[0].label} – ${points[points.length - 1].label}`
    : points[0]?.label;

  const providers = useMemo(() => {
    if (!report) return [];
    const { totalTokens } = report.summary;
    if (metricView === "cost" || !totalTokens) return report.providers;
    return report.providers.map((p) => ({ ...p, share: p.tokens * 100 / totalTokens }))
      .sort((a, b) => b.tokens - a.tokens);
  }, [report, metricView]);
  const providerColorMap = useMemo(
    () => new Map(providers.map((p) => [p.provider, p.color])),
    [providers],
  );

  const activeHighlightedProvider = useMemo(
    () => (highlightedProvider && providers.some((p) => p.provider === highlightedProvider) ? highlightedProvider : null),
    [highlightedProvider, providers],
  );

  const summary = report?.summary;
  const hostBreakdown = useMemo(() => report?.hostBreakdown ?? [], [report]);
  const showHosts = hostBreakdown.length > 1;
  const view: UsageBreakdownView = breakdownView === "host" && !showHosts ? "model" : breakdownView;
  const scanInfo = report?.scanInfo;

  const modelBreakdown = useMemo(() => report?.modelBreakdown ?? [], [report]);
  const dayBreakdown = useMemo(() => {
    const label = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
    return report?.dayBreakdown.map((d) => ({ ...d, label: label.format(new Date(`${d.date}T00:00:00`)) })) ?? [];
  }, [report, locale]);
  const projectBreakdown = useMemo(() => report?.projectBreakdown ?? [], [report]);

  const normalizedQuery = breakdownQuery.trim().toLowerCase();

  const filteredModels = useMemo(() => {
    return modelBreakdown.filter((m) => {
      if (activeHighlightedProvider && m.provider !== activeHighlightedProvider) return false;
      if (!normalizedQuery) return true;
      return `${m.model} ${m.provider}`.toLowerCase().includes(normalizedQuery);
    });
  }, [modelBreakdown, activeHighlightedProvider, normalizedQuery]);

  const filteredDays = useMemo(() => {
    if (!normalizedQuery) return dayBreakdown;
    return dayBreakdown.filter((d) => `${d.label} ${d.date}`.toLowerCase().includes(normalizedQuery));
  }, [dayBreakdown, normalizedQuery]);

  const filteredProjects = useMemo(() => {
    if (!normalizedQuery) return projectBreakdown;
    return projectBreakdown.filter((p) =>
      `${p.projectName} ${p.project} ${p.hostLabel}`.toLowerCase().includes(normalizedQuery),
    );
  }, [projectBreakdown, normalizedQuery]);

  const filteredHosts = useMemo(() => {
    if (!normalizedQuery) return hostBreakdown;
    return hostBreakdown.filter((h) => `${h.label} ${h.hostId}`.toLowerCase().includes(normalizedQuery));
  }, [hostBreakdown, normalizedQuery]);

  const activeRowCount =
    view === "model"
      ? filteredModels.length
      : view === "day"
        ? filteredDays.length
        : view === "project"
          ? filteredProjects.length
          : filteredHosts.length;

  const totalUnfilteredCount =
    view === "model"
      ? modelBreakdown.length
      : view === "day"
        ? dayBreakdown.length
        : view === "project"
          ? projectBreakdown.length
          : hostBreakdown.length;

  const displayedModels = showAllRows ? filteredModels : filteredModels.slice(0, VISIBLE_ROWS_LIMIT);
  const displayedDays = showAllRows ? filteredDays : filteredDays.slice(0, VISIBLE_ROWS_LIMIT);
  const displayedProjects = showAllRows ? filteredProjects : filteredProjects.slice(0, VISIBLE_ROWS_LIMIT);
  const displayedHosts = showAllRows ? filteredHosts : filteredHosts.slice(0, VISIBLE_ROWS_LIMIT);

  if (loading && !report) {
    return (
      <div className="usage-root" role="status" aria-live="polite" aria-busy="true">
        <div className="usage-skeleton-head">
          <span className="usage-loading-label">{t("usageConfig.loading")}</span>
        </div>
        <div className="skeleton usage-skeleton-hero" />
        <div className="skeleton usage-skeleton-kpis" />
        <div className="skeleton usage-skeleton-table" />
      </div>
    );
  }

  if (error && !report) {
    return (
      <div className="usage-state-panel">
        <AlertCircle size={26} style={{ color: "var(--text-dim)" }} />
        <span style={{ fontSize: 14, fontWeight: 500, color: "var(--text)" }}>{t("usageConfig.error")}</span>
        <span style={{ fontSize: 12, color: "var(--text-dim)" }}>{error}</span>
        <button
          type="button"
          onClick={() => void fetchUsage("refresh")}
          className="system-action-btn ui-focus-ring"
          style={{ marginTop: 6 }}
        >
          <RefreshCw size={13} />
          <span>{t("usageConfig.refresh")}</span>
        </button>
      </div>
    );
  }

  const hostSyncLine = (h: HostUsageSummary): string => {
    if (h.state === "syncing") return t("usageConfig.hostSyncing");
    if (h.state === "unsupported") return t("usageConfig.hostUnsupported");
    if (h.state === "offline" || h.state === "stale") {
      if (h.syncedAt == null) return t("usageConfig.hostNeverSynced");
      const time = new Date(h.syncedAt).toLocaleString();
      return t(h.state === "offline" ? "usageConfig.hostOffline" : "usageConfig.hostSyncFailed", { time });
    }
    return "";
  };

  const breakdownOptions: Array<{ value: UsageBreakdownView; label: string }> = [
    { value: "model", label: t("usageConfig.model").toUpperCase() },
    { value: "day", label: t("usageConfig.day").toUpperCase() },
    { value: "project", label: t("usageConfig.project").toUpperCase() },
  ];
  if (showHosts) {
    breakdownOptions.push({ value: "host", label: t("usageConfig.host").toUpperCase() });
  }

  const cacheHitPercent = Math.max(0, Math.min(100, summary?.cachePercentage ?? 0));
  const savingsMultiplier =
    summary && summary.totalCost > 0
      ? ((summary.cacheSavings || 0) / summary.totalCost).toFixed(1)
      : "0.0";

  return (
    <div className="usage-root">
      {/* 1. Header Bar */}
      <SettingsPageHeader
        title={t("usageConfig.title")}
        subtitle={dateRangeSubtitle || undefined}
        action={(
          <div className="usage-toolbar">
            <SettingsSegmented<UsageGranularity>
              size="sm"
              aria-label={t("usageConfig.title")}
              value={granularity}
              onChange={(next) => {
                setGranularity(next);
                if (next === "projects") {
                  setBreakdownView("project");
                  setShowAllRows(false);
                }
              }}
              options={[
                { value: "daily", label: t("usageConfig.granularityDaily") },
                { value: "monthly", label: t("usageConfig.granularityMonthly") },
                { value: "projects", label: t("usageConfig.granularityProjects") },
              ]}
            />

            <ThemedSelect
              value={timeRange}
              aria-label={t("usageConfig.timeRange")}
              onChange={(nextValue) => {
                setTimeRange(nextValue as UsageTimeRange);
                setShowAllRows(false);
              }}
              style={{
                minHeight: 30,
                padding: "4px 10px",
                fontSize: 12,
                borderRadius: "var(--radius-control)",
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                cursor: "pointer",
              }}
              options={[
                { value: "today", label: t("usageConfig.rangeToday") },
                { value: "7d", label: t("usageConfig.range7d") },
                { value: "30d", label: t("usageConfig.range30d") },
                { value: "90d", label: t("usageConfig.range90d") },
                { value: "month", label: t("usageConfig.rangeMonth") },
                { value: "all", label: t("usageConfig.rangeAll") },
              ]}
            />

            <button
              type="button"
              onClick={() => void fetchUsage("refresh")}
              disabled={refreshing}
              title={t("usageConfig.refresh")}
              aria-label={t("usageConfig.refresh")}
              className="settings-header-btn usage-refresh-btn ui-focus-ring"
            >
              <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} aria-hidden="true" />
            </button>
          </div>
        )}
      />

      {/* Background polling/refresh failure keeps the last report visible above this alert */}
      {error && (
        <div className="usage-error-banner">
          <SettingsStatusStrip tone="danger" icon={<AlertCircle size={14} strokeWidth={1.85} />}>
            {`${t("usageConfig.error")}: ${error}`}
          </SettingsStatusStrip>
        </div>
      )}

      {/* 2. Hero Spend + Interactive Time-Series Chart */}
      <section className="usage-hero-card">
        <div className="usage-hero-head">
          <div className="usage-hero-summary">
            <div className="usage-card-eyebrow">{t(metricView === "tokens" ? "usageConfig.processedTokens" : "usageConfig.rawTokenCost")}</div>
            <div className="usage-hero-figure-row">
              <span className="usage-hero-cost">{metricView === "tokens" ? formatTokens(summary?.totalTokens ?? 0) : formatCurrency(summary?.totalCost ?? 0)}</span>
              {metricView === "cost" && <span className="usage-hero-asterisk">*</span>}
              {metricView === "cost" && (summary?.cacheSavings ?? 0) > 0 && (
                <span className="usage-savings-pill">
                  {t("usageConfig.savedBadge", { amount: formatCurrency(summary?.cacheSavings ?? 0) })}
                </span>
              )}
            </div>
            <div className="usage-card-sub">{metricView === "tokens"
              ? t("usageConfig.perActiveDay", { count: formatTokens(summary?.tokensPerActiveDay ?? 0) })
              : t("usageConfig.billedAtFullRate")}</div>
          </div>

          <div className="usage-chart-controls">
            <SettingsSegmented<UsageMetricView>
              size="sm"
              aria-label={t("usageConfig.monthlyCost")}
              value={metricView}
              onChange={setMetricView}
              options={[
                { value: "cost", label: t("usageConfig.cost").toUpperCase() },
                { value: "tokens", label: t("usageConfig.tokens").toUpperCase() },
              ]}
            />
            <SettingsSegmented<UsageChartMode>
              size="sm"
              aria-label={t("usageConfig.chartModeAria")}
              value={chartMode}
              onChange={setChartMode}
              options={[
                { value: "bars", label: t("usageConfig.chartBars") },
                { value: "trend", label: t("usageConfig.chartTrend") },
              ]}
            />
          </div>
        </div>

        {/* Provider proportion bar & interactive legend chips */}
        <div className="usage-provider-strip">
          <div className="usage-provider-bar">
            {providers.length === 0 ? (
              <div style={{ height: "100%", width: "100%", background: "var(--border)" }} />
            ) : (
              providers.map((p) => {
                const isDimmed = activeHighlightedProvider !== null && activeHighlightedProvider !== p.provider;
                return (
                  <div
                    key={p.provider}
                    title={`${p.name}: ${metricView === "tokens" ? formatTokens(p.tokens) : formatCurrency(p.cost)} (${p.share.toFixed(1)}%)`}
                    style={{
                      height: "100%",
                      width: `${Math.max(p.share, 1.5)}%`,
                      backgroundColor: p.color,
                      opacity: isDimmed ? 0.25 : 1,
                      transition: "width 0.25s ease, opacity 0.15s ease",
                    }}
                  />
                );
              })
            )}
          </div>

          {providers.length > 0 && (
            <div className="usage-provider-chips" role="group" aria-label={t("usageConfig.rawTokenCost")}>
              {providers.map((p) => {
                const isActive = activeHighlightedProvider === p.provider;
                const isDimmed = activeHighlightedProvider !== null && !isActive;
                return (
                  <button
                    key={p.provider}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() =>
                      setHighlightedProvider((curr) => (curr === p.provider ? null : p.provider))
                    }
                    className={`usage-provider-chip ui-focus-ring${isActive ? " is-active" : ""}${isDimmed ? " is-dimmed" : ""}`}
                  >
                    <span className="usage-provider-dot" style={{ backgroundColor: p.color }} />
                    <span className="usage-provider-chip-name">{p.name}</span>
                    <span className="usage-provider-chip-val">
                      {metricView === "cost" ? formatCurrency(p.cost) : formatTokens(p.tokens)}
                    </span>
                    <span className="usage-provider-chip-share">{p.share.toFixed(1)}%</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Crisp 1:1 Responsive Chart */}
        <UsageChart
          points={points}
          providers={providers}
          metricView={metricView}
          chartMode={chartMode}
          highlightedProvider={activeHighlightedProvider}
          costLabel={t("usageConfig.cost")}
          tokensLabel={t("usageConfig.tokens")}
          emptyLabel={t("usageConfig.emptyTitle")}
        />
      </section>

      {/* 3. Unified 5-Metric Hairline Strip */}
      <div className="usage-kpi-strip">
        <div className="usage-kpi-card">
          <div className="usage-kpi-label">{t("usageConfig.processedTokens")}</div>
          <div className="usage-kpi-val">{formatTokens(summary?.totalTokens ?? 0)}</div>
          <div className="usage-kpi-sub">
            {t("usageConfig.perActiveDay", { count: formatTokens(summary?.tokensPerActiveDay ?? 0) })}
          </div>
        </div>

        <div className="usage-kpi-card">
          <div className="usage-kpi-label">{t("usageConfig.cachedInput")}</div>
          <div className="usage-kpi-val">{formatTokens(summary?.cacheReadTokens ?? 0)}</div>
          <div className="usage-kpi-meter" aria-hidden="true">
            <div className="usage-kpi-meter-fill" style={{ width: `${cacheHitPercent}%` }} />
          </div>
          <div className="usage-kpi-sub">
            {t("usageConfig.ofObservedInput", { percent: cacheHitPercent.toFixed(1) })}
          </div>
        </div>

        <div className="usage-kpi-card">
          <div className="usage-kpi-label">{t("usageConfig.uncachedInput")}</div>
          <div className="usage-kpi-val">{formatTokens(summary?.inputTokens ?? 0)}</div>
          <div className="usage-kpi-sub">
            {t("usageConfig.cacheWritesCount", { count: formatTokens(summary?.cacheWriteTokens ?? 0) })}
          </div>
        </div>

        <div className="usage-kpi-card">
          <div className="usage-kpi-label">{t("usageConfig.output")}</div>
          <div className="usage-kpi-val">{formatTokens(summary?.outputTokens ?? 0)}</div>
          <div className="usage-kpi-sub">
            {t("usageConfig.includesReasoning", { count: formatTokens(summary?.reasoningTokens ?? 0) })}
          </div>
        </div>

        <div className="usage-kpi-card">
          <div className="usage-kpi-label">{t("usageConfig.cacheSavings")}</div>
          <div className="usage-kpi-val is-accent">{formatCurrency(summary?.cacheSavings ?? 0)}</div>
          <div className="usage-kpi-sub">
            {t("usageConfig.cacheSavingsSub", { multiplier: savingsMultiplier })}
          </div>
        </div>
      </div>

      {/* 4. Full-Width Breakdown Table */}
      <section className="usage-breakdown-card">
        <div className="usage-card-head">
          <div className="usage-breakdown-title-row">
            <span className="usage-card-title">{t("usageConfig.breakdown")}</span>
            {view === "model" && activeHighlightedProvider && (
              <button
                type="button"
                onClick={() => setHighlightedProvider(null)}
                className="usage-filter-reset-btn ui-focus-ring"
              >
                <span>{t("usageConfig.clearProviderFilter")}</span>
                <X size={11} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="usage-breakdown-actions">
            {(totalUnfilteredCount > 6 || breakdownQuery.length > 0) && (
              <div className="usage-breakdown-search">
                <Search size={12} aria-hidden="true" className="usage-breakdown-search-icon" />
                <input
                  type="text"
                  value={breakdownQuery}
                  onChange={(e) => {
                    setBreakdownQuery(e.target.value);
                    setShowAllRows(false);
                  }}
                  placeholder={t("usageConfig.filterPlaceholder")}
                  aria-label={t("usageConfig.filterPlaceholder")}
                  className="usage-breakdown-search-input ui-focus-ring"
                />
                {breakdownQuery && (
                  <button
                    type="button"
                    aria-label={t("usageConfig.clearProviderFilter")}
                    onClick={() => setBreakdownQuery("")}
                    className="usage-breakdown-search-clear ui-focus-ring"
                  >
                    ×
                  </button>
                )}
              </div>
            )}

            <SettingsSegmented<UsageBreakdownView>
              size="sm"
              aria-label={t("usageConfig.breakdown")}
              value={view}
              onChange={(next) => {
                setBreakdownView(next);
                setShowAllRows(false);
              }}
              options={breakdownOptions}
            />
          </div>
        </div>

        <div className="usage-table-wrap">
          <table className="usage-table">
            <colgroup>
              <col style={{ width: "44%" }} />
              <col style={{ width: "18%" }} />
              <col style={{ width: "18%" }} />
              <col style={{ width: "20%" }} />
            </colgroup>
            <thead>
              <tr>
                <th>
                  {view === "model"
                    ? t("usageConfig.model")
                    : view === "day"
                      ? t("usageConfig.day")
                      : view === "host"
                        ? t("usageConfig.host")
                        : t("usageConfig.project")}
                </th>
                <th className="is-num">{t("usageConfig.cost")}</th>
                <th className="is-num">{t("usageConfig.share")}</th>
                <th className="is-num">{t("usageConfig.tokens")}</th>
              </tr>
            </thead>
            <tbody>
              {view === "model" &&
                (displayedModels.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="usage-table-empty">
                      {t("usageConfig.emptyTitle")}
                    </td>
                  </tr>
                ) : (
                  displayedModels.map((m) => (
                    <tr key={`${m.provider}/${m.model}`}>
                      <td className="usage-table-primary">
                        <div className="usage-table-model-cell">
                          <span
                            className="usage-table-dot"
                            style={{ backgroundColor: providerColorMap.get(m.provider) ?? "var(--accent)" }}
                          />
                          <span title={m.model} className="usage-table-ellipsis">
                            {m.model}
                          </span>
                          <span className="usage-provider-tag">{m.provider}</span>
                        </div>
                      </td>
                      <td className="is-num is-cost">{formatCurrency(m.cost)}</td>
                      <td className="is-num">
                        <div className="usage-share-cell">
                          <span className="usage-share-bar" aria-hidden="true">
                            <span
                              className="usage-share-bar-fill"
                              style={{
                                width: `${Math.min(100, Math.max(0, m.share))}%`,
                                backgroundColor: providerColorMap.get(m.provider) ?? "var(--accent)",
                              }}
                            />
                          </span>
                          <span>{m.share.toFixed(1)}%</span>
                        </div>
                      </td>
                      <td className="is-num">{formatTokens(m.tokens)}</td>
                    </tr>
                  ))
                ))}

              {view === "day" &&
                (displayedDays.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="usage-table-empty">
                      {t("usageConfig.emptyTitle")}
                    </td>
                  </tr>
                ) : (
                  displayedDays.map((d) => (
                    <tr key={d.date}>
                      <td className="usage-table-primary usage-table-ellipsis">{d.label}</td>
                      <td className="is-num is-cost">{formatCurrency(d.cost)}</td>
                      <td className="is-num">
                        <div className="usage-share-cell">
                          <span className="usage-share-bar" aria-hidden="true">
                            <span
                              className="usage-share-bar-fill"
                              style={{ width: `${Math.min(100, Math.max(0, d.share))}%` }}
                            />
                          </span>
                          <span>{d.share.toFixed(1)}%</span>
                        </div>
                      </td>
                      <td className="is-num">{formatTokens(d.tokens)}</td>
                    </tr>
                  ))
                ))}

              {view === "project" &&
                (displayedProjects.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="usage-table-empty">
                      {t("usageConfig.emptyTitle")}
                    </td>
                  </tr>
                ) : (
                  displayedProjects.map((p) => (
                    <tr key={`${p.hostId}:${p.project}`}>
                      <td className="usage-table-primary">
                        <span title={p.project} className="usage-table-ellipsis" style={{ display: "block" }}>
                          {p.projectName}
                          {p.hostId && p.hostId !== "local" ? ` · ${p.hostLabel}` : ""}
                        </span>
                      </td>
                      <td className="is-num is-cost">{formatCurrency(p.cost)}</td>
                      <td className="is-num">
                        <div className="usage-share-cell">
                          <span className="usage-share-bar" aria-hidden="true">
                            <span
                              className="usage-share-bar-fill"
                              style={{ width: `${Math.min(100, Math.max(0, p.share))}%` }}
                            />
                          </span>
                          <span>{p.share.toFixed(1)}%</span>
                        </div>
                      </td>
                      <td className="is-num">{formatTokens(p.tokens)}</td>
                    </tr>
                  ))
                ))}

              {view === "host" &&
                displayedHosts.map((h) => {
                  const syncLine = hostSyncLine(h);
                  return (
                    <tr key={h.hostId}>
                      <td className="usage-table-primary">
                        <div className="usage-table-ellipsis">{h.label || t("hostsConfig.thisMachine")}</div>
                        {syncLine && <div className="usage-table-sub">{syncLine}</div>}
                      </td>
                      <td className="is-num is-cost">{formatCurrency(h.cost)}</td>
                      <td className="is-num">
                        <div className="usage-share-cell">
                          <span className="usage-share-bar" aria-hidden="true">
                            <span
                              className="usage-share-bar-fill"
                              style={{ width: `${Math.min(100, Math.max(0, h.share))}%` }}
                            />
                          </span>
                          <span>{h.share.toFixed(1)}%</span>
                        </div>
                      </td>
                      <td className="is-num">{formatTokens(h.tokens)}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>

        {activeRowCount > VISIBLE_ROWS_LIMIT && (
          <div className="usage-table-footer">
            <button
              type="button"
              onClick={() => setShowAllRows((prev) => !prev)}
              className="usage-table-more-btn ui-focus-ring"
            >
              {showAllRows
                ? t("usageConfig.showFewerRows", { count: VISIBLE_ROWS_LIMIT })
                : t("usageConfig.showAllRows", { count: activeRowCount })}
            </button>
          </div>
        )}
      </section>

      {/* 5. Compact Cost Quality & Scan Metadata Strip */}
      <footer className="usage-meta-strip">
        <div className="usage-quality-inline">
          <span className="usage-quality-title">{t("usageConfig.costQuality")}</span>
          <span className="usage-quality-item">
            <span className="usage-quality-dot is-reported" />
            <span>{t("usageConfig.providerReported")}</span>
            <strong>{(summary?.costQuality.providerReported ?? 0).toFixed(1)}%</strong>
          </span>
          <span className="usage-quality-item">
            <span className="usage-quality-dot is-priced" />
            <span>{t("usageConfig.modelPriced")}</span>
            <strong>{(summary?.costQuality.modelPriced ?? 0).toFixed(1)}%</strong>
          </span>
          <span className="usage-quality-item">
            <span className="usage-quality-dot is-unpriced" />
            <span>{t("usageConfig.unpriced")}</span>
            <strong>{(summary?.costQuality.unpriced ?? 0).toFixed(1)}%</strong>
          </span>
        </div>

        {scanInfo && (
          <div className="usage-scan-footer">
            {t("usageConfig.scanStatus", {
              transcripts: scanInfo.transcriptsScanned.toLocaleString(),
              outside: scanInfo.transcriptsOutsideWindow.toLocaleString(),
              records: scanInfo.usageRecordsCount.toLocaleString(),
              duration: scanInfo.durationSeconds.toFixed(2),
            })}
          </div>
        )}
      </footer>
    </div>
  );
}
