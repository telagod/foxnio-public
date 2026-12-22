import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import React from "react";

const { act, cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react/pure.js");
const userEvent = (await import("@testing-library/user-event")).default;
const { translate } = await import("@/lib/i18n");

const { SettingsTabs, SETTINGS_CATEGORIES } = await import("./SettingsTabs.tsx");
const { SettingsConfig } = await import("./SettingsConfig.tsx");
const { FoxSettingsConfig } = await import("./FoxSettingsConfig.tsx");
const { OmpMemoryExplorer } = await import("./settings/OmpMemoryExplorer.tsx");
const { SettingsHighlightContext } = await import("./settings/SettingsPrimitives.tsx");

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
  assert.ok(configView.getByTestId("fox-settings-tabs"));
  assert.ok(configView.getByTestId("fox-settings-memory"));
});

test("FoxSettingsConfig manages Routines, Quiet Hours, Custom Rules, and Multi-role Roster across sub-tabs", async () => {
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

  // Switch to Automation tab (Routines & Quiet Hours)
  fireEvent.click(view.getByTestId("fox-tab-automation"));
  await waitFor(() => assert.ok(view.getByTestId("fox-quiet-hours-guarantee")));
  assert.ok(view.getByTestId("fox-quiet-hours-guarantee").textContent?.includes("(2 active)"));

  // Run Tier 1 routine manually
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-routine-run-routine-morning-digest"));
  });
  await waitFor(() =>
    assert.ok(
      view.getByTestId("fox-routine-summary-routine-morning-digest").textContent?.includes("All clear across 1 online host(s)"),
    ),
  );

  // Enable Quiet Hours
  await act(async () => {
    fireEvent.click(view.container.querySelector("#fox-quiet-hours-toggle"));
  });

  // Switch to Safety & Roles tab (Custom Rules & Roster)
  fireEvent.click(view.getByTestId("fox-tab-safety"));
  await waitFor(() => assert.ok(view.getByTestId("fox-settings-rules")));

  // Create new read_only_lock rule via inline form
  fireEvent.click(view.getByTestId("fox-add-rule-toggle"));
  fireEvent.change(view.getByLabelText(translate("fox.settings.ruleLabelPlaceholder")), {
    target: { value: "Protect staging workspace" },
  });
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-save-rule-btn"));
  });
  await waitFor(() => assert.ok(view.getByTestId("fox-rule-row-r-new")));

  // Roster profile list is collapsed while multiPersonaEnabled === false, then expands on toggle
  assert.equal(view.queryByTestId("fox-roster-profile-fox-coordinator") === null, true);
  await act(async () => {
    fireEvent.click(view.container.querySelector("#fox-roster-multi-toggle"));
  });
  await waitFor(() => assert.ok(view.getByTestId("fox-roster-profile-fox-coordinator")));

  assert.ok(
    requests.some((r) => r.path === "/api/fox/settings" && r.method === "PATCH" && r.body?.attention?.quietHours?.enabled === true),
  );
  assert.ok(
    requests.some((r) => r.path === "/api/fox/settings" && r.method === "PATCH" && r.body?.roster?.multiPersonaEnabled === true),
  );
});

