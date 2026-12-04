import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React from "react";

const { act, cleanup, fireEvent, render } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");

const { RightPanel } = await import("./RightPanel.tsx");
const { FoxFleetStrip } = await import("./FoxFleetStrip.tsx");
const { FoxInboxStrip } = await import("./FoxInboxStrip.tsx");
const { FoxEvidenceCard } = await import("./FoxEvidenceCard.tsx");
const { FoxTasksPanel, FoxLivePanel, FoxProjectsPanel, FoxArtifactsPanel } = await import("./FoxRightWorkbench.tsx");

const originalResizeObserver = globalThis.ResizeObserver;
const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  globalThis.CSS ??= { escape: (value) => value };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = originalResizeObserver;
  if (originalMatchMedia) window.matchMedia = originalMatchMedia;
  else delete window.matchMedia;
  localStorage.clear();
});

function baseRightPanelProps(overrides = {}) {
  return {
    fileTabs: [],
    activeFileTabId: null,
    rightView: "empty",
    onSelectView() {},
    rightPanelOpen: true,
    onClose() {},
    rightPanelWidth: null,
    rightPanelResizing: false,
    rightPanelRef: { current: null },
    fileExplorerRef: { current: null },
    revealPath: null,
    onRevealDone() {},
    explorerCwd: "/ws",
    sourceSessionId: "s-mission",
    hostId: "local",
    worktrees: null,
    connectionDiagnosticsOn: false,
    explorerRefreshKey: 0,
    fileSearchOpen: false,
    onToggleFileSearch() {},
    onFileSearchOpenChange() {},
    explorerUploadBusy: false,
    onUploadBusyChange() {},
    explorerGitCount: 0,
    explorerIsRepo: true,
    explorerRefreshing: false,
    isMobile: false,
    isCompactOverlay: false,
    onOpenFile() {},
    onSelectFileTab() {},
    onCloseFileTab() {},
    onCloseOtherFileTabs() {},
    onCloseAllFileTabs() {},
    onMentionActiveFile() {},
    onCopyActiveFilePath() {},
    onDownloadActiveFile() {},
    onRevealActiveFile() {},
    onExplorerRefresh() {},
    onExplorerRefreshDone() {},
    onAtMention() {},
    onAtMentions() {},
    onMentionLines() {},
    onExplorerGitStatus() {},
    onResetRightPanelWidth() {},
    onRightPanelResizeStart() {},
    onRightPanelResizeKey() {},
    ...overrides,
  };
}

