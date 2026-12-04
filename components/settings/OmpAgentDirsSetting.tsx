"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeftRight, FolderSync, HardDrive, RefreshCw, RotateCcw } from "lucide-react";
import { Alert } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/lib/i18n";
import type { OmpAgentDirCandidate, OmpAgentDiscoverySnapshot, OmpAgentMergeResult } from "@/lib/omp/agent-discovery";
import { publishSessionsChanged } from "@/lib/session-change-bus";
import { SettingsGroup } from "./SettingsPrimitives";

interface DesktopBridgeWindow {
  __FOXNIO_APP__?: {
    isDesktop?: boolean;
    activeServer?: { isLocal?: boolean } | null;
  };
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

function reloadWindow(): void {
  try {
    window.location.reload();
  } catch {
    // Ignore reload errors in non-browser/DOM test environments.
  }
}

export function OmpAgentDirsSetting({ onSessionsMerged }: { onSessionsMerged?: () => void }) {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<OmpAgentDiscoverySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mergingPath, setMergingPath] = useState<string | null>(null);
  const [switchingPath, setSwitchingPath] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/omp-agent-dirs");
      const data = (await res.json().catch(() => null)) as (OmpAgentDiscoverySnapshot & { error?: string }) | null;
      if (!res.ok || !data || !Array.isArray(data.candidates)) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const sourceLabel = (source: OmpAgentDirCandidate["source"]): string => {
    switch (source) {
      case "default":
        return t("ompAgentDirs.sourceDefault");
      case "xdg":
        return t("ompAgentDirs.sourceXdg");
      case "profile":
        return t("ompAgentDirs.sourceProfile");
      case "systemd":
        return t("ompAgentDirs.sourceSystemd");
      default:
        return t("ompAgentDirs.sourceSibling");
    }
  };

  const bridge = typeof window !== "undefined" ? (window as DesktopBridgeWindow).__FOXNIO_APP__ : undefined;
  const canSwitchDesktop = Boolean(
    snapshot?.desktopManaged
    || (bridge?.isDesktop && bridge?.activeServer?.isLocal),
  );

