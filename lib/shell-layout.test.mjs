import assert from "node:assert/strict";
import test from "node:test";
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_RAIL_WIDTH,
  clampRightPanelWidthForViewport,
  clampSidebarWidth,
  computeShellColumns,
} from "./shell-layout.ts";

test("clampSidebarWidth enforces [188, 360] bounds", () => {
  assert.equal(clampSidebarWidth(140), 188);
  assert.equal(clampSidebarWidth(216.4), 216);
  assert.equal(clampSidebarWidth(600), 360);
  assert.equal(clampSidebarWidth(Number.NaN), SIDEBAR_DEFAULT_WIDTH);
});

test("wide desktop (1440px) grants expanded sidebar and 45% default right panel", () => {
  const layout = computeShellColumns({
    viewportWidth: 1440,
    isMobile: false,
    sidebarPreferredOpen: true,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 280,
    rightPanelOpen: true,
    rightPanelMode: "push",
    rightPanelPreferredWidth: null,
  });

  assert.deepEqual(layout, {
    sidebarMode: "rail",
    sidebarCollapsed: false,
    sidebarTrackWidth: 280,
    rightEffectiveMode: "push",
    rightTrackWidth: 648,
    rightDerivedCollapsed: false,
  });
});

test("wide desktop collapsed sidebar shrinks cleanly to 56px rail", () => {
  const layout = computeShellColumns({
    viewportWidth: 1440,
    isMobile: false,
    sidebarPreferredOpen: false,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 320,
    rightPanelOpen: true,
    rightPanelMode: "push",
    rightPanelPreferredWidth: 1200,
  });

  assert.equal(layout.sidebarCollapsed, true);
  assert.equal(layout.sidebarTrackWidth, SIDEBAR_RAIL_WIDTH);
  // 1440 - 56 (rail) - 400 (center min) = 984 available < 1008 (70% cap) -> yields to 984
  assert.equal(layout.rightTrackWidth, 984);

  // On an 1800px viewport (avail = 1344), the 70% cap (1260) bounds preferred width cleanly
  const capped = computeShellColumns({
    viewportWidth: 1800,
    isMobile: false,
    sidebarPreferredOpen: false,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 280,
    rightPanelOpen: true,
    rightPanelMode: "push",
    rightPanelPreferredWidth: 1600,
  });
  assert.equal(capped.rightTrackWidth, clampRightPanelWidthForViewport(1600, 1800));
  assert.equal(capped.rightTrackWidth, 1260);
});

test("medium desktop (<1024px) auto-collapses to 56px rail unless overridden without right panel", () => {
  const autoCollapsed = computeShellColumns({
    viewportWidth: 1000,
    isMobile: false,
    sidebarPreferredOpen: true,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 280,
    rightPanelOpen: false,
    rightPanelMode: "push",
    rightPanelPreferredWidth: null,
  });
  assert.equal(autoCollapsed.sidebarCollapsed, true);
  assert.equal(autoCollapsed.sidebarTrackWidth, 56);

  const manualExpanded = computeShellColumns({
    viewportWidth: 1000,
    isMobile: false,
    sidebarPreferredOpen: true,
    sidebarManualOverride: true,
    sidebarPreferredWidth: 280,
    rightPanelOpen: false,
    rightPanelMode: "push",
    rightPanelPreferredWidth: null,
  });
  assert.equal(manualExpanded.sidebarCollapsed, false);
  assert.equal(manualExpanded.sidebarTrackWidth, 280);

  const openingRightReCollapses = computeShellColumns({
    viewportWidth: 1000,
    isMobile: false,
    sidebarPreferredOpen: true,
    sidebarManualOverride: true,
    sidebarPreferredWidth: 280,
    rightPanelOpen: true,
    rightPanelMode: "push",
    rightPanelPreferredWidth: null,
  });
  assert.equal(openingRightReCollapses.sidebarCollapsed, true);
  assert.equal(openingRightReCollapses.sidebarTrackWidth, 56);
  assert.equal(openingRightReCollapses.rightTrackWidth, 450);

  const compactViewportCapped = computeShellColumns({
    viewportWidth: 720,
    isMobile: false,
    sidebarPreferredOpen: true,
    sidebarManualOverride: true,
    sidebarPreferredWidth: 280,
    rightPanelOpen: false,
    rightPanelMode: "push",
    rightPanelPreferredWidth: null,
  });
  assert.equal(compactViewportCapped.sidebarCollapsed, false);
  assert.equal(compactViewportCapped.sidebarTrackWidth, 202);
});

