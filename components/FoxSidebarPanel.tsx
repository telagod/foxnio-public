"use client";

import { isEmbeddedCore } from "@/lib/foxnio-runtime";
import { ArrowUpRight, Folder, MessageSquare, Plus, SquarePen } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { FoxDotVisualState, FoxEmployeeLiveSummary, FoxWorkerLiveSummary } from "@/lib/fox/types";
import { LivingFoxDot } from "./LivingFoxDot";
import { foxEmployeeAccentStyle, renderFoxEmployeeIcon } from "./FoxTeamPanel";
import { StateDot } from "./SessionSidebar-hovercard";

export interface FoxSidebarThreadSummary {
  id: string;
  name?: string;
  firstMessage?: string;
  modified: string;
  running?: boolean;
}

export interface FoxSidebarPanelProps {
  visualState: FoxDotVisualState;
  hasError?: boolean;
  statusLine: string;
  employees: FoxEmployeeLiveSummary[];
  foxThreads: FoxSidebarThreadSummary[];
  activeThreadId: string | null;
  workers: FoxWorkerLiveSummary[];
  workspaces: Array<{ path: string; name: string }>;
  onNewFoxThread: () => void;
  onSelectFoxThread: (sessionId: string) => void;
  onMentionEmployee: (employee: FoxEmployeeLiveSummary) => void;
  onOpenTeam: (openHire?: boolean) => void;
  onInspectWorker: (sessionId: string) => void;
  onSelectWorkspace: (path: string) => void;
}

function shortAgeLabel(iso: string, locale: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (mins < 1) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "minute");
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/**
 * Specialized Left Sidebar for Primary FOX: replaces the directory/folder tree
 * with FOX AI employees, FOX conversation threads, active project runs, and quick workspace switches.
 */
