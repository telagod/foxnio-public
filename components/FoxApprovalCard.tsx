"use client";

import { useState } from "react";
import { AlertTriangle, Check, ShieldAlert, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { FoxApprovalDecision, FoxApprovalRequest } from "@/lib/fox/types";
import { LivingFoxDot } from "./LivingFoxDot";

export interface FoxApprovalCardProps {
  approval: FoxApprovalRequest;
  onDecide: (
    approvalId: string,
    input: {
      decision: FoxApprovalDecision;
      ruleScope?: "mission" | "workspace";
      denyReason?: string;
    },
  ) => Promise<{ ok: boolean; error?: string; conflict?: boolean }> | { ok: boolean; error?: string; conflict?: boolean };
}

/**
 * Non-blocking inline `fox.approval` card (fox-v2-design.md §5.1).
 * Surfaces human intent, reduced canonical target path, and explicit risk hints
 * with Allow once / Always allow / Deny controls, never dumping raw JSON params.
 */
export function FoxApprovalCard({ approval, onDecide }: FoxApprovalCardProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [ruleScope, setRuleScope] = useState<"mission" | "workspace">(
    approval.missionId ? "mission" : "workspace",
  );
  const [denyOpen, setDenyOpen] = useState(false);
  const [denyNote, setDenyNote] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const isPending = approval.status === "pending";
  const showSymlinkAlias = approval.requestedPath.trim() && approval.requestedPath !== approval.canonicalTargetPath;
  const actionLabelKey = `fox.action.${approval.action}`;
  const actionLabel = t(actionLabelKey);

  const submitDecision = async (decision: FoxApprovalDecision, denyReason?: string) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const outcome = await onDecide(approval.id, {
        decision,
        ...(decision === "always_allow" ? { ruleScope } : {}),
        ...(denyReason ? { denyReason } : {}),
      });
      if (!outcome.ok && !outcome.conflict && outcome.error) {
        setActionError(outcome.error);
      } else {
        setDenyOpen(false);
      }
    } finally {
      setBusy(false);
    }
  };

  if (!isPending) {
    const settledLabel = approval.status === "approved_once"
      ? t("fox.approval.settledOnce")
      : approval.status === "approved_rule"
        ? t("fox.approval.settledRule", {
            scope: approval.ruleScopeKind === "mission" ? t("fox.approval.scopeMission") : t("fox.approval.scopeWorkspace"),
          })
        : approval.status === "denied"
          ? t("fox.approval.settledDenied")
          : t("fox.approval.settledExpired");

    return (
      <div
        className={`fox-approval-settled fox-approval-settled-${approval.status}`}
        data-testid={`fox-approval-${approval.id}`}
        data-card-type="fox.approval"
        data-approval-status={approval.status}
      >
        <LivingFoxDot state={approval.status === "denied" || approval.status === "expired" ? "idle" : "done"} size={16} />
        <span className="fox-approval-settled-intent">{approval.intentSummary}</span>
        <span className="fox-approval-settled-status">{settledLabel}</span>
        {approval.denyReason && (
          <span className="fox-approval-settled-reason">{approval.denyReason}</span>
        )}
      </div>
    );
  }

  return (
    <section
      className="fox-approval-card"
      data-testid={`fox-approval-${approval.id}`}
      data-card-type="fox.approval"
      data-approval-status={approval.status}
      aria-label={`${t("fox.approval.title")}: ${approval.intentSummary}`}
    >
      <header className="fox-approval-header">
        <div className="fox-approval-header-left">
          <LivingFoxDot state="attention" size={18} />
          <span className="fox-approval-title">{actionLabel}</span>
          <span className="fox-approval-nonblocking-pill">{t("fox.approval.nonBlocking")}</span>
        </div>
        <span className="fox-approval-host-pill">{approval.hostLabel}</span>
      </header>

      <div className="fox-approval-intent">{approval.intentSummary}</div>

      <div className="fox-approval-meta">
        <span className="fox-approval-meta-label">{t("fox.approval.targetPath")}</span>
        <code className="fox-approval-path" data-testid="fox-approval-canonical-path">
          {approval.canonicalTargetPath}
        </code>
        {showSymlinkAlias && (
          <span className="fox-approval-alias-pill" title={approval.requestedPath}>
            {t("fox.approval.resolvedFromAlias", { path: approval.requestedPath })}
          </span>
        )}
      </div>

      {approval.riskNotes.length > 0 && (
        <ul className="fox-approval-risks">
          {approval.riskNotes.map((note, idx) => (
            <li key={`${idx}-${note}`}>
              <ShieldAlert size={13} strokeWidth={1.9} aria-hidden="true" />
              <span>{note}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="fox-approval-nonsandbox">
        <AlertTriangle size={12} strokeWidth={1.9} aria-hidden="true" />
        <span>{t("fox.approval.nonSandboxNotice")}</span>
      </div>

      {actionError && (
        <div className="fox-approval-error" role="alert" data-testid="fox-approval-error">
          {actionError}
        </div>
      )}

      {approval.missionId && (
        <div className="fox-approval-scope-row">
          <span className="fox-approval-scope-label">{t("fox.approval.alwaysScopeLabel")}</span>
          <div className="fox-approval-scope-toggle" role="group" aria-label={t("fox.approval.alwaysScopeLabel")}>
            <button
              type="button"
              className={`fox-approval-scope-btn ui-focus-ring${ruleScope === "mission" ? " active" : ""}`}
              aria-pressed={ruleScope === "mission"}
              onClick={() => setRuleScope("mission")}
              disabled={busy}
            >
              {t("fox.approval.scopeMission")}
            </button>
            <button
              type="button"
              className={`fox-approval-scope-btn ui-focus-ring${ruleScope === "workspace" ? " active" : ""}`}
              aria-pressed={ruleScope === "workspace"}
              onClick={() => setRuleScope("workspace")}
              disabled={busy}
            >
              {t("fox.approval.scopeWorkspace")}
            </button>
          </div>
        </div>
      )}

      {denyOpen ? (
        <div className="fox-approval-deny-form">
          <input
            type="text"
            className="fox-approval-deny-input ui-focus-ring"
            value={denyNote}
            onChange={(event) => setDenyNote(event.target.value)}
            placeholder={t("fox.approval.denyPlaceholder")}
            aria-label={t("fox.approval.denyPlaceholder")}
            maxLength={500}
            disabled={busy}
          />
          <button
            type="button"
            className="fox-approval-btn fox-approval-btn-deny ui-focus-ring"
            onClick={() => { void submitDecision("deny", denyNote); }}
            disabled={busy}
          >
            <X size={13} strokeWidth={2} aria-hidden="true" />
            <span>{t("fox.approval.confirmDeny")}</span>
          </button>
          <button
            type="button"
            className="fox-approval-btn fox-approval-btn-ghost ui-focus-ring"
            onClick={() => { setDenyOpen(false); setDenyNote(""); }}
            disabled={busy}
          >
            {t("fox.approval.cancel")}
          </button>
        </div>
      ) : (
        <div className="fox-approval-actions">
          <button
            type="button"
            className="fox-approval-btn fox-approval-btn-primary ui-focus-ring"
            onClick={() => { void submitDecision("allow_once"); }}
            disabled={busy}
          >
            <Check size={13} strokeWidth={2} aria-hidden="true" />
            <span>{t("fox.approval.allowOnce")}</span>
          </button>
          <button
            type="button"
            className="fox-approval-btn fox-approval-btn-secondary ui-focus-ring"
            onClick={() => { void submitDecision("always_allow"); }}
            disabled={busy}
          >
            <span>{t("fox.approval.alwaysAllow")}</span>
          </button>
          <button
            type="button"
            className="fox-approval-btn fox-approval-btn-deny ui-focus-ring"
            onClick={() => setDenyOpen(true)}
            disabled={busy}
          >
            <X size={13} strokeWidth={2} aria-hidden="true" />
            <span>{t("fox.approval.deny")}</span>
          </button>
        </div>
      )}
    </section>
  );
}