test("concession chain squeezes right panel down to 300px before derived collapse", () => {
  const squeezed = computeShellColumns({
    viewportWidth: 1050,
    isMobile: false,
    sidebarPreferredOpen: true,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 300,
    rightPanelOpen: true,
    rightPanelMode: "push",
    rightPanelPreferredWidth: 500,
  });
  // Available = 1050 - 300 - 400 = 350px >= 300px -> compressed from 500px to 350px
  assert.equal(squeezed.rightDerivedCollapsed, false);
  assert.equal(squeezed.rightTrackWidth, 350);

  const derivedCollapsed = computeShellColumns({
    viewportWidth: 1030,
    isMobile: false,
    sidebarPreferredOpen: true,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 360,
    rightPanelOpen: true,
    rightPanelMode: "push",
    rightPanelPreferredWidth: 500,
  });
  // Available = 1030 - 360 - 400 = 270px < 300px -> derived collapse
  assert.equal(derivedCollapsed.rightDerivedCollapsed, true);
  assert.equal(derivedCollapsed.rightTrackWidth, 0);

  // Closing / collapsing sidebar at the same width restores the right panel seamlessly
  const restored = computeShellColumns({
    viewportWidth: 1030,
    isMobile: false,
    sidebarPreferredOpen: false,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 360,
    rightPanelOpen: true,
    rightPanelMode: "push",
    rightPanelPreferredWidth: 500,
  });
  assert.equal(restored.rightDerivedCollapsed, false);
  assert.equal(restored.rightTrackWidth, 500);
});

test("narrow desktop (<768px) and explicit fullscreen force fullscreen mode without reserving right track", () => {
  const narrow = computeShellColumns({
    viewportWidth: 740,
    isMobile: false,
    sidebarPreferredOpen: false,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 280,
    rightPanelOpen: true,
    rightPanelMode: "push",
    rightPanelPreferredWidth: 400,
  });
  assert.equal(narrow.rightEffectiveMode, "fullscreen");
  assert.equal(narrow.rightTrackWidth, 0);
  assert.equal(narrow.rightDerivedCollapsed, false);

  const explicitFullscreen = computeShellColumns({
    viewportWidth: 1440,
    isMobile: false,
    sidebarPreferredOpen: true,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 280,
    rightPanelOpen: true,
    rightPanelMode: "fullscreen",
    rightPanelPreferredWidth: 480,
  });
  assert.equal(explicitFullscreen.rightEffectiveMode, "fullscreen");
  assert.equal(explicitFullscreen.rightTrackWidth, 0);
});

test("mobile mode uses drawer and fullscreen overlay with zero grid tracks", () => {
  const mobile = computeShellColumns({
    viewportWidth: 390,
    isMobile: true,
    sidebarPreferredOpen: true,
    sidebarManualOverride: false,
    sidebarPreferredWidth: 280,
    rightPanelOpen: true,
    rightPanelMode: "push",
    rightPanelPreferredWidth: 400,
  });
  assert.deepEqual(mobile, {
    sidebarMode: "drawer",
    sidebarCollapsed: false,
    sidebarTrackWidth: 0,
    rightEffectiveMode: "fullscreen",
    rightTrackWidth: 0,
    rightDerivedCollapsed: false,
  });
});