test("FoxSettingsConfig embeds OmpMemoryExplorer supporting load, filter, search, migrate, add, edit, and delete", async () => {
  let entries = [
    {
      id: "mem-1",
      bank: "default",
      sourceTable: "working_memory",
      content: "Keep responses concise.",
      memoryType: "instruction",
      scope: "global",
      importance: 0.9,
      source: "foxnio-ui",
      timestamp: "2026-12-03T10:00:00Z",
      createdAt: "2026-12-03T10:00:00Z",
      recallCount: 0,
    },
    {
      id: "mem-2",
      bank: "foxnio-abc12345",
      sourceTable: "episodic_memory",
      content: "Tauri Linux deb built cleanly.",
      memoryType: "summary",
      scope: "project",
      importance: 0.7,
      source: "omp",
      timestamp: "2026-12-03T09:00:00Z",
      createdAt: "2026-12-03T09:00:00Z",
      recallCount: 1,
    },
    {
      id: "mem-old",
      bank: "default",
      sourceTable: "working_memory",
      content: "Superseded noisy entry",
      memoryType: "episode",
      scope: "global",
      importance: 0.2,
      source: "coding-agent-transcript",
      timestamp: "2026-12-02T09:00:00Z",
      createdAt: "2026-12-02T09:00:00Z",
      recallCount: 0,
      supersededBy: "fox-batch:prev:noise",
    },
  ];
  let legacyPending = 1;
  let distillRuntime = {
    configuredJudge: "",
    judgeModel: "lmn/windsurf/swe-2-1:low",
    judgeMode: "fast-llm-batch",
    synthesizerModel: "lmn/windsurf/swe-2-1:medium",
    availableSystemOneJudges: ["commandcode/typesafe/jev"],
    recommendedSystemOneJudge: "commandcode/typesafe/jev",
  };
  let distillJobs = [];
  const requests = [];

  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    requests.push({ path, method, body });

    if (path === "/api/fox/settings" && method === "GET") {
      return Response.json(makeFoxSnapshot());
    }
    if (path === "/api/omp-memory/distill" && method === "GET") {
      return Response.json({
        activeJob: null,
        recentJobs: distillJobs,
        runtime: distillRuntime,
      });
    }
    if (path === "/api/omp-memory/distill" && method === "POST") {
      if (body?.action === "use_systemone_judge") {
        distillRuntime = {
          ...distillRuntime,
          configuredJudge: body.modelSelector,
          judgeModel: body.modelSelector,
          judgeMode: "jev-systemone",
          recommendedSystemOneJudge: null,
        };
        return Response.json({ runtime: distillRuntime });
      }
      if (body?.action === "start") {
        const completed = {
          id: "distill-job-1",
          focus: body.focus || "all",
          status: "completed",
          stage: "done",
          progress: { stage1Done: 3, stage1Total: 3, stage2Done: 2, stage2Total: 2 },
          timings: { totalMs: 1850 },
          runtime: distillRuntime,
          usage: {
            stage1: { calls: 10, inputTokens: 12000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.005 },
            stage2: { calls: 2, inputTokens: 4000, outputTokens: 800, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.036 },
            totalCalls: 12,
            totalInputTokens: 16000,
            totalOutputTokens: 1000,
            totalCacheReadTokens: 0,
            totalCacheWriteTokens: 0,
            totalCostUsd: 0.041,
            costKnown: true,
          },
          proposals: [
            {
              id: "prop-1",
              kind: "skill",
              status: "pending",
              title: "Skill: desktop-release-check",
              rationale: "Verified by Command Code Jev",
              confidence: 0.95,
              evidenceIds: ["mem-2"],
              payload: { scope: "global", slug: "desktop-release-check", content: "---\nname: desktop-release-check\ndescription: Release flow.\n---\n" },
            },
            {
              id: "prop-curate-1",
              kind: "curate",
              status: "pending",
              title: "Memory Rewrite (1 entry -> 1 fact)",
              rationale: "Removes raw transcript wrappers.",
              confidence: 0.9,
              evidenceIds: ["mem-old"],
              payload: {
                ops: [{ op: "supersede", bank: "default", sourceTable: "working_memory", id: "mem-old", reason: "noise" }],
                previewItems: [
                  {
                    action: "rewrite",
                    bank: "default",
                    targetBank: "default",
                    memoryType: "fact",
                    beforeSnippets: ["[role: user] noisy raw entry"],
                    afterContent: "Clean concise knowledge fact",
                  },
                ],
              },
            },
          ],
          appliedBatchIds: [],
        };
        distillJobs = [completed];
        return Response.json({ job: completed, runtime: distillRuntime }, { status: 202 });
      }
      if (body?.action === "apply") {
        distillJobs = distillJobs.map((j) =>
          j.id === body.jobId
            ? {
                ...j,
                proposals: j.proposals.map((p) => (body.proposalIds.includes(p.id) ? { ...p, status: "applied" } : p)),
                appliedBatchIds: ["batch-ui-1"],
              }
            : j,
        );
        return Response.json({
          job: distillJobs[0],
          appliedCount: 2,
          batchIds: ["batch-ui-1"],
          summary: { skillsWritten: 1, promptsUpdated: 0, mergedCount: 1, promotedCount: 0, supersededCount: 2, reclassifiedCount: 0 },
        });
      }
    }
    if (path.startsWith("/api/omp-memory") && method === "GET") {
      const parsed = new URL(path, "http://localhost");
      const bankFilter = parsed.searchParams.get("bank") || "all";
      const statusFilter = parsed.searchParams.get("status") || "active";
      const q = (parsed.searchParams.get("q") || "").trim().toLowerCase();
      const filtered = entries.filter((e) => {
        if (bankFilter !== "all" && e.bank !== bankFilter) return false;
        if (statusFilter === "active" && e.supersededBy) return false;
        if (statusFilter === "superseded" && !e.supersededBy) return false;
        if (statusFilter === "curated" && (e.supersededBy || e.source !== "fox-memory-curation")) return false;
        if (q && !e.content.toLowerCase().includes(q)) return false;
        return true;
      });
      return Response.json({
        config: {
          backend: "mnemopi",
          scoping: "per-project-tagged",
          autoRecall: true,
          autoRetain: true,
          autolearnEnabled: true,
          legacyFoxMemoryExists: true,
          legacyFoxMemoryPendingCount: legacyPending,
        },
        health: {
          lastDistilledAt: null,
          lastBatchId: null,
          totalBanks: 2,
          activeWorkingCount: 1,
          activeEpisodicCount: 1,
          newHighSignalSinceLastDistill: 5,
          duplicateClusterCount: 2,
          noiseTranscriptCount: 3,
          fragmentBankEntryCount: 4,
          staleZeroRecallCount: 1,
          supersededCount: 0,
        },
        banks: [
          {
            bank: "default",
            isDefault: true,
            workingCount: entries.filter((e) => e.bank === "default").length,
            episodicCount: 0,
            factsCount: 0,
            triplesCount: 0,
            totalCount: entries.filter((e) => e.bank === "default").length,
            updatedAt: 2000,
          },
          {
            bank: "foxnio-abc12345",
            isDefault: false,
            workingCount: 0,
            episodicCount: entries.filter((e) => e.bank === "foxnio-abc12345").length,
            factsCount: 0,
            triplesCount: 0,
            totalCount: entries.filter((e) => e.bank === "foxnio-abc12345").length,
            updatedAt: 1500,
          },
        ],
        entries: filtered,
      });
    }
    if (path === "/api/omp-memory" && method === "POST") {
      if (body?.action === "restore_entry") {
        entries = entries.map((e) => (e.id === body.id ? { ...e, supersededBy: null } : e));
        return Response.json({ restored: true });
      }
      if (body?.action === "migrate_fox_memory_md") {
        legacyPending = 0;
        const migrated = {
          id: "mem-migrated",
          bank: "default",
          sourceTable: "working_memory",
          content: "Legacy rule imported",
          memoryType: "instruction",
          scope: "global",
          importance: 0.9,
          source: "fox-memory-md-migration",
          timestamp: "2026-12-03T11:00:00Z",
          createdAt: "2026-12-03T11:00:00Z",
          recallCount: 0,
        };
        entries = [migrated, ...entries];
        return Response.json({ migration: { migrated: 1, skipped: 0, total: 1 } });
      }
      const created = {
        id: "mem-new",
        bank: body.bank || "default",
        sourceTable: "working_memory",
        content: body.content,
        memoryType: body.memoryType || "instruction",
        scope: body.scope || "global",
        importance: 0.85,
        source: "foxnio-ui",
        timestamp: "2026-12-03T12:00:00Z",
        createdAt: "2026-12-03T12:00:00Z",
        recallCount: 0,
      };
      entries = [created, ...entries];
      return Response.json({ entry: created }, { status: 201 });
    }
    if (path === "/api/omp-memory" && method === "PATCH") {
      entries = entries.map((e) => (e.id === body.id ? { ...e, content: body.content } : e));
      return Response.json({ entry: entries.find((e) => e.id === body.id) });
    }
    if (path === "/api/omp-memory" && method === "DELETE") {
      entries = entries.filter((e) => e.id !== body.id);
      return Response.json({ deleted: true });
    }
    return Response.json({});
  };

  const dispatchedPrompts = [];
  const view = render(React.createElement(FoxSettingsConfig, {
    cwd: "/srv/app",
    onRunFoxPrompt: (prompt) => dispatchedPrompts.push(prompt),
  }));
  await waitFor(() => assert.ok(view.getByTestId("fox-settings-memory")));
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-row-mem-1")));
  await waitFor(() => assert.ok(view.getByTestId("omp-distill-panel")));
  assert.ok(view.getByTestId("omp-memory-row-mem-2"));
  await waitFor(() => assert.ok(view.getByTestId("omp-distill-use-systemone-btn")));

  fireEvent.click(view.getByTestId("omp-distill-use-systemone-btn"));
  await waitFor(() => assert.equal(view.queryByTestId("omp-distill-use-systemone-btn"), null));

  fireEvent.click(view.getByTestId("omp-memory-action-distill-all"));
  await waitFor(() => assert.ok(view.getByTestId("omp-distill-inbox")));
  await waitFor(() => assert.ok(view.getByTestId("omp-distill-cost-summary")));
  const costText = view.getByTestId("omp-distill-cost-summary").textContent ?? "";
  assert.ok(costText.includes("$0.04"));
  assert.ok(costText.includes("10"));
  await waitFor(() => assert.ok(view.getByTestId("omp-distill-proposal-prop-1")));
  await waitFor(() => assert.ok(view.getByTestId("omp-distill-diff-preview")));
  assert.ok((view.getByTestId("omp-distill-diff-preview").textContent ?? "").includes("Clean concise knowledge fact"));

  fireEvent.click(view.getByTestId("omp-distill-apply-btn"));
  await waitFor(() => assert.ok(view.getByTestId("omp-distill-apply-feedback")));
  await waitFor(() => {
    const text = view.getByTestId("omp-distill-proposal-prop-1").textContent ?? "";
    assert.match(text, /applied|已应用/i);
  });

  // Status filter tabs: view superseded entry and restore it cleanly
  fireEvent.click(view.getByTestId("omp-memory-status-superseded"));
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-row-mem-old")));
  fireEvent.click(view.getByTestId("omp-memory-restore-mem-old"));
  await waitFor(() => {
    assert.ok(requests.some((r) => r.path === "/api/omp-memory" && r.method === "POST" && r.body?.action === "restore_entry" && r.body?.id === "mem-old"));
  });
  fireEvent.click(view.getByTestId("omp-memory-status-active"));
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-row-mem-old")));

  fireEvent.click(view.getByTestId("omp-distill-more-btn"));
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-action-open-chat")));
  fireEvent.click(view.getByTestId("omp-memory-action-open-chat"));
  assert.equal(dispatchedPrompts.length, 1);
  assert.ok(typeof dispatchedPrompts[0] === "string" && dispatchedPrompts[0].length > 20);

  // Migrate legacy rule via banner
  await act(async () => {
    fireEvent.click(view.getByTestId("omp-memory-migrate-btn"));
  });
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-row-mem-migrated")));
  assert.equal(view.queryByTestId("omp-memory-migrate-banner"), null);

  // Add global memory (via collapsible add drawer)
  fireEvent.click(view.getByTestId("omp-memory-add-toggle"));
  fireEvent.change(view.getByTestId("omp-memory-add-input"), { target: { value: "Use native Mnemopi memory" } });
  await act(async () => {
    fireEvent.click(view.getByTestId("omp-memory-add-btn"));
  });
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-row-mem-new")));

  // Edit entry inline
  fireEvent.click(view.getByTestId("omp-memory-edit-mem-1"));
  fireEvent.change(view.getByTestId("omp-memory-edit-input-mem-1"), { target: { value: "Keep responses ultra-concise." } });
  await act(async () => {
    fireEvent.click(view.getByTestId("omp-memory-edit-save-mem-1"));
  });
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-row-mem-1").textContent?.includes("ultra-concise")));

  // Delete entry
  await act(async () => {
    fireEvent.click(view.getByTestId("omp-memory-delete-mem-new"));
  });
  await waitFor(() => assert.equal(view.queryByTestId("omp-memory-row-mem-new") === null, true));

  // Filter by project bank ThemedSelect + search
  const user = userEvent.setup();
  await user.click(view.getByTestId("omp-memory-bank-select"));
  await user.click(await screen.findByRole("option", { name: /foxnio/ }));
  await waitFor(() => assert.equal(view.queryByTestId("omp-memory-row-mem-1") === null, true));
  assert.ok(view.getByTestId("omp-memory-row-mem-2"));

  fireEvent.change(view.getByTestId("omp-memory-search"), { target: { value: "no-match-xyz" } });
  await waitFor(() => assert.equal(view.queryByTestId("omp-memory-row-mem-2") === null, true));

  assert.ok(requests.some((r) => r.method === "POST" && r.body?.action === "migrate_fox_memory_md"));
  assert.ok(requests.some((r) => r.method === "PATCH" && r.body?.id === "mem-1"));
  assert.ok(requests.some((r) => r.method === "DELETE" && r.body?.id === "mem-new"));
});

