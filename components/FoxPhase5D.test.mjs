import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import React from "react";

const { act, cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");

const { SettingsTabs, SETTINGS_CATEGORIES } = await import("./SettingsTabs.tsx");
const { SettingsConfig } = await import("./SettingsConfig.tsx");
const { FoxSettingsConfig } = await import("./FoxSettingsConfig.tsx");

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

function makeFoxSnapshot(overrides = {}) {
  return {
    rules: [
      {
        id: "r-lock-1",
        label: "Lock prod repo",
        effect: "read_only_lock",
        actions: [],
        scope: { kind: "workspace", hostId: "local", canonicalRoot: "/srv/prod" },
        enabled: true,
        source: "settings",
        createdAt: 1000,
      },
    ],
    routines: [
      {
        id: "routine-morning-digest",
        template: "morning_digest",
        name: "Morning & Return Digest",
        instruction: "Summarize deliverables and pending asks read-only.",
        enabled: true,
        tier: "tier1_readonly",
        trigger: { kind: "on_return", minAwayMinutes: 60 },
        createdAt: 1000,
        updatedAt: 1000,
      },
    ],
    attention: {
      dailyProactiveCap: 3,
      transientRetryCap: 3,
      quietHours: { enabled: false, start: "22:00", end: "08:00" },
      quietHoursNeverBlockMissions: true,
    },
    roster: {
      multiPersonaEnabled: false,
      profiles: [
        {
          id: "fox-coordinator",
          name: "Primary FOX",
          role: "Cross-workspace engineering coordinator",
          persona: { slug: "fox", accentToken: "--accent", avatarVariant: "fox" },
          defaultReadOnly: true,
          enabled: true,
        },
        {
          id: "fox-reviewer",
          name: "Code Reviewer",
          role: "Diff audit & evidence review",
          persona: { slug: "reviewer", accentToken: "--status-success", avatarVariant: "shield" },
          defaultReadOnly: true,
          enabled: false,
        },
      ],
    },
    proactiveUsageToday: {
      dateKey: "2026-11-29",
      sentCount: 1,
      suppressedQuietCount: 0,
      suppressedBudgetCount: 0,
      transientRetriesUsed: 0,
    },
    activeAuthorizedMissionsCount: 2,
    ...overrides,
  };
}

test("SettingsTabs includes FOX category tab and SettingsConfig renders SettingsPanel-FOX in modal layout", async () => {
  assert.ok(SETTINGS_CATEGORIES.some((cat) => cat.id === "fox"));

  let selected = null;
  const tabsView = render(
    React.createElement(SettingsTabs, {
      active: "fox",
      onSelect: (tab) => { selected = tab; },
      layout: "vertical",
      compact: true,
    }),
  );
  const foxTabBtn = tabsView.container.querySelector("#settings-tab-fox");
  assert.ok(foxTabBtn);
  assert.equal(foxTabBtn.getAttribute("aria-selected"), "true");
  fireEvent.click(tabsView.container.querySelector("#settings-tab-general"));
  assert.equal(selected, "general");
  cleanup();

  globalThis.fetch = async (url) => {
    if (String(url).includes("/api/fox/settings")) return Response.json(makeFoxSnapshot());
    return Response.json({});
  };

  const noop = () => {};
  const configView = render(
    React.createElement(SettingsConfig, {
      activeTab: "fox",
      modal: true,
      toolCallsDefaultCollapsed: false,
      onToolCallsDefaultCollapsedChange: noop,
      hideToolActivity: false,
      onHideToolActivityChange: noop,
      neverFoldActivity: false,
      onNeverFoldActivityChange: noop,
      showToolCallsUnfolded: false,
      onShowToolCallsUnfoldedChange: noop,
      expandThinkingByDefault: false,
      onExpandThinkingByDefaultChange: noop,
      onHideThinkingBlockChange: noop,
      providerUsageVisible: true,
      onProviderUsageVisibleChange: noop,
      scopeNativeSelectAll: false,
      onScopeNativeSelectAllChange: noop,
      openUrlAutomatically: false,
      onOpenUrlAutomaticallyChange: noop,
      cwd: "/srv/prod",
      remoteHost: false,
      cluster: false,
      sessionId: null,
      onModelsSaved: noop,
      onPluginsReloaded: noop,
      appUpdate: null,
      onRefreshAppUpdate: async () => null,
      onRequestAppUpdate: noop,
      onSelectTab: noop,
      onClose: noop,
    }),
  );

  await waitFor(() => assert.ok(configView.getByTestId("fox-settings-root")));
  assert.ok(configView.container.querySelector("#settings-panel-fox"));
  assert.ok(configView.getByTestId("fox-quiet-hours-guarantee"));
});

test("FoxSettingsConfig manages Custom Rules, Tier 1 Routines, Quiet Hours non-blocking guarantee, and v2.5 Roster", async () => {
  let state = makeFoxSnapshot();
  const requests = [];

  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    requests.push({ path, method, body });

    if (path === "/api/fox/settings" && method === "GET") {
      return Response.json(state);
    }
    if (path === "/api/fox/settings" && method === "PATCH") {
      if (body?.attention?.quietHours) {
        state = {
          ...state,
          attention: {
            ...state.attention,
            quietHours: { ...state.attention.quietHours, ...body.attention.quietHours },
          },
        };
      }
      if (body?.roster) {
        state = {
          ...state,
          roster: {
            ...state.roster,
            ...(typeof body.roster.multiPersonaEnabled === "boolean"
              ? { multiPersonaEnabled: body.roster.multiPersonaEnabled }
              : {}),
            profiles: state.roster.profiles.map((p) =>
              body.roster.toggleProfile && p.id === body.roster.toggleProfile.id
                ? { ...p, enabled: body.roster.toggleProfile.enabled }
                : p,
            ),
          },
        };
      }
      return Response.json(state);
    }
    if (path === "/api/fox/rules" && method === "POST") {
      const created = {
        id: "r-new",
        label: body.label,
        effect: body.effect,
        actions: body.actions,
        scope: body.scope,
        enabled: true,
        source: "settings",
        createdAt: 2000,
      };
      state = { ...state, rules: [...state.rules, created] };
      return Response.json({ rule: created }, { status: 201 });
    }
    if (path === "/api/fox/routines" && method === "POST" && body?.action === "run") {
      const summary = "All clear across 1 online host(s).";
      state = {
        ...state,
        routines: state.routines.map((r) =>
          r.id === body.id ? { ...r, lastRunAt: 3000, lastRunStatus: "ok", lastRunSummary: summary } : r,
        ),
      };
      return Response.json({ routine: state.routines[0], result: { status: "ok", summary }, settings: state });
    }
    return Response.json({});
  };

  const view = render(React.createElement(FoxSettingsConfig, { cwd: "/srv/app" }));
  await waitFor(() => assert.ok(view.getByTestId("fox-settings-root")));

  // Guarantee callout explicitly notes 2 active authorized Missions remain unaffected
  assert.ok(view.getByTestId("fox-quiet-hours-guarantee").textContent?.includes("(2 active)"));

  // Create new read_only_lock rule via inline form
  fireEvent.click(view.getByTestId("fox-add-rule-toggle"));
  fireEvent.change(view.getByLabelText(translate("fox.settings.ruleLabelPlaceholder")), {
    target: { value: "Protect staging workspace" },
  });
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-save-rule-btn"));
  });
  await waitFor(() => assert.ok(view.getByTestId("fox-rule-row-r-new")));

  // Run Tier 1 routine manually
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-routine-run-routine-morning-digest"));
  });
  await waitFor(() =>
    assert.ok(
      view.getByTestId("fox-routine-summary-routine-morning-digest").textContent?.includes("All clear across 1 online host(s)"),
    ),
  );

  // Enable Quiet Hours + Multi-role Roster
  await act(async () => {
    fireEvent.click(view.container.querySelector("#fox-quiet-hours-toggle"));
  });
  await act(async () => {
    fireEvent.click(view.container.querySelector("#fox-roster-multi-toggle"));
  });

  assert.ok(
    requests.some((r) => r.path === "/api/fox/settings" && r.method === "PATCH" && r.body?.attention?.quietHours?.enabled === true),
  );
  assert.ok(
    requests.some((r) => r.path === "/api/fox/settings" && r.method === "PATCH" && r.body?.roster?.multiPersonaEnabled === true),
  );
});
