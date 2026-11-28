"use client";

import { ArrowRight } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { FoxWorkerLiveSummary } from "@/lib/fox/types";
import { StateDot } from "./SessionSidebar-hovercard";

export interface FoxFleetStripProps {
  workers: readonly FoxWorkerLiveSummary[];
  onInspectWorker: (worker: FoxWorkerLiveSummary) => void;
}

/**
 * Compact inline Worker Fleet strip (`fox.fleet`, fox-v2-design.md §5.3).
 * Clicking any worker chip opens `fox-live` in the right panel without leaving
 * the FOX Mission thread.
 */
export function FoxFleetStrip({ workers, onInspectWorker }: FoxFleetStripProps) {
  const { t } = useI18n();
  if (workers.length === 0) return null;

  let running = 0;
  let waiting = 0;
  let errored = 0;
  let done = 0;
  for (const w of workers) {
    if (w.awaitingInput) waiting += 1;
    else if (w.errored) errored += 1;
    else if (w.running) running += 1;
    else done += 1;
  }

  return (
    <div
      className="fox-fleet-strip"
      data-testid="fox-fleet-strip"
      data-card-type="fox.fleet"
      aria-label={t("fox.fleet.ariaLabel")}
    >
      <div className="fox-fleet-summary">
        <span className="fox-fleet-title">{t("fox.fleet.title")}</span>
        <span className="fox-fleet-counts">
          {t("fox.fleet.counts", { running, waiting: waiting + errored, done })}
        </span>
      </div>
      <div className="fox-fleet-chips">
        {workers.map((worker) => {
          const dotState = worker.awaitingInput
            ? "warning"
            : worker.errored
              ? "error"
              : worker.running
                ? "ongoing"
                : "done";

          return (
            <button
              key={worker.sessionId}
              type="button"
              className="fox-fleet-chip ui-focus-ring"
              data-testid={`fox-fleet-worker-${worker.sessionId}`}
              onClick={() => onInspectWorker(worker)}
              title={`${worker.name} · ${worker.hostLabel}`}
            >
              <StateDot state={dotState} size={11} />
              <span className="fox-fleet-chip-name">{worker.name}</span>
              <span className="fox-fleet-chip-host">{worker.hostLabel}</span>
              <ArrowRight size={11} strokeWidth={2} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