test("SettingsHighlightContext auto-switches FoxSettingsConfig sub-tab to match searched setting", async () => {
  globalThis.fetch = async (url) => {
    if (String(url).includes("/api/fox/settings")) return Response.json(makeFoxSnapshot());
    return Response.json({});
  };

  const prevScrollIntoView = Element.prototype.scrollIntoView;
  let scrolledTo;
  Element.prototype.scrollIntoView = function () {
    scrolledTo = this.dataset.searchId;
  };
  try {
    const view = render(
      React.createElement(
        SettingsHighlightContext.Provider,
        { value: "fox-rules" },
        React.createElement(FoxSettingsConfig, { cwd: "/srv/app" }),
      ),
    );
    await waitFor(() => assert.equal(scrolledTo, "fox-rules"));
    assert.ok(view.getByTestId("fox-settings-rules"));
    assert.equal(view.getByTestId("fox-tab-safety").getAttribute("aria-selected"), "true");
  } finally {
    if (prevScrollIntoView) Element.prototype.scrollIntoView = prevScrollIntoView;
    else delete Element.prototype.scrollIntoView;
  }
});

test("OmpMemoryExplorer supports OMP local model toggle, pending proposal guard, upToDate badge, and rescan all", async () => {
  const posts = [];
  let runtime = {
    configuredJudge: "commandcode/typesafe/jev",
    judgeModel: "commandcode/typesafe/jev",
    judgeMode: "jev-systemone",
    synthesizerModel: "lmn/windsurf/swe-2-1:medium",
    availableSystemOneJudges: ["commandcode/typesafe/jev", "opencode-go/jev-1.13-free"],
    recommendedSystemOneJudge: null,
    freeCloudJudge: "opencode-go/jev-1.13-free",
    engineMode: "configured",
    localModelKey: "lfm2-1.2b",
    autoApplyCurate: true,
    builtinLocalModels: [
      { key: "lfm2-1.2b", selector: "local/lfm2-1.2b", repo: "onnx-community/LFM2-1.2B-ONNX", label: "LFM2 1.2B", description: "Default", cached: true, recommended: true },
      { key: "gemma-3-1b", selector: "local/gemma-3-1b", repo: "onnx-community/gemma-3-1b-it-ONNX", label: "Gemma 3 1B", description: "Balanced", cached: false },
    ],
  };
  let activeJob = null;
  let queue = {
    totalActiveCount: 12,
    reviewedCount: 12,
    pendingAllCount: 0,
    pendingSkillsCount: 0,
    pendingCurateCount: 0,
    pendingProposalCount: 1,
    upToDate: false,
    lastCompletedAt: "2026-12-04T09:00:00.000Z",
  };
  let job = {
    id: "distill-pending-1",
    focus: "all",
    status: "completed",
    stage: "done",
    progress: { stage1Done: 12, stage1Total: 12, stage2Done: 1, stage2Total: 1 },
    timings: { totalMs: 1200 },
    runtime,
    usage: {
      stage1: { calls: 12, inputTokens: 1200, outputTokens: 60, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 },
      stage2: { calls: 1, inputTokens: 400, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 },
      totalCalls: 13,
      totalInputTokens: 1600,
      totalOutputTokens: 160,
      totalCacheReadTokens: 0,
      totalCacheWriteTokens: 0,
      totalCostUsd: 0,
      costKnown: true,
    },
    proposals: [
      {
        id: "prop-ui-1",
        kind: "skill",
        status: "pending",
        title: "Skill: ui-pending-test",
        rationale: "Pending approval test",
        confidence: 0.9,
        evidenceIds: ["e1"],
        payload: { scope: "global", slug: "ui-pending-test", content: "---\nname: ui-pending-test\n---\n" },
      },
    ],
    appliedBatchIds: [],
  };

  globalThis.fetch = async (url, init = {}) => {
    const reqUrl = String(url);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (method === "POST") posts.push({ reqUrl, body });

    if (reqUrl.startsWith("/api/omp-memory?") || reqUrl === "/api/omp-memory") {
      return Response.json({
        config: { backend: "mnemopi", scoping: "per-project-tagged", autoRecall: true, autoRetain: true, autolearnEnabled: true },
        health: {
          lastDistilledAt: "2026-12-04T09:00:00.000Z",
          lastBatchId: null,
          totalBanks: 1,
          activeWorkingCount: 12,
          activeEpisodicCount: 0,
          newHighSignalSinceLastDistill: 0,
          duplicateClusterCount: 0,
          noiseTranscriptCount: 0,
          fragmentBankEntryCount: 0,
          staleZeroRecallCount: 0,
          supersededCount: 0,
        },
        banks: [{ bank: "default", isDefault: true, workingCount: 12, episodicCount: 0, factsCount: 0, triplesCount: 0, totalCount: 12, updatedAt: 1 }],
        entries: [],
      });
    }
    if (reqUrl === "/api/omp-memory/distill" && method === "GET") {
      return Response.json({ activeJob, recentJobs: [job], runtime, queue });
    }
    if (reqUrl === "/api/omp-memory/distill" && method === "POST") {
      if (body?.action === "apply") {
        job = { ...job, proposals: [{ ...job.proposals[0], status: "applied" }] };
        queue = { ...queue, pendingProposalCount: 0, upToDate: true };
        return Response.json({
          job,
          appliedCount: 1,
          batchIds: [],
          summary: { skillsWritten: 1, promptsUpdated: 0, mergedCount: 0, promotedCount: 0, supersededCount: 0, reclassifiedCount: 0 },
          queue,
        });
      }
      if (body?.action === "set_engine") {
        const nextMode =
          body.engineMode === "omp_local" || body.engineMode === "free_cloud" || body.engineMode === "configured"
            ? body.engineMode
            : runtime.engineMode;
        const nextLocalKey = body.localModelKey || runtime.localModelKey;
        const nextAutoApply =
          typeof body.autoApplyCurate === "boolean" ? body.autoApplyCurate : runtime.autoApplyCurate;
        runtime = {
          ...runtime,
          engineMode: nextMode,
          localModelKey: nextLocalKey,
          autoApplyCurate: nextAutoApply,
          judgeMode: nextMode === "omp_local" ? "omp-local-tiny" : "jev-systemone",
          judgeModel:
            nextMode === "omp_local"
              ? `local/${nextLocalKey}`
              : nextMode === "free_cloud"
                ? "opencode-go/jev-1.13-free"
                : "commandcode/typesafe/jev",
          synthesizerModel: nextMode === "omp_local" ? `local/${nextLocalKey}` : "lmn/windsurf/swe-2-1:medium",
        };
        return Response.json({ runtime });
      }
      if (body?.action === "start") {
        activeJob = {
          ...job,
          id: "distill-running-1",
          status: "running",
          stage: "stage1_judge",
          progress: { stage1Done: 3, stage1Total: 12, stage2Done: 0, stage2Total: 0 },
          proposals: [],
        };
        return Response.json({ job: activeJob, runtime, queue }, { status: 202 });
      }
      if (body?.action === "cancel") {
        activeJob = null;
        return Response.json({ job: { ...job, status: "cancelled" } });
      }
    }
    return Response.json({});
  };

  const view = render(React.createElement(OmpMemoryExplorer));

  // needs_review state: shows pending proposals hint and hides primary start button
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-pending-proposals-hint")));
  assert.equal(view.queryByTestId("omp-memory-action-distill-all"), null);

  // Apply proposal -> transitions to upToDate green badge with NO primary start button
  await act(async () => {
    fireEvent.click(view.getByTestId("omp-distill-apply-btn"));
  });
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-uptodate-badge")));
  assert.equal(view.queryByTestId("omp-memory-action-distill-all"), null);

  // Switch engine via ThemedSelect (Free Cloud -> OMP Built-in Local + Gemma 3 1B)
  const user = userEvent.setup();
  await user.click(view.getByTestId("omp-distill-engine-select"));
  await user.click(await screen.findByRole("option", { name: /Free Cloud/ }));
  assert.ok(posts.some((p) => p.body?.action === "set_engine" && p.body?.engineMode === "free_cloud"));

  await user.click(view.getByTestId("omp-distill-engine-select"));
  await user.click(await screen.findByRole("option", { name: /OMP Built-in Local/ }));
  await waitFor(() => assert.ok(view.getByTestId("omp-distill-local-model-select")));
  await user.click(view.getByTestId("omp-distill-local-model-select"));
  await user.click(await screen.findByRole("option", { name: /Gemma 3 1B/ }));
  assert.ok(posts.some((p) => p.body?.action === "set_engine" && p.body?.engineMode === "omp_local" && p.body?.localModelKey === "gemma-3-1b"));

  // Explicit rescan via More menu sends since=all and resetReviewed=true, then transitions to running state
  await user.click(view.getByTestId("omp-distill-more-btn"));
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-action-rescan-all")));
  assert.equal(view.getByTestId("omp-memory-action-rescan-all").hasAttribute("disabled"), false);
  await user.click(view.getByTestId("omp-memory-action-rescan-all"));
  assert.ok(posts.some((p) => p.body?.action === "start" && p.body?.since === "all" && p.body?.resetReviewed === true));

  await waitFor(() => assert.ok(view.getByTestId("omp-distill-progress")));
  assert.ok(view.getByTestId("omp-distill-cancel-btn"));
  assert.equal(view.queryByTestId("omp-memory-action-distill-all"), null);

  await user.click(view.getByTestId("omp-distill-cancel-btn"));
  await waitFor(() => assert.equal(view.queryByTestId("omp-distill-progress"), null));
});

