"use client";

import { useMemo, useState } from "react";
import { Eye, Pin, RefreshCw, Search } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import {
  buildComposerPickerVirtualRows,
  isVisionModel,
  modelKey,
  SELECTED_RAIL_KEY,
  type ComposerPickerVirtualRow,
} from "@/lib/model-roles-helpers";
import { VirtualList } from "@/components/ui/VirtualList";
import { toast } from "@/components/ui/toast";
import type { ConnectedProvider, RuntimeModelEntry } from "../ModelsConfig-types";
import { ProviderIcon } from "../ModelsConfig-panels";
import { SettingsGroup } from "./SettingsPrimitives";

export interface ComposerModelPickerPanelProps {
  models: RuntimeModelEntry[];
  connectedProviders: ConnectedProvider[];
  runtimeModelsLoading: boolean;
  visibleModelKeys: Set<string> | null;
  activeRoleModelKeys?: Set<string>;
  onToggleModel: (model: RuntimeModelEntry, visible: boolean) => void;
  onToggleProvider: (provider: string, visible: boolean) => void;
  onReplaceVisibleKeys: (next: Set<string> | null) => void;
  onRefresh: () => Promise<void> | void;
  onEnableConnectedProvider: (provider: string) => Promise<void>;
}

/**
 * Native FOXNIO two-pane virtualized composer visibility picker:
 * left provider & pinned-selection rail, right virtualized model list.
 */