function sampleWorkbench() {
  return {
    mission: {
      missionId: "m-1",
      title: "OAuth Rewrite",
      objective: "Migrate OAuth callback flow",
      sessionId: "s-mission",
      hostId: "local",
      cwd: "/srv/web",
      workspaceRoots: ["/srv/web"],
      status: "active",
      epoch: 2,
      budget: { maxConcurrentWorkers: 4, maxDispatches: 20, dispatchesUsed: 3, maxReworkPerItem: 2 },
      createdAt: 1000,
      updatedAt: 2000,
      runningWorkers: 1,
      totalWorkers: 2,
      pendingApprovals: 0,
      visualState: "working",
    },
    todoPhases: [
      {
        id: "phase-1",
        name: "Implementation",
        tasks: [
          { id: "t-1", content: "Wire PKCE verifier", status: "completed" },
          { id: "t-2", content: "Add callback integration tests", status: "in_progress" },
        ],
      },
    ],
    workers: [
      {
        sessionId: "w-1",
        hostId: "node-2",
        hostLabel: "gpu-box",
        name: "OAuth Worker",
        cwd: "/srv/web",
        running: true,
        awaitingInput: false,
        errored: false,
        stalled: false,
        modified: "2026-11-28T10:00:00Z",
        lastOutputPreview: "Updated callback handler",
        changedFiles: ["src/auth/callback.ts"],
      },
      {
        sessionId: "w-2",
        hostId: "local",
        hostLabel: "Local",
        name: "Docs Worker",
        cwd: "/srv/web",
        running: false,
        awaitingInput: false,
        errored: false,
        stalled: true,
        modified: "2026-11-28T09:50:00Z",
        lastOutputPreview: "Drafting guide",
        changedFiles: [],
      },
    ],
    repoStates: [{ hostId: "local", cwd: "/srv/web", headSha: "abcdef1234567", dirty: false }],
    evidence: [
      {
        id: "ev-stale",
        missionId: "m-1",
        criterionId: "c-1",
        criterionLabel: "Unit tests",
        kind: "check",
        summary: "Auth suite ran on prior commit",
        command: "bun test auth.test.mjs",
        observedOutput: "12 passed",
        hostId: "local",
        cwd: "/srv/web",
        boundGitSha: "1111111222222",
        capturedAt: 1500,
        status: "stale",
        stale: true,
        staleReason: "git_sha_drifted",
        humanCheckedOff: false,
      },
      {
        id: "ev-fresh",
        missionId: "m-1",
        criterionId: "c-2",
        criterionLabel: "Security spec review",
        kind: "artifact",
        summary: "Reviewed OAuth architecture notes",
        artifactPath: "docs/oauth-review.md",
        workerSessionId: "w-1",
        hostId: "node-2",
        cwd: "/srv/web",
        boundGitSha: null,
        capturedAt: 1600,
        status: "passed",
        stale: false,
        humanCheckedOff: false,
      },
    ],
    completionGate: {
      canComplete: false,
      blockers: [
        { code: "stale_evidence", itemId: "ev-stale", message: "Evidence \"Unit tests\" is stale and must be re-verified." },
        { code: "human_signoff_required", itemId: "ev-fresh", message: "Human sign-off required for \"Security spec review\"." },
      ],
      checkedOffCount: 0,
      totalCriteriaCount: 2,
      staleCount: 1,
    },
    coordinatorOnlyTokenDisclaimer: true,
  };
}

test("RightPanel mounts custom FOX Tasks/Live/Artifacts tabs with badges and switches between them", () => {
  const wb = sampleWorkbench();
  const selectedViews = [];

  const buildTabs = () => [
    {
      id: "custom:fox-tasks",
      panelId: "workspace-file-panel-fox-tasks",
      label: translate("fox.workbench.tabTasks"),
      badge: 1,
      render: () => React.createElement(FoxTasksPanel, {
        workbench: wb,
        onInspectWorker() {},
        onRunAction: async () => ({ ok: true }),
      }),
    },
    {
      id: "custom:fox-live",
      panelId: "workspace-file-panel-fox-live",
      label: translate("fox.workbench.tabLive"),
      badge: 1,
      render: () => React.createElement(FoxLivePanel, {
        workers: wb.workers,
        selectedWorkerId: "w-1",
        onSelectWorker() {},
        workerLive: null,
        loading: false,
        onRefresh() {},
        onTakeOver() {},
      }),
    },
    {
      id: "custom:fox-artifacts",
      panelId: "workspace-file-panel-fox-artifacts",
      label: translate("fox.workbench.tabArtifacts"),
      badge: 3,
      render: () => React.createElement(FoxArtifactsPanel, {
        workbench: wb,
        onToggleCheckOff: async () => ({ ok: true }),
        onCompleteMission: async () => ({ ok: true }),
      }),
    },
  ];

  const view = render(
    React.createElement(RightPanel, baseRightPanelProps({
      rightView: "custom:fox-tasks",
      onSelectView: (v) => selectedViews.push(v),
      customTabs: buildTabs(),
    })),
  );

  assert.ok(view.getByTestId("fox-tasks-panel"));
  const tasksTab = view.getByRole("tab", { name: new RegExp(translate("fox.workbench.tabTasks")) });
  const liveTab = view.getByRole("tab", { name: new RegExp(translate("fox.workbench.tabLive")) });
  const artifactsTab = view.getByRole("tab", { name: new RegExp(translate("fox.workbench.tabArtifacts")) });
  assert.ok(tasksTab && liveTab && artifactsTab);

  fireEvent.click(liveTab);
  fireEvent.click(artifactsTab);
  assert.deepEqual(selectedViews, ["custom:fox-live", "custom:fox-artifacts"]);

  view.rerender(
    React.createElement(RightPanel, baseRightPanelProps({
      rightView: "custom:fox-artifacts",
      onSelectView: (v) => selectedViews.push(v),
      customTabs: buildTabs(),
    })),
  );
  assert.ok(view.getByTestId("fox-artifacts-panel"));
  assert.ok(view.getByTestId("fox-evidence-card"));
});