export function FoxSidebarPanel({
  visualState,
  hasError = false,
  statusLine,
  employees,
  foxThreads,
  activeThreadId,
  workers,
  workspaces,
  onNewFoxThread,
  onSelectFoxThread,
  onMentionEmployee,
  onOpenTeam,
  onInspectWorker,
  onSelectWorkspace,
}: FoxSidebarPanelProps) {
  const { t, locale } = useI18n();
  const specialized = employees.filter(
    (emp) => emp.enabled && emp.id !== "fox-coordinator",
  );

  return (
    <div className="fox-sidebar-panel" data-testid="fox-sidebar-panel">
      <div className="fox-sidebar-hero">
        <div className="fox-sidebar-hero-top">
          <LivingFoxDot state={visualState} size={22} hasError={hasError} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="fox-sidebar-hero-title">{t("fox.primaryTitle")}</div>
            <div className="fox-sidebar-hero-status">{statusLine}</div>
          </div>
        </div>
        <button
          type="button"
          className="fox-sidebar-new-chat-btn ui-focus-ring"
          data-testid="fox-sidebar-new-chat"
          onClick={onNewFoxThread}
        >
          <SquarePen size={13} strokeWidth={1.9} aria-hidden="true" />
          <span>{t("fox.sidebar.newChat")}</span>
        </button>
      </div>

      {!isEmbeddedCore() && (
        <div className="fox-sidebar-section">
          <div className="fox-sidebar-section-head">
            <span className="fox-sidebar-section-title">{t("fox.sidebar.teamSection")}</span>
            <button
              type="button"
              className="fox-sidebar-inline-action ui-focus-ring"
              data-testid="fox-sidebar-hire-btn"
              onClick={() => onOpenTeam(true)}
            >
              <Plus size={11} aria-hidden="true" />
              <span>{t("fox.topbar.hireShort")}</span>
            </button>
          </div>
          {specialized.length === 0 ? (
            <div className="fox-wb-muted">{t("fox.sidebar.teamEmpty")}</div>
          ) : (
            <ul className="fox-sidebar-list">
              {specialized.map((emp) => {
                const slug = emp.persona.slug;
                return (
                  <li key={emp.id}>
                    <button
                      type="button"
                      className="fox-sidebar-row-btn ui-focus-ring"
                      style={foxEmployeeAccentStyle(emp.persona.accentToken)}
                      data-testid={`fox-sidebar-emp-${slug}`}
                      title={`${emp.name} · ${emp.role}`}
                      onClick={() => onMentionEmployee(emp)}
                    >
                      <span className="fox-sidebar-row-main">
                        {renderFoxEmployeeIcon(emp.persona.avatarVariant, 13)}
                        <span className="fox-sidebar-row-label">{emp.name}</span>
                        <span className="fox-emp-slug-badge">@{slug}</span>
                      </span>
                      {emp.runningWorkersCount > 0 ? (
                        <span className="fox-topbar-chip-dot" aria-hidden="true" />
                      ) : emp.unreadInboxCount > 0 ? (
                        <span className="fox-topbar-chip-badge">{emp.unreadInboxCount}</span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* Section 2: FOX Conversations */}
      <div className="fox-sidebar-section">
        <div className="fox-sidebar-section-head">
          <span className="fox-sidebar-section-title">{t("fox.sidebar.threadsSection")}</span>
        </div>
        {foxThreads.length === 0 ? (
          <div className="fox-wb-muted">{t("fox.sidebar.threadsEmpty")}</div>
        ) : (
          <ul className="fox-sidebar-list">
            {foxThreads.slice(0, 14).map((thread) => {
              const title = thread.name?.trim() || thread.firstMessage?.trim().slice(0, 42) || thread.id.slice(0, 8);
              const isSelected = activeThreadId === thread.id;
              return (
                <li key={thread.id}>
                  <button
                    type="button"
                    className={`fox-sidebar-row-btn ui-focus-ring${isSelected ? " active" : ""}`}
                    data-testid={`fox-sidebar-thread-${thread.id}`}
                    onClick={() => onSelectFoxThread(thread.id)}
                  >
                    <span className="fox-sidebar-row-main">
                      {thread.running ? (
                        <StateDot state="ongoing" size={8} />
                      ) : (
                        <MessageSquare size={12} strokeWidth={1.8} aria-hidden="true" />
                      )}
                      <span className="fox-sidebar-row-label">{title}</span>
                    </span>
                    <span className="fox-sidebar-row-meta">
                      {shortAgeLabel(thread.modified, locale)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Section 3: Active Project Runs */}
      {workers.length > 0 && (
        <div className="fox-sidebar-section">
          <div className="fox-sidebar-section-head">
            <span className="fox-sidebar-section-title">{t("fox.sidebar.dispatchesSection")}</span>
          </div>
          <ul className="fox-sidebar-list">
            {workers.slice(0, 8).map((w) => {
              const dotState = w.awaitingInput
                ? "warning"
                : w.errored
                  ? "error"
                  : w.running
                    ? "ongoing"
                    : "done";
              return (
                <li key={w.sessionId}>
                  <button
                    type="button"
                    className="fox-sidebar-row-btn ui-focus-ring"
                    data-testid={`fox-sidebar-worker-${w.sessionId}`}
                    onClick={() => onInspectWorker(w.sessionId)}
                  >
                    <span className="fox-sidebar-row-main">
                      <StateDot state={dotState} size={8} />
                      <span className="fox-sidebar-row-label">{w.projectName ?? w.name}</span>
                      {w.employeeSlug && (
                        <span className="fox-emp-slug-badge">@{w.employeeSlug}</span>
                      )}
                    </span>
                    <ArrowUpRight size={11} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Section 4: Quick Switch Out to Any Workspace */}
      {workspaces.length > 0 && (
        <div className="fox-sidebar-section">
          <div className="fox-sidebar-section-head">
            <span className="fox-sidebar-section-title">{t("fox.sidebar.workspacesSection")}</span>
          </div>
          <ul className="fox-sidebar-list">
            {workspaces.slice(0, 10).map((ws) => (
              <li key={ws.path}>
                <button
                  type="button"
                  className="fox-sidebar-row-btn ui-focus-ring"
                  data-testid={`fox-sidebar-ws-${ws.name}`}
                  title={ws.path}
                  onClick={() => onSelectWorkspace(ws.path)}
                >
                  <span className="fox-sidebar-row-main">
                    <Folder size={12} strokeWidth={1.8} aria-hidden="true" />
                    <span className="fox-sidebar-row-label">{ws.name}</span>
                  </span>
                  <ArrowUpRight size={11} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
