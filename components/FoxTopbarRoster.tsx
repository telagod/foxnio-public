"use client";

import { Users } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { FoxDotVisualState, FoxEmployeeLiveSummary } from "@/lib/fox/types";
import { LivingFoxDot } from "./LivingFoxDot";
import { foxEmployeeAccentStyle, renderFoxEmployeeIcon } from "./FoxTeamPanel";

export interface FoxTopbarRosterProps {
  visualState: FoxDotVisualState;
  hasError?: boolean;
  statusLine: string;
  employees: FoxEmployeeLiveSummary[];
  teamPanelActive?: boolean;
  onSelectPrimary: () => void;
  onMentionEmployee: (employee: FoxEmployeeLiveSummary) => void;
  onOpenTeam: (openHire?: boolean) => void;
}

/**
 * Replaces the repository-style `FOX / <sessionTitle>` topbar breadcrumb with
 * FOX's live AI employee strip: Primary FOX + clickable `@slug` teammates + Hire/Team trigger.
 */
export function FoxTopbarRoster({
  visualState,
  hasError = false,
  statusLine,
  employees,
  teamPanelActive = false,
  onSelectPrimary,
  onMentionEmployee,
  onOpenTeam,
}: FoxTopbarRosterProps) {
  const { t } = useI18n();
  const specialized = employees.filter(
    (emp) => emp.enabled && emp.id !== "fox-coordinator",
  );

  return (
    <div
      className="fox-topbar-roster"
      role="toolbar"
      aria-label={t("fox.topbar.roleStripLabel")}
      data-testid="fox-topbar-roster"
    >
      <button
        type="button"
        className="fox-topbar-chip is-primary ui-focus-ring"
        data-testid="fox-topbar-primary-chip"
        title={`${t("fox.primaryTitle")} · ${statusLine}`}
        onClick={onSelectPrimary}
      >
        <LivingFoxDot state={visualState} size={15} hasError={hasError} />
        <span>{t("fox.primaryTitle")}</span>
      </button>

      {specialized.map((emp) => {
        const slug = emp.persona.slug;
        const activeOrRunning = emp.runningWorkersCount > 0 || emp.activeWorkersCount > 0;
        return (
          <button
            key={emp.id}
            type="button"
            className="fox-topbar-chip ui-focus-ring"
            style={foxEmployeeAccentStyle(emp.persona.accentToken)}
            data-testid={`fox-topbar-emp-${slug}`}
            title={`${emp.name} · ${emp.role} — ${t("fox.topbar.roleAssignHint", { slug })}`}
            onClick={() => onMentionEmployee(emp)}
          >
            {renderFoxEmployeeIcon(emp.persona.avatarVariant, 12)}
            <span>@{slug}</span>
            {activeOrRunning && <span className="fox-topbar-chip-dot" aria-hidden="true" />}
            {emp.unreadInboxCount > 0 && (
              <span className="fox-topbar-chip-badge">{emp.unreadInboxCount}</span>
            )}
          </button>
        );
      })}

      <button
        type="button"
        className={`fox-topbar-hire-btn ui-focus-ring${teamPanelActive ? " active" : ""}`}
        data-testid="fox-topbar-hire-btn"
        aria-pressed={teamPanelActive}
        title={t("fox.team.hireButton")}
        onClick={() => onOpenTeam(false)}
      >
        <Users size={12} strokeWidth={2} aria-hidden="true" />
        <span>
          {specialized.length === 0
            ? t("fox.topbar.autoHireReady")
            : t("fox.topbar.manageTeam", { count: specialized.length })}
        </span>
      </button>
    </div>
  );
}