test("FoxTasksPanel renders native todos, stalled workers, Pause/Stop actions, and collapsed budget drawer", async () => {
  const wb = sampleWorkbench();
  const inspected = [];
  const actions = [];

  const view = render(
    React.createElement(FoxTasksPanel, {
      workbench: wb,
      onInspectWorker: (id) => inspected.push(id),
      onRunAction: async (action) => {
        actions.push(action);
        return { ok: true };
      },
    }),
  );

  assert.ok(view.getByText("Wire PKCE verifier"));
  assert.ok(view.getByText("Add callback integration tests"));
  assert.ok(view.getByText(translate("fox.workbench.workerStalled")));

  const budgetDetails = view.getByTestId("fox-wb-budget-details");
  assert.equal(budgetDetails.open, false);
  assert.ok(view.getByTestId("fox-wb-token-disclaimer").textContent?.includes("Coordinator-only"));

  fireEvent.click(view.getByText("OAuth Worker"));
  assert.deepEqual(inspected, ["w-1"]);

  await act(async () => {
    fireEvent.click(view.getByTestId("fox-wb-pause-btn"));
  });
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-wb-stop-btn"));
  });
  assert.deepEqual(actions, ["pause", "stop"]);
});

test("FoxLivePanel supports switching workers, opening changed files, and 1-click Take Over", () => {
  const wb = sampleWorkbench();
  const selected = [];
  const openedFiles = [];
  const takeOvers = [];

  const view = render(
    React.createElement(FoxLivePanel, {
      workers: wb.workers,
      selectedWorkerId: "w-1",
      onSelectWorker: (id) => selected.push(id),
      workerLive: {
        sessionId: "w-1",
        hostId: "node-2",
        hostLabel: "gpu-box",
        name: "OAuth Worker",
        cwd: "/srv/web",
        running: true,
        awaitingInput: false,
        recentMessages: [{ role: "assistant", text: "Completed PKCE callback handler", timestamp: 2000 }],
        changedFiles: ["src/auth/callback.ts"],
      },
      loading: false,
      onRefresh() {},
      onTakeOver: (w) => takeOvers.push(w),
      onOpenChangedFile: (p, host, cwd, sId) => openedFiles.push({ p, host, cwd, sId }),
    }),
  );

  assert.ok(view.getByText("Completed PKCE callback handler"));

  fireEvent.click(view.getByText("Docs Worker"));
  assert.deepEqual(selected, ["w-2"]);

  fireEvent.click(view.getByText("src/auth/callback.ts"));
  assert.deepEqual(openedFiles, [{ p: "src/auth/callback.ts", host: "node-2", cwd: "/srv/web", sId: "w-1" }]);

  fireEvent.click(view.getByTestId("fox-takeover-btn"));
  assert.deepEqual(takeOvers, [{ sessionId: "w-1", hostId: "node-2", name: "OAuth Worker" }]);
});

