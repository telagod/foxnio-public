import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, within } = await import("@testing-library/react/pure.js");
const { AgentsConfig } = await import("./AgentsConfig");
const { SettingsConfig } = await import("./SettingsConfig");
const { SettingsTabs } = await import("./SettingsTabs");

const noop = () => {};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

const modalSettingsProps = {
  activeTab: "general",
  modal: true,
  toolCallsDefaultCollapsed: false, onToolCallsDefaultCollapsedChange: noop,
  hideToolActivity: false, onHideToolActivityChange: noop,
  neverFoldActivity: false, onNeverFoldActivityChange: noop,
  showToolCallsUnfolded: false, onShowToolCallsUnfoldedChange: noop,
  expandThinkingByDefault: false, onExpandThinkingByDefaultChange: noop, onHideThinkingBlockChange: noop,
  providerUsageVisible: true, onProviderUsageVisibleChange: noop,
  scopeNativeSelectAll: false, onScopeNativeSelectAllChange: noop,
  openUrlAutomatically: false, onOpenUrlAutomaticallyChange: noop,
  cwd: null, remoteHost: false, cluster: false, sessionId: null,
  onModelsSaved: noop, onPluginsReloaded: noop,
  appUpdate: null, onRefreshAppUpdate: async () => null,
  onRequestAppUpdate: noop, onSelectTab: noop, onClose: noop,
};

test("SettingsTabs compact vertical mode omits descriptions while preserving accessibility labels", () => {
  const { container } = render(createElement(SettingsTabs, {
    active: "general",
    onSelect: noop,
    layout: "vertical",
    compact: true,
    attentionTabs: { system: "Update available" },
  }));

  try {
    const nav = container.querySelector(".settings-nav");
    assert.ok(nav?.classList.contains("settings-nav-compact"));
    const generalBtn = container.querySelector("#settings-tab-general");
    assert.ok(generalBtn);
    assert.equal(generalBtn.textContent.includes("UI preferences"), false, "compact nav omits subtitle line");
    const sysBtn = container.querySelector("#settings-tab-system");
    assert.match(sysBtn?.getAttribute("aria-label") ?? "", /Update available/);
  } finally {
    cleanup();
  }
});

test("SettingsConfig modal mode renders DSH nav rail, 3-cube Appearance selector, and single-scroller content", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalTheme = document.documentElement.getAttribute("data-theme");
  const originalModeAttr = document.documentElement.getAttribute("data-color-mode");
  const originalSchemeAttr = document.documentElement.getAttribute("data-color-scheme");
  const originalMode = localStorage.getItem("omp-theme-mode");
  const originalScheme = localStorage.getItem("omp-theme-scheme");
  const originalLegacy = localStorage.getItem("omp-theme");

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/api/omp-settings")) return Response.json({ settings: {} });
    if (u.includes("/api/web-settings")) return Response.json({});
    if (u.includes("/api/notification-prefs")) return Response.json({});
    return Response.json({});
  };

  t.after(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    for (const [attr, val] of [
      ["data-theme", originalTheme],
      ["data-color-mode", originalModeAttr],
      ["data-color-scheme", originalSchemeAttr],
    ]) {
      if (val === null) document.documentElement.removeAttribute(attr);
      else document.documentElement.setAttribute(attr, val);
    }
    for (const [key, val] of [
      ["omp-theme-mode", originalMode],
      ["omp-theme-scheme", originalScheme],
      ["omp-theme", originalLegacy],
    ]) {
      if (val === null) localStorage.removeItem(key);
      else localStorage.setItem(key, val);
    }
  });

  const { container } = render(createElement(SettingsConfig, modalSettingsProps));
  await settle();

  assert.ok(container.querySelector(".settings-modal-view"), "renders modal view class");
  assert.ok(container.querySelector(".settings-nav-rail"), "renders DSH nav rail");
  assert.ok(container.querySelector(".settings-main-col"), "renders DSH main column");
  assert.ok(container.querySelector(".settings-content .settings-panel-inner"), "keeps single-scroller DOM hierarchy");

  const cubesGroup = within(container).getByRole("group", { name: "Appearance" });
  const lightBtn = within(cubesGroup).getByRole("button", { name: "Light" });
  const darkBtn = within(cubesGroup).getByRole("button", { name: "Dark" });
  const systemBtn = within(cubesGroup).getByRole("button", { name: "System" });

  await act(async () => { fireEvent.click(lightBtn); });
  assert.equal(lightBtn.getAttribute("aria-pressed"), "true");
  assert.equal(localStorage.getItem("omp-theme-mode"), "light");

  await act(async () => { fireEvent.click(darkBtn); });
  assert.equal(darkBtn.getAttribute("aria-pressed"), "true");
  assert.equal(localStorage.getItem("omp-theme-mode"), "dark");

  await act(async () => { fireEvent.click(systemBtn); });
  assert.equal(systemBtn.getAttribute("aria-pressed"), "true");
  assert.equal(localStorage.getItem("omp-theme-mode"), "system");

  const schemeGroup = within(container).getByRole("group", { name: "Color palette / Theme" });
  const schemeButtons = within(schemeGroup).getAllByRole("button");
  assert.equal(schemeButtons.length, 4, "renders 4 curated color scheme cards");
  const warmCard = within(schemeGroup).getByRole("button", { name: /Warm Paper/ });
  await act(async () => { fireEvent.click(warmCard); });
  assert.equal(warmCard.getAttribute("aria-pressed"), "true");
  assert.equal(localStorage.getItem("omp-theme-scheme"), "warm");
});

