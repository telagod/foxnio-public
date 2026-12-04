import assert from "node:assert/strict";
import "../tests/setup-dom.mjs";
import test, { afterEach } from "node:test";
import React from "react";

const { act, cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");
const { FoxPresenceSection } = await import("./FoxPresenceSection.tsx");
const { SessionSidebarRail } = await import("./SessionSidebar-rail.tsx");
const { FoxBriefingCard } = await import("./FoxBriefingCard.tsx");

afterEach(() => {
  cleanup();
});

test("FoxPresenceSection renders primary FOX entry with state dot, badge, partial offline dot, and opens briefing", () => {
  let opened = 0;
  const view = render(
    React.createElement(FoxPresenceSection, {
      visualState: "attention",
      statusKind: "attention",
      hasError: false,
      runningCount: 2,
      attentionCount: 3,
      deliverableCount: 1,
      offlineHostCount: 1,
      active: false,
      onOpenBriefing: () => { opened += 1; },
    }),
  );

  const row = view.getByTestId("fox-presence-primary");
  assert.equal(row.getAttribute("data-fox-state"), "attention");
  assert.ok(row.textContent?.includes(translate("fox.primaryTitle")));
  assert.ok(row.textContent?.includes("3"));
  assert.ok(row.querySelector(".fox-presence-partial-dot"));

  fireEvent.click(row);
  assert.equal(opened, 1);
});

test("SessionSidebarRail mounts Living Fox Dot button with HoverCard snapshot and click handler", async () => {
  let clicked = 0;
  const view = render(
    React.createElement(SessionSidebarRail, {
      onExpandSidebar: () => {},
      onExpandAndSearch: () => {},
      onAddWorkspace: () => {},
      foxRail: {
        state: "working",
        hasError: false,
        runningCount: 2,
        attentionCount: 0,
        deliverableCount: 1,
        offlineHostCount: 1,
        statusLine: "2 running",
        active: false,
        onClick: () => { clicked += 1; },
      },
    }),
  );

  const btn = view.getByTestId("sidebar-rail-fox");
  assert.equal(btn.getAttribute("data-fox-state"), "working");
  fireEvent.click(btn);
  assert.equal(clicked, 1);

  fireEvent.pointerEnter(btn, { pointerType: "mouse" });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 860));
  });

  await waitFor(() => {
    const hovercard = document.body.querySelector("[data-testid='fox-rail-hovercard']");
    assert.ok(hovercard);
    assert.ok(hovercard.textContent?.includes("2 running"));
    assert.ok(hovercard.textContent?.includes(translate("fox.status.partial", { offline: 1 })));
  });
});

test("FoxBriefingCard shows partial warning, suppressed transient footnote, jumps on item click, and exposes zero write buttons", () => {
  const jumps = [];
  let refreshed = 0;
  let closed = 0;

  const briefing = {
    generatedAt: 1_700_000_000_000,
    partial: true,
    offlineHosts: [{ hostId: "node-2", label: "GPU Box", status: "offline" }],
    hosts: [
      { hostId: "local", label: "This machine", status: "online", online: true, sessionCount: 3 },
      { hostId: "node-2", label: "GPU Box", status: "offline", online: false, sessionCount: 1 },
    ],
    counts: {
      totalSessions: 4,
      running: 1,
      awaitingInput: 1,
      deliverables: 1,
      errors: 1,
      suppressedTransientErrors: 2,
    },
    items: [
      {
        id: "ask-1",
        kind: "attention",
        sessionId: "s-ask",
        hostId: "local",
        hostLabel: "This machine",
        sessionName: "OAuth PR",
        cwd: "/repo/web",
        summary: "Select deploy target",
        at: 1_699_999_990_000,
        requestId: "req-1",
      },
      {
        id: "err-1",
        kind: "error",
        sessionId: "s-err",
        hostId: "node-2",
        hostLabel: "GPU Box",
        sessionName: "Nightly Suite",
        cwd: "/srv/worker",
        summary: "Process exited (exit 1)",
        at: 1_699_999_980_000,
      },
      {
        id: "done-1",
        kind: "deliverable",
        sessionId: "s-done",
        hostId: "local",
        hostLabel: "This machine",
        sessionName: "Schema Cleanup",
        cwd: "/repo/api",
        summary: "Tests green",
        at: 1_699_999_970_000,
      },
    ],
  };

  const view = render(
    React.createElement(FoxBriefingCard, {
      visualState: "attention",
      hasError: true,
      briefing,
      loading: false,
      error: null,
      onRefresh: () => { refreshed += 1; },
      onClose: () => { closed += 1; },
      onSelectSession: (sessionId, hostId) => jumps.push({ sessionId, hostId }),
    }),
  );

  const card = view.getByTestId("fox-briefing-card");
  assert.equal(card.getAttribute("data-card-type"), "fox.briefing");
  assert.ok(view.getByTestId("fox-briefing-partial").textContent?.includes("GPU Box"));
  assert.ok(view.getByTestId("fox-briefing-suppressed").textContent?.includes("2"));

  const rows = view.getByTestId("fox-briefing-list").querySelectorAll("button.fox-briefing-item");
  assert.equal(rows.length, 3);
  assert.equal(rows[0].getAttribute("data-briefing-kind"), "attention");
  assert.equal(rows[1].getAttribute("data-briefing-kind"), "error");
  assert.equal(rows[2].getAttribute("data-briefing-kind"), "deliverable");

  fireEvent.click(rows[1]);
  assert.deepEqual(jumps, [{ sessionId: "s-err", hostId: "node-2" }]);

  fireEvent.click(view.getByRole("button", { name: translate("fox.briefingRefresh") }));
  fireEvent.click(view.getByRole("button", { name: translate("fox.briefingClose") }));
  assert.equal(refreshed, 1);
  assert.equal(closed, 1);

  // Strictly read-only: only Refresh, Close, and item navigation buttons exist
  const allButtons = card.querySelectorAll("button");
  assert.equal(allButtons.length, 5);
  assert.equal(card.querySelectorAll("input, textarea, select").length, 0);
});

