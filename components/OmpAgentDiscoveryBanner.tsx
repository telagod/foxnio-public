"use client";

import { useEffect, useState } from "react";
import { FolderSync, X } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/lib/i18n";
import type { OmpAgentDiscoverySnapshot, OmpAgentMergeResult } from "@/lib/omp/agent-discovery";
import { publishSessionsChanged } from "@/lib/session-change-bus";

export const OMP_AGENT_DISCOVERY_DISMISSED_KEY = "omp-web:omp-agent-discovery-dismissed";

function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function OmpAgentDiscoveryBanner({
  onMerged,
  onOpenSettings,
}: {
  onMerged: () => void;
  onOpenSettings: () => void;
}) {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<OmpAgentDiscoverySnapshot | null>(null);
  const [dismissedToken, setDismissedToken] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);

  useEffect(() => {
    try {
      setDismissedToken(window.localStorage.getItem(OMP_AGENT_DISCOVERY_DISMISSED_KEY));
    } catch {
      setDismissedToken(null);
    }

    let alive = true;
    fetch("/api/omp-agent-dirs")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: OmpAgentDiscoverySnapshot | null) => {
        if (alive && data && Array.isArray(data.candidates)) {
          setSnapshot(data);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const alt = snapshot?.recommendedAlternate ?? null;
  if (!alt || alt.missingSessionCount <= 0) return null;

  const token = `${alt.path}:${alt.latestSessionAt ?? ""}:${alt.missingSessionCount}`;
  if (dismissedToken === token) return null;

  const dismiss = () => {
    setDismissedToken(token);
    try {
      window.localStorage.setItem(OMP_AGENT_DISCOVERY_DISMISSED_KEY, token);
    } catch {
      // Dismissed in memory only.
    }
  };

  const mergeNow = async () => {
    if (merging) return;
    setMerging(true);
    try {
      const res = await fetch("/api/omp-agent-dirs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "merge", sourceDir: alt.path }),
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
      if (data.snapshot) setSnapshot(data.snapshot);
      else setSnapshot(null);
      publishSessionsChanged([]);
      onMerged();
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
      setMerging(false);
    }
  };

  return (
    <div
      role="status"
      data-testid="omp-agent-discovery-banner"
      style={{
        position: "fixed",
        right: 16,
        bottom: 16,
        zIndex: 300,
        maxWidth: "min(92vw, 440px)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: 10,
          padding: "11px 13px",
          border: "1px solid color-mix(in srgb, var(--accent) 40%, var(--border))",
          borderRadius: "var(--radius-control)",
          background: "var(--bg-elevated, var(--bg))",
          boxShadow: "0 8px 24px rgba(0, 0, 0, 0.28)",
          color: "var(--text)",
          fontSize: 12,
          lineHeight: 1.45,
          overflowWrap: "anywhere",
        }}
      >
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontWeight: 600 }}>
            {t("ompAgentDirs.bannerTitle", { count: alt.missingSessionCount })}
          </div>
          <div style={{ color: "var(--text-muted)", fontSize: 11.5 }}>
            {t("ompAgentDirs.bannerBody", {
              path: alt.path,
              time: alt.latestSessionAt ? formatDateTime(alt.latestSessionAt) : "-",
            })}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 2, flexWrap: "wrap" }}>
            <button
              type="button"
              disabled={merging}
              onClick={() => void mergeNow()}
              className="system-action-btn system-action-btn--primary ui-focus-ring"
            >
              <FolderSync size={13} aria-hidden="true" />
              <span>{merging ? t("ompAgentDirs.merging") : t("ompAgentDirs.bannerMerge")}</span>
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="system-action-btn ui-focus-ring"
            >
              <span>{t("ompAgentDirs.bannerOpenSettings")}</span>
            </button>
          </div>
        </div>
        <button
          type="button"
          className="ui-focus-ring"
          aria-label={t("ompAgentDirs.dismiss")}
          onClick={dismiss}
          style={{
            background: "none",
            border: "none",
            color: "var(--text-muted)",
            cursor: "pointer",
            padding: 2,
            display: "inline-flex",
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
