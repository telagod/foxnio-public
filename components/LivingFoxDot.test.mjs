import assert from "node:assert/strict";
import "../tests/setup-dom.mjs";
import test, { afterEach } from "node:test";
import React from "react";

const { cleanup, render } = await import("@testing-library/react/pure.js");
const { LivingFoxDot } = await import("./LivingFoxDot.tsx");

afterEach(() => {
  cleanup();
});

test("LivingFoxDot renders all 5 states and four canonical sizes sharply", () => {
  const states = ["idle", "reading", "working", "attention", "done"];
  const sizes = [16, 20, 26, 44];

  for (const state of states) {
    const size = sizes[states.indexOf(state) % sizes.length];
    const view = render(React.createElement(LivingFoxDot, { state, size, label: `FOX ${state}` }));
    const root = view.getByTestId("living-fox-dot");
    assert.equal(root.getAttribute("data-fox-state"), state);
    assert.equal(root.getAttribute("role"), "img");
    assert.equal(root.getAttribute("aria-label"), `FOX ${state}`);
    assert.equal(root.style.width, `${size}px`);
    assert.equal(root.style.height, `${size}px`);

    const svg = root.querySelector("svg");
    assert.ok(svg);
    assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
    assert.ok(svg.querySelector(".fox-dot-silhouette"));
    assert.equal(svg.querySelectorAll(".fox-dot-eye").length, 2);

    if (state === "working") assert.ok(svg.querySelector(".fox-dot-orbit"));
    else assert.equal(svg.querySelector(".fox-dot-orbit"), null);

    if (state === "attention") assert.ok(svg.querySelector(".fox-dot-status-badge"));
    if (state === "done") assert.ok(svg.querySelector(".fox-dot-done-check"));
    view.unmount();
  }
});

test("LivingFoxDot renders error badge when hasError is set and enforces safe persona tokens", () => {
  const view = render(
    React.createElement(LivingFoxDot, {
      state: "attention",
      hasError: true,
      persona: { slug: "researcher", accentToken: "--status-warning" },
    }),
  );
  const root = view.getByTestId("living-fox-dot");
  assert.equal(root.getAttribute("data-fox-error"), "true");
  assert.equal(root.getAttribute("data-fox-persona"), "researcher");
  assert.equal(root.getAttribute("aria-hidden"), "true");
  assert.equal(root.style.getPropertyValue("--fox-dot-accent"), "var(--status-warning)");
  assert.ok(root.querySelector(".fox-dot-status-error"));
  view.unmount();

  const unsafeView = render(
    React.createElement(LivingFoxDot, {
      state: "idle",
      persona: { slug: "unsafe", accentToken: "red; background:url(x)" },
    }),
  );
  const unsafeRoot = unsafeView.getByTestId("living-fox-dot");
  assert.equal(unsafeRoot.style.getPropertyValue("--fox-dot-accent"), "");
});
