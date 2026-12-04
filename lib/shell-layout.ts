export const SIDEBAR_RAIL_WIDTH = 56;
export const SIDEBAR_MIN_WIDTH = 188;
export const SIDEBAR_MAX_WIDTH = 360;
export const SIDEBAR_DEFAULT_WIDTH = 216;

export const SIDEBAR_AUTO_COLLAPSE_WIDTH = 1024;
export const MOBILE_BREAKPOINT = 640;
export const TABLET_BREAKPOINT = 768;

export const CENTER_MIN_WIDTH = 400;

export const RIGHT_PANEL_MIN_WIDTH = 300;
export const RIGHT_PANEL_MAX_WIDTH = 900;
export const RIGHT_PANEL_DEFAULT_RATIO = 0.45;
export const RIGHT_PANEL_MAX_RATIO = 0.7;

export type RightPanelMode = "push" | "fullscreen";

export interface ShellLayoutInput {
  viewportWidth: number;
  isMobile: boolean;
  sidebarPreferredOpen: boolean;
  sidebarManualOverride: boolean;
  sidebarPreferredWidth: number;
  rightPanelOpen: boolean;
  rightPanelMode: RightPanelMode;
  rightPanelPreferredWidth: number | null;
}

export interface ShellColumnsLayout {
  sidebarMode: "drawer" | "rail";
  sidebarCollapsed: boolean;
  sidebarTrackWidth: number;
  rightEffectiveMode: RightPanelMode;
  rightTrackWidth: number;
  rightDerivedCollapsed: boolean;
}

/** Clamp a sidebar width into the deterministic [188, 360] range. */
export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
}

/** Clamp a persisted right-panel width without viewport knowledge. */
export function clampRightPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return RIGHT_PANEL_MIN_WIDTH;
  return Math.min(RIGHT_PANEL_MAX_WIDTH, Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(width)));
}

/** Clamp a right-panel width against [300, 70% of viewport] for live desktop push layout. */
export function clampRightPanelWidthForViewport(width: number, viewportWidth: number): number {
  const safeViewport = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280;
  const maxWidth = Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(safeViewport * RIGHT_PANEL_MAX_RATIO));
  const target = Number.isFinite(width) ? Math.round(width) : Math.round(safeViewport * RIGHT_PANEL_DEFAULT_RATIO);
  return Math.min(maxWidth, Math.max(RIGHT_PANEL_MIN_WIDTH, target));
}

/**
 * Pure three-column shell concession solver:
 * - Mobile uses modal drawer + fullscreen overlay (0px tracks).
 * - <1024px auto-collapses the sidebar to the 56px rail unless manually overridden while the right panel is closed.
 * - Push right panel takes desired width (default 45%), yields down to 300px, then derives a non-destructive collapse.
 */
export function computeShellColumns(input: ShellLayoutInput): ShellColumnsLayout {
  const {
    viewportWidth,
    isMobile,
    sidebarPreferredOpen,
    sidebarManualOverride,
    sidebarPreferredWidth,
    rightPanelOpen,
    rightPanelMode,
    rightPanelPreferredWidth,
  } = input;

  if (isMobile) {
    return {
      sidebarMode: "drawer",
      sidebarCollapsed: !sidebarPreferredOpen,
      sidebarTrackWidth: 0,
      rightEffectiveMode: "fullscreen",
      rightTrackWidth: 0,
      rightDerivedCollapsed: false,
    };
  }

  const belowAutoCollapse = viewportWidth < SIDEBAR_AUTO_COLLAPSE_WIDTH;
  const sidebarCollapsed = belowAutoCollapse
    ? !(sidebarManualOverride && !rightPanelOpen)
    : !sidebarPreferredOpen;
  const clampedPreferred = clampSidebarWidth(sidebarPreferredWidth);
  const maxNarrowSidebar = Math.max(SIDEBAR_MIN_WIDTH, Math.round(viewportWidth * 0.28));
  const sidebarTrackWidth = sidebarCollapsed
    ? SIDEBAR_RAIL_WIDTH
    : belowAutoCollapse
      ? Math.min(clampedPreferred, maxNarrowSidebar)
      : clampedPreferred;

  if (!rightPanelOpen) {
    return {
      sidebarMode: "rail",
      sidebarCollapsed,
      sidebarTrackWidth,
      rightEffectiveMode: "push",
      rightTrackWidth: 0,
      rightDerivedCollapsed: false,
    };
  }

  if (rightPanelMode === "fullscreen" || viewportWidth < TABLET_BREAKPOINT) {
    return {
      sidebarMode: "rail",
      sidebarCollapsed,
      sidebarTrackWidth,
      rightEffectiveMode: "fullscreen",
      rightTrackWidth: 0,
      rightDerivedCollapsed: false,
    };
  }

  const rawDesired = rightPanelPreferredWidth ?? Math.round(viewportWidth * RIGHT_PANEL_DEFAULT_RATIO);
  const desired = clampRightPanelWidthForViewport(rawDesired, viewportWidth);
  const available = Math.floor(viewportWidth - sidebarTrackWidth - CENTER_MIN_WIDTH);

  if (available >= desired) {
    return {
      sidebarMode: "rail",
      sidebarCollapsed,
      sidebarTrackWidth,
      rightEffectiveMode: "push",
      rightTrackWidth: desired,
      rightDerivedCollapsed: false,
    };
  }

  if (available >= RIGHT_PANEL_MIN_WIDTH) {
    return {
      sidebarMode: "rail",
      sidebarCollapsed,
      sidebarTrackWidth,
      rightEffectiveMode: "push",
      rightTrackWidth: available,
      rightDerivedCollapsed: false,
    };
  }

  return {
    sidebarMode: "rail",
    sidebarCollapsed,
    sidebarTrackWidth,
    rightEffectiveMode: "push",
    rightTrackWidth: 0,
    rightDerivedCollapsed: true,
  };
}