export function ComposerModelPickerPanel({
  models,
  connectedProviders,
  runtimeModelsLoading,
  visibleModelKeys,
  activeRoleModelKeys,
  onToggleModel,
  onToggleProvider,
  onReplaceVisibleKeys,
  onRefresh,
  onEnableConnectedProvider,
}: ComposerModelPickerPanelProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState<string | null>(null);
  const [visionOnly, setVisionOnly] = useState(false);

  const totalVisible = useMemo(
    () => models.filter((m) => visibleModelKeys === null || visibleModelKeys.has(modelKey(m))).length,
    [models, visibleModelKeys],
  );

  const {
    rows,
    providerStats,
    matchingCount,
    totalMatching,
    totalSelectedMatching,
    effectiveProviderFilter,
  } = useMemo(
    () =>
      buildComposerPickerVirtualRows({
        models,
        visibleModelKeys,
        query,
        providerFilter,
        visionOnly,
      }),
    [models, visibleModelKeys, query, providerFilter, visionOnly],
  );

  const activeProviderStat =
    effectiveProviderFilter && effectiveProviderFilter !== SELECTED_RAIL_KEY
      ? providerStats.find((stat) => stat.provider === effectiveProviderFilter) ?? null
      : null;

  const providersWithModels = useMemo(() => {
    const set = new Set<string>();
    for (const model of models) set.add(model.provider);
    return set;
  }, [models]);

  const roleKeyCount = activeRoleModelKeys?.size ?? 0;

  const headerAction = (
    <div className="cmp-head-actions">
      <span className="cmp-head-count">
        {t("modelsConfig.modelsVisible", { visible: totalVisible, total: models.length })}
      </span>
      {visibleModelKeys === null ? (
        <>
          {roleKeyCount > 0 && (
            <button
              type="button"
              onClick={() => onReplaceVisibleKeys(new Set(activeRoleModelKeys))}
              className="cmp-ghost-btn ui-focus-ring"
            >
              {t("modelsConfig.keepActiveRoleModels")}
            </button>
          )}
          <button
            type="button"
            onClick={() => onReplaceVisibleKeys(new Set())}
            className="cmp-ghost-btn ui-focus-ring"
          >
            {t("modelsConfig.clearAndPickManually")}
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={() => onReplaceVisibleKeys(null)}
            className="cmp-ghost-btn ui-focus-ring"
          >
            {t("modelsConfig.showAllModels")}
          </button>
          {visibleModelKeys.size > 0 && (
            <button
              type="button"
              onClick={() => onReplaceVisibleKeys(new Set())}
              className="cmp-ghost-btn ui-focus-ring"
            >
              {t("modelsConfig.clearSelection")}
            </button>
          )}
        </>
      )}
      <button
        type="button"
        onClick={() => void onRefresh()}
        disabled={runtimeModelsLoading}
        title={t("modelsConfig.refreshRuntimeModels")}
        aria-label={t("modelsConfig.refreshRuntimeModels")}
        className="cmp-icon-btn ui-focus-ring"
      >
        <RefreshCw size={13} aria-hidden="true" />
      </button>
    </div>
  );

  const renderRow = (row: ComposerPickerVirtualRow) => {
    if (row.type === "pinned-header") {
      return (
        <div className="cmp-pinned-head">
          <div className="cmp-pinned-title">
            <Pin size={11} aria-hidden="true" />
            <span>{t("modelsConfig.pinnedSelectedHeader", { count: row.count })}</span>
          </div>
          <button
            type="button"
            onClick={() => onReplaceVisibleKeys(new Set())}
            className="dsh-link-btn ui-focus-ring"
          >
            {t("modelsConfig.clearSelection")}
          </button>
        </div>
      );
    }

    if (row.type === "provider-header") {
      return (
        <label className="cmp-provider-head">
          <input
            type="checkbox"
            checked={row.allSelected}
            ref={(input) => {
              if (input) input.indeterminate = row.someSelected && !row.allSelected;
            }}
            onChange={(event) => onToggleProvider(row.provider, event.target.checked)}
            aria-label={`Show all ${row.provider} models in composer`}
          />
          <ProviderIcon id={row.provider} size={14} />
          <span className="cmp-provider-name">{row.provider}</span>
          <span className="cmp-provider-count">
            {visibleModelKeys === null ? row.totalCount : `${row.selectedCount}/${row.totalCount}`}
          </span>
        </label>
      );
    }

    const { model, selected, section } = row;
    const vision = isVisionModel(model);

    return (
      <label
        className="cmp-model-row"
        data-selected={selected ? "true" : "false"}
        data-pinned={section === "pinned" ? "true" : "false"}
      >
        <input
          type="checkbox"
          checked={selected}
          onChange={(event) => onToggleModel(model, event.target.checked)}
          aria-label={`Show ${model.provider}/${model.id} in composer`}
        />
        <span className="cmp-model-name">{model.name || model.id}</span>
        {vision && (
          <span className="cmp-vision-icon" title={t("modelsConfig.badgeVision")}>
            <Eye size={12} aria-hidden="true" />
          </span>
        )}
        <code className="cmp-model-id">{model.provider}/{model.id}</code>
      </label>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <SettingsGroup
        title={t("modelsConfig.composerPickerTitle")}
        description={t("modelsConfig.composerPickerDesc")}
        action={headerAction}
      >
        <div className="cmp-workbench">
          <div className="cmp-searchbar">
            <label className="cmp-search-input-wrap">
              <Search size={13} aria-hidden="true" style={{ color: "var(--text-dim)", flexShrink: 0 }} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("modelsConfig.filterModelsPlaceholder")}
                aria-label={t("modelsConfig.filterModelsPlaceholder")}
                style={{ flex: 1, minWidth: 0, background: "none", border: "none", outline: "none", color: "var(--text)", fontSize: 12 }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  style={{ background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer", fontSize: 15, lineHeight: 1, padding: "0 2px" }}
                  aria-label={t("modelsConfig.clearFilter")}
                >
                  ×
                </button>
              )}
            </label>
            <button
              type="button"
              aria-pressed={visionOnly}
              onClick={() => setVisionOnly((v) => !v)}
              className={`cmp-filter-toggle ui-focus-ring${visionOnly ? " is-active" : ""}`}
            >
              <Eye size={12} aria-hidden="true" />
              <span>{t("modelsConfig.visionOnlyFilter")}</span>
            </button>
          </div>

          <div className="cmp-body">
            <div className="cmp-rail" role="group" aria-label={t("modelsConfig.providerFilterLabel")}>
              <button
                type="button"
                aria-pressed={effectiveProviderFilter === SELECTED_RAIL_KEY}
                onClick={() => setProviderFilter(SELECTED_RAIL_KEY)}
                className={`cmp-rail-btn ui-focus-ring${effectiveProviderFilter === SELECTED_RAIL_KEY ? " is-active" : ""}`}
              >
                <Pin size={12} aria-hidden="true" />
                <span className="cmp-rail-label">{t("modelsConfig.selectedNavLabel")}</span>
                <span className="cmp-rail-count">{totalSelectedMatching}</span>
              </button>
              <div className="cmp-rail-sep" aria-hidden="true" />
              <button
                type="button"
                aria-pressed={effectiveProviderFilter === null}
                onClick={() => setProviderFilter(null)}
                className={`cmp-rail-btn ui-focus-ring${effectiveProviderFilter === null ? " is-active" : ""}`}
              >
                <span className="cmp-rail-label">{t("modelsConfig.allProviders")}</span>
                <span className="cmp-rail-count">{totalMatching}</span>
              </button>
              {providerStats.map((stat) => (
                <button
                  key={stat.provider}
                  type="button"
                  aria-pressed={effectiveProviderFilter === stat.provider}
                  onClick={() => setProviderFilter(stat.provider)}
                  className={`cmp-rail-btn ui-focus-ring${effectiveProviderFilter === stat.provider ? " is-active" : ""}`}
                >
                  <ProviderIcon id={stat.provider} size={14} />
                  <span className="cmp-rail-label">{stat.provider}</span>{" "}
                  <span className="cmp-rail-count">
                    {visibleModelKeys === null ? stat.totalCount : `${stat.selectedCount}/${stat.totalCount}`}
                  </span>
                </button>
              ))}
            </div>

            <div className="cmp-pane">
              {activeProviderStat && (
                <label className="cmp-pane-provider-bar">
                  <input
                    type="checkbox"
                    checked={activeProviderStat.totalCount > 0 && activeProviderStat.selectedCount === activeProviderStat.totalCount}
                    ref={(input) => {
                      if (input) {
                        input.indeterminate =
                          activeProviderStat.selectedCount > 0
                          && activeProviderStat.selectedCount < activeProviderStat.totalCount;
                      }
                    }}
                    onChange={(event) => onToggleProvider(activeProviderStat.provider, event.target.checked)}
                    aria-label={`Show all ${activeProviderStat.provider} models in composer`}
                  />
                  <ProviderIcon id={activeProviderStat.provider} size={14} />
                  <span className="cmp-provider-name">{activeProviderStat.provider}</span>
                  <span className="cmp-provider-count">
                    {visibleModelKeys === null
                      ? activeProviderStat.totalCount
                      : `${activeProviderStat.selectedCount}/${activeProviderStat.totalCount}`}
                  </span>
                </label>
              )}

              {runtimeModelsLoading ? (
                <div className="cmp-empty">{t("modelsConfig.loadingRuntimeModels")}</div>
              ) : matchingCount === 0 ? (
                <div className="cmp-empty">
                  {query || visionOnly || effectiveProviderFilter
                    ? t("modelsConfig.noModelsMatch", { query: query || effectiveProviderFilter || t("modelsConfig.visionOnlyFilter") })
                    : t("modelsConfig.noReportedModels")}
                </div>
              ) : (
                <VirtualList
                  items={rows}
                  rowHeight={38}
                  defaultViewportHeight={400}
                  virtualizeThreshold={30}
                  className="cmp-viewport"
                  ariaLabel={t("modelsConfig.composerPickerTitle")}
                  getItemKey={(row) => row.key}
                  renderItem={renderRow}
                />
              )}
            </div>
          </div>
        </div>
      </SettingsGroup>

      {!runtimeModelsLoading && connectedProviders.filter((provider) => !providersWithModels.has(provider.id)).map((provider) => (
        <section key={provider.id} style={{ border: "1px dashed var(--border)", borderRadius: "var(--radius-card)", padding: 14, background: "var(--bg-panel)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--text)", fontSize: 12, fontWeight: 600 }}>
            <ProviderIcon id={provider.id} size={15} />
            {provider.name}
          </div>
          <p style={{ margin: "8px 0 0", color: "var(--text-muted)", fontSize: 12, lineHeight: 1.5 }}>
            {provider.disabled ? t("modelsConfig.connectedDisabledDesc") : t("modelsConfig.connectedNoModelsDesc")}
          </p>
          {provider.disabled && (
            <button
              type="button"
              onClick={() => void onEnableConnectedProvider(provider.id).catch((error) => toast.error(t("modelsConfig.couldNotEnableProvider"), error instanceof Error ? error.message : String(error)))}
              style={{ marginTop: 10, padding: "6px var(--control-padding-inline)", border: "1px solid var(--border)", borderRadius: "var(--radius-control)", background: "var(--bg)", color: "var(--text)", cursor: "pointer", fontSize: "var(--text-sm)" }}
            >
              {t("modelsConfig.enableInOmp")}
            </button>
          )}
        </section>
      ))}
    </div>
  );
}