test("SettingsTabs horizontal compact mode renders pill tabs without visible descriptions while keeping aria-label and title", () => {
  const { container } = render(createElement(SettingsTabs, {
    active: "general",
    onSelect: noop,
    layout: "horizontal",
    compact: true,
    attentionTabs: { system: "Update available" },
  }));

  try {
    const nav = container.querySelector(".settings-nav-horizontal");
    assert.ok(nav?.classList.contains("is-compact"), "horizontal nav carries is-compact");
    const generalBtn = container.querySelector("#settings-tab-general");
    assert.ok(generalBtn?.classList.contains("settings-nav-pill"));
    assert.ok(generalBtn?.classList.contains("is-compact"));
    assert.equal(generalBtn.querySelector(".settings-nav-pill-desc"), null, "compact horizontal pill omits description line");
    assert.match(generalBtn.getAttribute("aria-label") ?? "", /UI preferences/);
    const sysBtn = container.querySelector("#settings-tab-system");
    assert.match(sysBtn?.getAttribute("title") ?? "", /Update available/);
  } finally {
    cleanup();
  }
});

test("mobile settings drill into a group and Back clears search, returns to categories, then closes", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalMatchMedia = window.matchMedia;

  window.matchMedia = (query) => ({
    matches: query.includes("max-width: 640px"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/api/omp-settings")) return Response.json({ settings: {} });
    if (u.includes("/api/web-settings")) return Response.json({});
    if (u.includes("/api/notification-prefs")) return Response.json({});
    return Response.json({});
  };

  t.after(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    window.matchMedia = originalMatchMedia;
  });

  const back = { current: null };
  let closed = 0;
  const { container } = render(createElement(SettingsConfig, {
    ...modalSettingsProps, clearSearchRef: back, onClose: () => { closed++; },
  }));
  await settle();
  const list = () => container.querySelector(".settings-mobile-list");
  const search = () => container.querySelector(".settings-mobile-search input");
  assert.equal(list().querySelectorAll(".settings-nav-group").length, 3);
  assert.equal(container.querySelector(".settings-close-btn"), null);
  fireEvent.change(search(), { target: { value: "theme" } });
  assert.equal(list(), null);
  act(() => { assert.equal(back.current(), true); });
  assert.equal(search().value, "");
  fireEvent.click(within(list()).getByRole("button", { name: /Interface & Behavior/ }));
  await settle();
  assert.ok(container.querySelector("#settings-panel-general"));
  assert.equal(list(), null);
  act(() => { assert.equal(back.current(), true); });
  assert.ok(list());
  assert.equal(closed, 0);
  fireEvent.click(container.querySelector(".settings-mobile-header button"));
  assert.equal(closed, 1);
});

test("AgentsConfig renders responsive master-detail and form grid classes", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    agents: [
      {
        name: "reviewer",
        description: "Reviews code",
        model: ["@slow"],
        tools: ["read", "grep"],
        source: "bundled",
        scope: "bundled",
        filePath: "/tmp/omp-web-bundled-agents/reviewer.md",
        valid: true,
        enabled: true,
        body: "Review carefully.",
      },
    ],
  });

  t.after(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  const { container } = render(createElement(AgentsConfig, { cwd: "/work/repo" }));
  await settle();

  assert.ok(container.querySelector(".agents-master-detail"), "renders responsive agents master-detail container");
  assert.ok(container.querySelector(".agents-list-card"), "renders responsive agents list card");
  assert.equal(container.querySelectorAll(".agents-form-grid").length, 2, "renders responsive 2-row form grid sections");
});
