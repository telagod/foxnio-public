import assert from "node:assert/strict";
import "../tests/setup-dom.mjs";
import test, { afterEach } from "node:test";
import React from "react";

const { act, cleanup, fireEvent, render } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");
const { FoxPresenceSection } = await import("./FoxPresenceSection.tsx");
const { FoxApprovalCard } = await import("./FoxApprovalCard.tsx");

afterEach(() => {
  cleanup();
});

test("FoxPresenceSection renders parallel Topic Missions and supports create, select, pause/resume, and archive", async () => {
  const created = [];
  const selected = [];
  const pausedToggles = [];
  const archived = [];

  const missions = [
    {
      missionId: "m-1",
      title: "OAuth Rewrite",
      objective: "Update callbacks",
      sessionId: "s-1",
      hostId: "local",
      cwd: "/srv/web",
      workspaceRoots: ["/srv/web"],
      status: "active",
      epoch: 1,
      budget: { maxConcurrentWorkers: 4, maxDispatches: 64, dispatchesUsed: 5, maxReworkPerItem: 3 },
      createdAt: 1000,
      updatedAt: 2000,
      runningWorkers: 2,
      totalWorkers: 2,
      pendingApprovals: 1,
      visualState: "attention",
    },
    {
      missionId: "m-2",
      title: "CI Timeout",
      objective: "Investigate timeout",
      sessionId: "s-2",
      hostId: "node-2",
      cwd: "/srv/api",
      workspaceRoots: ["/srv/api"],
      status: "paused",
      epoch: 1,
      budget: { maxConcurrentWorkers: 4, maxDispatches: 64, dispatchesUsed: 2, maxReworkPerItem: 3 },
      createdAt: 1000,
      updatedAt: 1500,
      runningWorkers: 0,
      totalWorkers: 1,
      pendingApprovals: 0,
      visualState: "idle",
    },
  ];

  const view = render(
    React.createElement(FoxPresenceSection, {
      visualState: "attention",
      statusKind: "attention",
      hasError: false,
      runningCount: 2,
      attentionCount: 1,
      deliverableCount: 0,
      offlineHostCount: 0,
      active: false,
      onOpenBriefing: () => {},
      missions,
      activeMissionId: "m-1",
      canCreateMission: true,
      onCreateMission: async (input) => { created.push(input); },
      onSelectMission: (m) => { selected.push(m.missionId); },
      onToggleMissionPause: (m) => { pausedToggles.push(m.missionId); },
      onArchiveMission: (m) => { archived.push(m.missionId); },
    }),
  );

  // Select existing mission
  fireEvent.click(view.getByTestId("fox-mission-m-2"));
  assert.deepEqual(selected, ["m-2"]);

  // Pause & archive actions
  fireEvent.click(view.getByRole("button", { name: translate("fox.mission.pause") }));
  fireEvent.click(view.getByRole("button", { name: translate("fox.mission.resume") }));
  assert.deepEqual(pausedToggles, ["m-1", "m-2"]);

  const archiveBtns = view.getAllByRole("button", { name: translate("fox.mission.archive") });
  fireEvent.click(archiveBtns[0]);
  assert.deepEqual(archived, ["m-1"]);

  // Create new mission via inline form
  fireEvent.click(view.getByTestId("fox-new-mission-btn"));
  fireEvent.change(view.getByLabelText(translate("fox.mission.titlePlaceholder")), {
    target: { value: "Migrate Queue" },
  });
  fireEvent.change(view.getByLabelText(translate("fox.mission.objectivePlaceholder")), {
    target: { value: "Move queue worker to Bun" },
  });
  await act(async () => {
    fireEvent.submit(view.getByTestId("fox-mission-form"));
  });
  assert.deepEqual(created, [{ title: "Migrate Queue", objective: "Move queue worker to Bun" }]);
});

test("FoxApprovalCard renders human intent, symlink reduction, scope selector, deny note, and settled pill", async () => {
  const decisions = [];

  const pendingApproval = {
    id: "ap-1",
    entityKind: "mission",
    missionId: "m-1",
    sessionId: "s-1",
    hostId: "node-2",
    hostLabel: "Build Box",
    intentSummary: "Modify login middleware and restart dev checks",
    action: "file_write",
    canonicalTargetPath: "/srv/real-repos/auth",
    requestedPath: "/tmp/link-auth",
    paramsDigest: "abc123",
    sessionEpoch: 1,
    riskNotes: ["Modifies repository working tree"],
    status: "pending",
    createdAt: 1000,
  };

  const view = render(
    React.createElement(FoxApprovalCard, {
      approval: pendingApproval,
      onDecide: async (id, input) => {
        decisions.push({ id, ...input });
        return { ok: true };
      },
    }),
  );

  const card = view.getByTestId("fox-approval-ap-1");
  assert.equal(card.getAttribute("data-card-type"), "fox.approval");
  assert.ok(card.textContent?.includes("Modify login middleware"));
  assert.equal(view.getByTestId("fox-approval-canonical-path").textContent, "/srv/real-repos/auth");
  assert.ok(card.textContent?.includes(translate("fox.approval.resolvedFromAlias", { path: "/tmp/link-auth" })));
  // Zero raw JSON parameter dump & zero visible textbox before clicking Deny
  assert.equal(card.querySelectorAll("input, textarea").length, 0);

  // Switch scope to Workspace and click Always allow
  fireEvent.click(view.getByRole("button", { name: translate("fox.approval.scopeWorkspace") }));
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: translate("fox.approval.alwaysAllow") }));
  });
  assert.deepEqual(decisions[0], { id: "ap-1", decision: "always_allow", ruleScope: "workspace" });

  // Open Deny flow and submit guidance note
  fireEvent.click(view.getByRole("button", { name: translate("fox.approval.deny") }));
  fireEvent.change(view.getByLabelText(translate("fox.approval.denyPlaceholder")), {
    target: { value: "Use separate worktree first" },
  });
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: translate("fox.approval.confirmDeny") }));
  });
  assert.deepEqual(decisions[1], { id: "ap-1", decision: "deny", denyReason: "Use separate worktree first" });
  view.unmount();

  // Settled view
  const settledView = render(
    React.createElement(FoxApprovalCard, {
      approval: {
        ...pendingApproval,
        status: "approved_rule",
        resolvedAt: 2000,
        ruleScopeKind: "mission",
      },
      onDecide: async () => ({ ok: true }),
    }),
  );
  const settled = settledView.getByTestId("fox-approval-ap-1");
  assert.equal(settled.getAttribute("data-approval-status"), "approved_rule");
  assert.ok(
    settled.textContent?.includes(
      translate("fox.approval.settledRule", { scope: translate("fox.approval.scopeMission") }),
    ),
  );
});
