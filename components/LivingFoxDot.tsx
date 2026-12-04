"use client";

import type { CSSProperties } from "react";
import type { FoxDotVisualState, FoxPersona } from "@/lib/fox/types";
import { isSafeAccentToken } from "@/lib/fox/presence";

export interface LivingFoxDotProps {
  state: FoxDotVisualState;
  size?: number;
  hasError?: boolean;
  persona?: FoxPersona;
  label?: string;
  className?: string;
}

/**
 * Pure two-layer geometric Living Fox Dot (silhouette + dot eyes) with a 5-state
 * theme-token state machine (fox-v2-design.md §2).
 */
export function LivingFoxDot({
  state,
  size = 20,
  hasError = false,
  persona,
  label,
  className,
}: LivingFoxDotProps) {
  const safeAccent = isSafeAccentToken(persona?.accentToken) ? persona!.accentToken : undefined;
  const style: CSSProperties = {
    width: size,
    height: size,
    ...(safeAccent ? ({ "--fox-dot-accent": `var(${safeAccent})` } as CSSProperties) : {}),
  };

  return (
    <span
      className={className ? `fox-dot ${className}` : "fox-dot"}
      data-testid="living-fox-dot"
      data-fox-state={state}
      data-fox-error={hasError ? "true" : undefined}
      data-fox-persona={persona?.slug || undefined}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={style}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <circle
          cx="12"
          cy="12"
          r="10.6"
          className="fox-dot-ring"
        />
        {state === "working" && (
          <circle
            cx="12"
            cy="12"
            r="10.6"
            className="fox-dot-orbit"
            strokeDasharray="14 52.6018"
            strokeLinecap="round"
          />
        )}
        <g className="fox-dot-head">
          <path
            className="fox-dot-silhouette"
            d="M6.35 11.15L7.15 5.45L10.2 8.65C11.3 8.4 12.7 8.4 13.8 8.65L16.85 5.45L17.65 11.15C18.08 12.18 18.18 13.38 17.78 14.58C17.0 16.88 14.72 18.35 12.0 18.35C9.28 18.35 7.0 16.88 6.22 14.58C5.82 13.38 5.92 12.18 6.35 11.15Z"
          />
          <g className="fox-dot-eyes">
            <circle cx="9.9" cy="13.2" r="1.15" className="fox-dot-eye fox-dot-eye-left" />
            <circle cx="14.1" cy="13.2" r="1.15" className="fox-dot-eye fox-dot-eye-right" />
          </g>
        </g>
        {state === "attention" && (
          <circle
            cx="19.3"
            cy="4.7"
            r="2.45"
            className={hasError ? "fox-dot-status-badge fox-dot-status-error" : "fox-dot-status-badge"}
          />
        )}
        {state === "done" && (
          <g className="fox-dot-done-badge">
            <circle cx="19.1" cy="19.1" r="3.4" className="fox-dot-done-badge-bg" />
            <path
              d="M17.55 19.15L18.65 20.25L20.75 18.05"
              className="fox-dot-done-check"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        )}
      </svg>
    </span>
  );
}