test("FoxEvidenceCard enforces Git SHA drift alerts, Unbound badges, check-offs, and Complete Mission gate", async () => {
  const wb = sampleWorkbench();
  const checkOffCalls = [];
  const artifactOpens = [];
  let completedCalls = 0;

  const view = render(
    React.createElement(FoxEvidenceCard, {
      evidence: wb.evidence,
      completionGate: wb.completionGate,
      onToggleCheckOff: async (evidenceId, checkedOff) => {
        checkOffCalls.push({ evidenceId, checkedOff });
        return { ok: true };
      },
      onOpenArtifact: (artifactPath, hostId, cwd, workerSessionId) => {
        artifactOpens.push({ artifactPath, hostId, cwd, workerSessionId });
      },
      onCompleteMission: async () => {
        completedCalls += 1;
        return { ok: true };
      },
    }),
  );

  const staleRow = view.getByTestId("fox-evidence-item-ev-stale");
  assert.equal(staleRow.getAttribute("data-evidence-stale"), "true");
  assert.ok(view.getByTestId("fox-evidence-stale-badge"));
  assert.equal(view.getByTestId("fox-evidence-checkoff-ev-stale").disabled, true);

  assert.ok(view.getByTestId("fox-evidence-unbound-ev-fresh"));
  assert.ok(view.getByTestId("fox-completion-blockers"));
  assert.equal(view.getByTestId("fox-complete-mission-btn").disabled, true);

  const detailButtons = view.getAllByRole("button", { name: translate("fox.evidence.toggleDetails") });
  fireEvent.click(detailButtons[0]);
  assert.ok(view.getByText("$ bun test auth.test.mjs"));
  fireEvent.click(detailButtons[1]);
  fireEvent.click(view.getByText("docs/oauth-review.md"));
  assert.deepEqual(artifactOpens, [{
    artifactPath: "docs/oauth-review.md",
    hostId: "node-2",
    cwd: "/srv/web",
    workerSessionId: "w-1",
  }]);

  await act(async () => {
    fireEvent.click(view.getByTestId("fox-evidence-checkoff-ev-fresh"));
  });
  assert.deepEqual(checkOffCalls, [{ evidenceId: "ev-fresh", checkedOff: true }]);

  view.rerender(
    React.createElement(FoxEvidenceCard, {
      evidence: [{ ...wb.evidence[1], humanCheckedOff: true }],
      completionGate: {
        canComplete: true,
        blockers: [],
        checkedOffCount: 1,
        totalCriteriaCount: 1,
        staleCount: 0,
      },
      onToggleCheckOff: async () => ({ ok: true }),
      onCompleteMission: async () => {
        completedCalls += 1;
        return { ok: true };
      },
    }),
  );
  assert.equal(view.getByTestId("fox-complete-mission-btn").disabled, false);
  await act(async () => {
    fireEvent.click(view.getByTestId("fox-complete-mission-btn"));
  });
  assert.equal(completedCalls, 1);
});

test("FoxFleetStrip renders running/waiting/done counts and inspects clicked worker chip", () => {
  const wb = sampleWorkbench();
  const inspected = [];
  const view = render(
    React.createElement(FoxFleetStrip, {
      workers: wb.workers,
      onInspectWorker: (w) => inspected.push(w.sessionId),
    }),
  );

  assert.ok(view.getByTestId("fox-fleet-strip"));
  assert.ok(view.getByText("1 running · 0 waiting · 1 done"));
  fireEvent.click(view.getByTestId("fox-fleet-worker-w-1"));
  assert.deepEqual(inspected, ["w-1"]);
});