  const handleMerge = async (sourceDir: string) => {
    if (mergingPath || switchingPath) return;
    setMergingPath(sourceDir);
    try {
      const res = await fetch("/api/omp-agent-dirs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "merge", sourceDir }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        result?: OmpAgentMergeResult;
        snapshot?: OmpAgentDiscoverySnapshot;
      } | null;
      if (!res.ok || !data?.ok || !data.result) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
      } else {
        await loadSnapshot();
      }
      publishSessionsChanged([]);
      onSessionsMerged?.();
      toast.success(
        t("ompAgentDirs.mergeSuccess", {
          sessions: data.result.sessionsCopied + data.result.sessionsUpdated,
          blobs: data.result.blobsCopied,
          projects: data.result.projectsAdded,
        }),
      );
    } catch (err) {
      toast.error(t("ompAgentDirs.mergeFailed"), err instanceof Error ? err.message : String(err));
    } finally {
      setMergingPath(null);
    }
  };

  const handleSwitch = async (agentDir: string | null) => {
    if (mergingPath || switchingPath) return;
    const busyKey = agentDir ?? "__default__";
    setSwitchingPath(busyKey);
    try {
      const res = await fetch("/_foxnio/api/local/agent-dir", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentDir }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      reloadWindow();
    } catch (err) {
      toast.error(t("ompAgentDirs.switchFailed"), err instanceof Error ? err.message : String(err));
      setSwitchingPath(null);
    }
  };

  const activeCandidate = snapshot?.candidates.find((c) => c.isActive) ?? null;
  const otherCandidates = snapshot?.candidates.filter((c) => !c.isActive) ?? [];

  return (
    <SettingsGroup
      title={t("ompAgentDirs.title")}
      description={t("ompAgentDirs.description")}
      searchId="omp-agent-dirs"
      testId="omp-agent-dirs-setting"
      action={(
        <button
          type="button"
          onClick={() => void loadSnapshot()}
          disabled={loading || Boolean(mergingPath) || Boolean(switchingPath)}
          aria-label={t("ompAgentDirs.refresh")}
          className="settings-header-btn ui-focus-ring"
        >
          <RefreshCw size={13} aria-hidden="true" />
          <span>{t("ompAgentDirs.refresh")}</span>
        </button>
      )}
    >
      {error && (
        <div className="system-service-alert">
          <Alert variant="error" description={error} onDismiss={() => setError(null)} />
        </div>
      )}

      {snapshot && (
        <>
          <div className="app-conn-row" data-testid="omp-agent-active-row">
            <div className="app-conn-info">
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <HardDrive size={14} aria-hidden="true" style={{ color: "var(--accent)", flexShrink: 0 }} />
                <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)" }}>
                  {t("ompAgentDirs.activeLabel")}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    padding: "1px 7px",
                    borderRadius: 999,
                    background: "color-mix(in srgb, var(--accent) 16%, transparent)",
                    color: "var(--accent)",
                    fontWeight: 600,
                  }}
                >
                  {activeCandidate?.isDefault ? t("ompAgentDirs.defaultBadge") : t("ompAgentDirs.activeBadge")}
                </span>
              </div>
              <code style={{ fontSize: 11.5, color: "var(--text-muted)", wordBreak: "break-all" }}>
                {snapshot.activeDir}
              </code>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 11.5, color: "var(--text-dim)" }}>
                <span>{t("ompAgentDirs.sessionsCount", { count: activeCandidate?.sessionCount ?? 0 })}</span>
                <span>·</span>
                <span>{activeCandidate?.isDefault ? t("ompAgentDirs.syncedWithCli") : t("ompAgentDirs.customDirBadge")}</span>
              </div>
            </div>

            {canSwitchDesktop && snapshot.activeDir !== snapshot.defaultDir && (
              <button
                type="button"
                disabled={Boolean(switchingPath) || Boolean(mergingPath)}
                onClick={() => void handleSwitch(null)}
                className="system-action-btn ui-focus-ring"
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>
                  {switchingPath === "__default__"
                    ? t("ompAgentDirs.switching")
                    : t("ompAgentDirs.resetDefaultAction")}
                </span>
              </button>
            )}
          </div>

          <div
            style={{
              borderTop: "1px solid var(--border)",
              padding: "12px 16px 4px",
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--text-muted)",
            }}
          >
            {t("ompAgentDirs.otherDirsTitle")}
          </div>

          {otherCandidates.length === 0 ? (
            <div style={{ padding: "8px 16px 14px", fontSize: 12, color: "var(--text-dim)" }}>
              {t("ompAgentDirs.noOtherDirs")}
            </div>
          ) : (
            otherCandidates.map((candidate) => {
              const isMerging = mergingPath === candidate.path;
              const isSwitching = switchingPath === candidate.path;
              return (
                <div
                  key={candidate.path}
                  className="app-conn-row"
                  data-testid={`omp-agent-candidate-${candidate.label}`}
                  style={{ borderTop: "1px solid color-mix(in srgb, var(--border) 60%, transparent)" }}
                >
                  <div className="app-conn-info">
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)" }}>
                        {candidate.label}
                      </span>
                      <span
                        style={{
                          fontSize: 10.5,
                          padding: "1px 6px",
                          borderRadius: 4,
                          background: "var(--bg-subtle)",
                          color: "var(--text-muted)",
                          fontWeight: 500,
                        }}
                      >
                        {sourceLabel(candidate.source)}
                      </span>
                      {candidate.missingSessionCount > 0 && (
                        <span
                          data-testid={`omp-agent-unimported-${candidate.label}`}
                          style={{
                            fontSize: 10.5,
                            padding: "1px 7px",
                            borderRadius: 999,
                            background: "color-mix(in srgb, var(--status-warning) 16%, transparent)",
                            color: "var(--status-warning)",
                            fontWeight: 600,
                          }}
                        >
                          {t("ompAgentDirs.unimportedCount", { count: candidate.missingSessionCount })}
                        </span>
                      )}
                    </div>
                    <code style={{ fontSize: 11.5, color: "var(--text-muted)", wordBreak: "break-all" }}>
                      {candidate.path}
                    </code>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 11.5, color: "var(--text-dim)" }}>
                      <span>{t("ompAgentDirs.sessionsCount", { count: candidate.sessionCount })}</span>
                      {candidate.latestSessionAt && (
                        <>
                          <span>·</span>
                          <span>{t("ompAgentDirs.lastActive", { time: formatDateTime(candidate.latestSessionAt) })}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      disabled={Boolean(mergingPath) || Boolean(switchingPath)}
                      onClick={() => void handleMerge(candidate.path)}
                      className={`system-action-btn${candidate.missingSessionCount > 0 ? " system-action-btn--primary" : ""} ui-focus-ring`}
                    >
                      <FolderSync size={13} aria-hidden="true" />
                      <span>{isMerging ? t("ompAgentDirs.merging") : t("ompAgentDirs.mergeAction")}</span>
                    </button>
                    {canSwitchDesktop && (
                      <button
                        type="button"
                        disabled={Boolean(mergingPath) || Boolean(switchingPath)}
                        onClick={() => void handleSwitch(candidate.path)}
                        className="system-action-btn system-action-btn--ghost ui-focus-ring"
                      >
                        <ArrowLeftRight size={13} aria-hidden="true" />
                        <span>{isSwitching ? t("ompAgentDirs.switching") : t("ompAgentDirs.switchAction")}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </>
      )}
    </SettingsGroup>
  );
}
