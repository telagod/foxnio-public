import assert from "node:assert/strict";
import "../tests/setup-dom.mjs";
import test, { afterEach } from "node:test";
import React from "react";

const { act, cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");
const { FoxBrandButton } = await import("./FoxBrandButton.tsx");

afterEach(() => {
  cleanup();
});

test("FoxBrandButton renders merged FoxnioLogo SVG, reflects state/active, and triggers onClick", () => {
  let clicks = 0;
  const view = render(
    React.createElement(FoxBrandButton, {
      state: "idle",
      runningCount: 0,
      attentionCount: 0,
      deliverableCount: 0,
      offlineHostCount: 0,
      statusLine: "Ready across workspaces",
      active: true,
      appVersion: "0.7.4",
      onClick: () => { clicks += 1; },
    }),
  );

  const btn = view.getByTestId("topbar-fox-brand");
  assert.equal(btn.getAttribute("data-fox-state"), "idle");
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  assert.ok(btn.classList.contains("active"));
  assert.ok(btn.querySelector("svg[aria-label='FOXNIO logo']"));
  assert.equal(btn.querySelector("[data-testid='topbar-fox-badge']"), null);
  assert.equal(btn.querySelector(".shell-topbar-fox-orbit"), null);
  assert.equal(btn.querySelector("[data-testid='topbar-fox-done-dot']"), null);

  fireEvent.click(btn);
  assert.equal(clicks, 1);
});

test("FoxBrandButton renders attention badge counts, 9+ cap, error variant, and dot-only state", () => {
  const withCount = render(
    React.createElement(FoxBrandButton, {
      state: "attention",
      hasError: false,
      runningCount: 1,
      attentionCount: 3,
      deliverableCount: 0,
      offlineHostCount: 0,
      statusLine: "3 need your input",
      onClick: () => {},
    }),
  );
  const badge3 = withCount.getByTestId("topbar-fox-badge");
  assert.equal(badge3.textContent, "3");
  assert.ok(badge3.classList.contains("has-count"));
  assert.equal(badge3.classList.contains("is-error"), false);
  withCount.unmount();

  const capped = render(
    React.createElement(FoxBrandButton, {
      state: "attention",
      hasError: true,
      runningCount: 0,
      attentionCount: 14,
      deliverableCount: 0,
      offlineHostCount: 0,
      statusLine: "14 errors need attention",
      onClick: () => {},
    }),
  );
  const btnCapped = capped.getByTestId("topbar-fox-brand");
  assert.equal(btnCapped.getAttribute("data-fox-error"), "true");
  const badgeCapped = capped.getByTestId("topbar-fox-badge");
  assert.equal(badgeCapped.textContent, "9+");
  assert.ok(badgeCapped.classList.contains("has-count"));
  assert.ok(badgeCapped.classList.contains("is-error"));
  capped.unmount();

  const dotOnly = render(
    React.createElement(FoxBrandButton, {
      state: "attention",
      hasError: false,
      runningCount: 0,
      attentionCount: 0,
      deliverableCount: 0,
      offlineHostCount: 0,
      statusLine: "Needs attention",
      onClick: () => {},
    }),
  );
  const badgeDot = dotOnly.getByTestId("topbar-fox-badge");
  assert.equal(badgeDot.textContent, "");
  assert.equal(badgeDot.classList.contains("has-count"), false);
});

test("FoxBrandButton renders working orbit ring and done indicator dot", () => {
  const workingView = render(
    React.createElement(FoxBrandButton, {
      state: "working",
      runningCount: 2,
      attentionCount: 0,
      deliverableCount: 0,
      offlineHostCount: 0,
      statusLine: "2 active",
      onClick: () => {},
    }),
  );
  const workingBtn = workingView.getByTestId("topbar-fox-brand");
  assert.equal(workingBtn.getAttribute("data-fox-state"), "working");
  assert.ok(workingBtn.querySelector("svg.shell-topbar-fox-orbit rect"));
  assert.equal(workingBtn.querySelector("[data-testid='topbar-fox-done-dot']"), null);
  workingView.unmount();

  const doneView = render(
    React.createElement(FoxBrandButton, {
      state: "done",
      runningCount: 0,
      attentionCount: 0,
      deliverableCount: 2,
      offlineHostCount: 0,
      statusLine: "2 ready to review",
      onClick: () => {},
    }),
  );
  const doneBtn = doneView.getByTestId("topbar-fox-brand");
  assert.equal(doneBtn.getAttribute("data-fox-state"), "done");
  assert.ok(doneView.getByTestId("topbar-fox-done-dot"));
  assert.equal(doneBtn.querySelector("svg.shell-topbar-fox-orbit"), null);
});

test("FoxBrandButton opens bottom-placed hovercard with metrics/version and respects disableHoverCard", async () => {
  const view = render(
    React.createElement(FoxBrandButton, {
      state: "working",
      runningCount: 2,
      attentionCount: 1,
      deliverableCount: 4,
      offlineHostCount: 1,
      statusLine: "2 active",
      appVersion: "0.7.4",
      hoverDelayMs: 10,
      onClick: () => {},
    }),
  );

  const btn = view.getByTestId("topbar-fox-brand");
  const wrapper = btn.parentElement;
  assert.ok(wrapper);
  wrapper.getBoundingClientRect = () => ({
    left: 12,
    right: 40,
    top: 8,
    bottom: 36,
    width: 28,
    height: 28,
    x: 12,
    y: 8,
    toJSON() {},
  });

  fireEvent.pointerEnter(btn, { pointerType: "mouse" });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });

  await waitFor(() => {
    const hovercard = document.body.querySelector("[data-testid='topbar-fox-hovercard']");
    assert.ok(hovercard);
    const portal = hovercard.parentElement;
    assert.ok(portal);
    assert.equal(Number.parseFloat(portal.style.top), 44);
    assert.equal(Number.parseFloat(portal.style.left), 12);
    assert.ok(hovercard.textContent?.includes("2 active"));
    assert.ok(hovercard.textContent?.includes(`${translate("fox.metric.running")}: 2`));
    assert.ok(hovercard.textContent?.includes(`${translate("fox.metric.waiting")}: 1`));
    assert.ok(hovercard.textContent?.includes(`${translate("fox.metric.deliverables")}: 4`));
    assert.ok(hovercard.textContent?.includes("v0.7.4"));
    assert.ok(hovercard.textContent?.includes(translate("fox.status.partial", { offline: 1 })));
    assert.ok(hovercard.textContent?.includes(translate("fox.brandHoverHint")));
  });
  view.unmount();

  const disabledView = render(
    React.createElement(FoxBrandButton, {
      state: "idle",
      runningCount: 0,
      attentionCount: 0,
      deliverableCount: 0,
      offlineHostCount: 0,
      statusLine: "Ready across workspaces",
      disableHoverCard: true,
      hoverDelayMs: 10,
      onClick: () => {},
    }),
  );
  const disabledBtn = disabledView.getByTestId("topbar-fox-brand");
  fireEvent.pointerEnter(disabledBtn, { pointerType: "mouse" });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  assert.equal(document.body.querySelector("[data-testid='topbar-fox-hovercard']"), null);
});