test("FoxInboxStrip, FoxProjectsPanel, and FoxLivePanel support multi-project follow-up, diff, merge, and dirty cleanup confirmation", async () => {
  const wb = sampleWorkbench();
  const wtWorkers = [
    {
      ...wb.workers[0],
      workerId: "pw-1",
      projectRoot: "/srv/web",
      projectName: "web-app",
      lane: "default",
      branch: "fox/web-app-abc123",
      isWorktree: true,
      unreadCount: 1,
    },
  ];
  const inboxItems = [
    {
      id: "ev-1",
      kind: "completed",
      createdAt: 1000,
      read: false,
      workerId: "pw-1",
      sessionId: "w-1",
      hostId: "node-2",
      hostLabel: "gpu-box",
      projectRoot: "/srv/web",
      projectName: "web-app",
      branch: "fox/web-app-abc123",
      title: "web-app (fox/web-app-abc123)",
      summary: "PKCE verifier implemented and tests passed.",
      changedFiles: ["src/auth/callback.ts"],
    },
  ];

  const asked = [];
  const inspected = [];
  const inboxView = render(
    React.createElement(FoxInboxStrip, {
      items: inboxItems,
      onInspectSession: (sid) => inspected.push(sid),
      onAskFox: (item) => asked.push(item.id),
      onMarkAllRead() {},
    }),
  );
  assert.ok(inboxView.getByTestId("fox-inbox-strip"));
  fireEvent.click(inboxView.getByTestId("fox-inbox-inspect-ev-1"));
  fireEvent.click(inboxView.getByTestId("fox-inbox-ask-ev-1"));
  assert.deepEqual(inspected, ["w-1"]);
  assert.deepEqual(asked, ["ev-1"]);

  const archived = [];
  const projectsView = render(
    React.createElement(FoxProjectsPanel, {
      workers: wtWorkers,
      inbox: inboxItems,
      onInspectWorker() {},
      onTakeOver() {},
      onArchiveWorker: async (sid) => { archived.push(sid); },
    }),
  );
  assert.ok(projectsView.getByTestId("fox-projects-panel"));
  assert.ok(projectsView.getByTestId("fox-project-card-w-1"));
  await act(async () => {
    fireEvent.click(projectsView.getByTestId("fox-project-archive-w-1"));
  });
  assert.deepEqual(archived, ["w-1"]);

  const followUps = [];
  const worktreeCalls = [];
  const liveView = render(
    React.createElement(FoxLivePanel, {
      workers: wtWorkers,
      selectedWorkerId: "w-1",
      onSelectWorker() {},
      workerLive: {
        sessionId: "w-1",
        hostId: "node-2",
        hostLabel: "gpu-box",
        name: "OAuth Worker",
        cwd: "/srv/web-worktrees/fox-web-app-abc123",
        running: false,
        awaitingInput: false,
        recentMessages: [{ role: "assistant", text: "Completed callback refactor." }],
        changedFiles: ["src/auth/callback.ts"],
        isWorktree: true,
        branch: "fox/web-app-abc123",
      },
      loading: false,
      onRefresh() {},
      onTakeOver() {},
      onSendFollowUp: async (sid, msg) => {
        followUps.push({ sid, msg });
        return { ok: true };
      },
      onRunWorktreeAction: async (sid, action, opts) => {
        worktreeCalls.push({ sid, action, opts });
        if (action === "diff") {
          return {
            ok: true,
            data: {
              diff: {
                cwd: "/srv/web-worktrees/fox-web-app-abc123",
                projectRoot: "/srv/web",
                branch: "fox/web-app-abc123",
                isWorktree: true,
                dirty: false,
                statusLines: [],
                changedFiles: ["src/auth/callback.ts"],
                aheadCommits: ["abc1234 feat: pkce"],
                diffStat: "1 file changed",
                diffPreview: "+pkce()",
              },
            },
          };
        }
        if (action === "cleanup" && !opts?.force) {
          return { ok: false, dirty: true, error: "Worktree has uncommitted files" };
        }
        return { ok: true, data: {} };
      },
    }),
  );

  fireEvent.change(liveView.getByTestId("fox-live-followup-input"), { target: { value: "Add edge test" } });
  await act(async () => {
    fireEvent.submit(liveView.getByTestId("fox-live-followup-form"));
  });
  assert.deepEqual(followUps, [{ sid: "w-1", msg: "Add edge test" }]);

  await act(async () => {
    fireEvent.click(liveView.getByTestId("fox-live-diff-btn"));
  });
  assert.ok(liveView.getByTestId("fox-live-diff-box"));

  await act(async () => {
    fireEvent.click(liveView.getByTestId("fox-live-cleanup-btn"));
  });
  assert.ok(liveView.getByTestId("fox-live-force-cleanup-btn"));
  await act(async () => {
    fireEvent.click(liveView.getByTestId("fox-live-force-cleanup-btn"));
  });
  assert.equal(worktreeCalls.some((c) => c.action === "cleanup" && c.opts?.force === true), true);
});