test("FoxBriefingCard supports per-item acknowledge and Mark-all-read dismissal when handlers provided", () => {
  const acked = [];
  let ackedAll = 0;

  const briefing = {
    generatedAt: 1_700_000_000_000,
    partial: false,
    offlineHosts: [],
    hosts: [{ hostId: "local", label: "This machine", status: "online", online: true, sessionCount: 1 }],
    counts: {
      totalSessions: 1,
      running: 0,
      awaitingInput: 0,
      deliverables: 1,
      errors: 0,
      suppressedTransientErrors: 0,
    },
    items: [
      {
        id: "done-9:completed",
        kind: "deliverable",
        sessionId: "s-9",
        hostId: "local",
        hostLabel: "This machine",
        sessionName: "tmp",
        cwd: "/tmp",
        summary: "Turn completed",
        at: 1_699_999_970_000,
      },
    ],
  };

  const view = render(
    React.createElement(FoxBriefingCard, {
      visualState: "done",
      hasError: false,
      briefing,
      loading: false,
      error: null,
      onRefresh: () => {},
      onClose: () => {},
      onSelectSession: () => {},
      onAcknowledgeItem: (item) => acked.push(item.id),
      onAcknowledgeAll: () => { ackedAll += 1; },
    }),
  );

  fireEvent.click(view.getByTestId("fox-briefing-ack-done-9:completed"));
  fireEvent.click(view.getByTestId("fox-briefing-ack-all"));
  assert.deepEqual(acked, ["done-9:completed"]);
  assert.equal(ackedAll, 1);
});

test("FoxPrimaryHeader renders minimalist welcome on new canvas and returns null once conversation has messages", async () => {
  const { FoxPrimaryHeader } = await import("./FoxPrimaryHeader.tsx");
  const inserted = [];

  const view = render(
    React.createElement(FoxPrimaryHeader, {
      visualState: "idle",
      hasError: false,
      statusLine: "Ready across workspaces",
      briefingOpen: false,
      briefingBadgeCount: 2,
      isNewConversation: true,
      workspaceCount: 4,
      onToggleBriefing: () => {},
      onOpenSettings: () => {},
      onOpenMemory: () => {},
      onInsertStarter: (p) => inserted.push(p),
    }),
  );

  const header = view.getByTestId("fox-primary-header");
  assert.ok(header);
  assert.ok(header.textContent?.includes(translate("fox.primary.workspaceScope", { count: 4 })));
  assert.ok(view.getByTestId("fox-starter-chips"));
  assert.equal(view.queryByTestId("fox-primary-new-thread"), null);
  fireEvent.click(view.getByText(translate("fox.primary.starterPrompt1")));

  assert.deepEqual(inserted, [translate("fox.primary.starterPrompt1")]);
  view.unmount();

  const activeView = render(
    React.createElement(FoxPrimaryHeader, {
      visualState: "idle",
      hasError: false,
      statusLine: "Ready across workspaces",
      briefingOpen: false,
      briefingBadgeCount: 0,
      isNewConversation: false,
      onToggleBriefing: () => {},
      onOpenSettings: () => {},
    }),
  );
  assert.equal(activeView.queryByTestId("fox-primary-header"), null);
  assert.equal(activeView.queryByTestId("fox-starter-chips"), null);
  assert.equal(activeView.container.innerHTML, "");
});