test("OmpMemoryExplorer exposes Organize & Normalize Skills in More menu and renders skill_curate diff preview", async () => {
  const posts = [];
  const runtime = {
    configuredJudge: "commandcode/typesafe/jev",
    judgeModel: "commandcode/typesafe/jev",
    judgeMode: "jev-systemone",
    synthesizerModel: "lmn/windsurf/swe-2-1:medium",
    availableSystemOneJudges: ["commandcode/typesafe/jev"],
    recommendedSystemOneJudge: null,
    engineMode: "configured",
    localModelKey: "lfm2-1.2b",
    autoApplyCurate: true,
    builtinLocalModels: [],
  };
  let queue = {
    totalActiveCount: 5,
    reviewedCount: 5,
    pendingAllCount: 2,
    pendingSkillsCount: 0,
    pendingCurateCount: 0,
    pendingProposalCount: 1,
    installedSkillCount: 4,
    skillIssueCount: 2,
    pendingSkillAuditCount: 2,
    upToDate: false,
    lastCompletedAt: null,
  };
  const skillCurateJob = {
    id: "distill-sk-audit-1",
    focus: "skill_audit",
    status: "completed",
    stage: "done",
    progress: { stage1Done: 0, stage1Total: 0, stage2Done: 1, stage2Total: 1 },
    timings: { totalMs: 650 },
    runtime,
    proposals: [
      {
        id: "prop-sk-1",
        kind: "skill_curate",
        status: "pending",
        title: "Merge 2 overlapping skills → camoufox-guide",
        rationale: "Both target Camoufox fingerprint bypass.",
        confidence: 0.9,
        evidenceIds: ["a", "b"],
        payload: {
          op: {
            action: "merge_skills",
            sourceSkillPaths: ["/home/dev/.omp/agent/skills/a/SKILL.md", "/home/dev/.omp/agent/skills/b/SKILL.md"],
            sourceSlugs: ["a", "b"],
            targetSlug: "camoufox-guide",
            targetScope: "global",
            afterContent: "---\nname: camoufox-guide\ndescription: Use when switching to Camoufox.\n---\n## Steps\n1. Run Camoufox.",
          },
          sourceSnapshots: [
            { slug: "a", filePath: "/home/dev/.omp/agent/skills/a/SKILL.md", score: 15, health: "fragmented_or_memory", issues: ["too_short_like_memory", "overlaps_existing_skill"], preview: "short" },
            { slug: "b", filePath: "/home/dev/.omp/agent/skills/b/SKILL.md", score: 75, health: "fragmented_or_memory", issues: ["overlaps_existing_skill"], preview: "peer" },
          ],
        },
      },
    ],
    appliedBatchIds: [],
  };

  globalThis.fetch = async (url, init = {}) => {
    const reqUrl = String(url);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (method === "POST") posts.push({ reqUrl, body });
    if (reqUrl.startsWith("/api/omp-memory?") || reqUrl === "/api/omp-memory") {
      return Response.json({
        config: { backend: "mnemopi", scoping: "per-project-tagged", autoRecall: true, autoRetain: true, autolearnEnabled: true },
        health: {
          lastDistilledAt: null,
          lastBatchId: null,
          totalBanks: 1,
          activeWorkingCount: 5,
          activeEpisodicCount: 0,
          newHighSignalSinceLastDistill: 0,
          duplicateClusterCount: 0,
          noiseTranscriptCount: 0,
          fragmentBankEntryCount: 0,
          staleZeroRecallCount: 0,
          supersededCount: 0,
        },
        banks: [{ bank: "default", isDefault: true, workingCount: 5, episodicCount: 0, factsCount: 0, triplesCount: 0, totalCount: 5, updatedAt: 1 }],
        entries: [],
      });
    }
    if (reqUrl === "/api/omp-memory/distill" && method === "GET") {
      return Response.json({ activeJob: null, recentJobs: [skillCurateJob], runtime, queue });
    }
    if (reqUrl === "/api/omp-memory/distill" && method === "POST") {
      return Response.json({ job: skillCurateJob, runtime, queue }, { status: 202 });
    }
    return Response.json({});
  };

  const view = render(React.createElement(OmpMemoryExplorer));
  await waitFor(() => assert.ok(view.getByTestId("omp-distill-skill-curate-preview")));
  assert.ok((view.getByTestId("omp-distill-skill-curate-preview").textContent ?? "").includes("camoufox-guide"));

  // More menu contains Organize & Normalize Skills CTA (unlocked once pending resolved -> test clicking after clearing)
  const user = userEvent.setup();
  await user.click(view.getByTestId("omp-distill-more-btn"));
  await waitFor(() => assert.ok(view.getByTestId("omp-memory-action-skill-audit")));
});
