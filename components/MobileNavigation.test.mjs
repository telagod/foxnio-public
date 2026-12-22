import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { act, createElement } from "react";

const { cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { MobileNavigation } = await import("./MobileNavigation");
const root = document.documentElement;

afterEach(() => {
  cleanup();
  delete window.foxnioNavigation;
  delete window.webkit;
  root.removeAttribute("data-foxnio-ime");
  root.removeAttribute("style");
});

test("the web tabs are available before UIKit attaches and share the same selection", async () => {
  const taps = [];
  const view = render(createElement(MobileNavigation, { selected: "chat", onSelect: (tab) => taps.push(tab) }));
  assert.equal(root.dataset.mobileNav, "web");
  const tabs = view.getAllByRole("button");
  assert.equal(tabs[0].getAttribute("aria-current"), "page");
  fireEvent.click(tabs[1]);
  const states = [];
  window.webkit = { messageHandlers: { foxnioNavigation: { postMessage: (v) => states.push(JSON.parse(v)) } } };
  window.dispatchEvent(new Event("foxnio:native-ready"));
  assert.equal(root.dataset.mobileNav, "ios");
  assert.deepEqual(states.at(-1).labels, tabs.map((b) => b.textContent));
  assert.equal(states.at(-1).selected, 0);
  act(() => {
    window.dispatchEvent(new CustomEvent("foxnio:navigate", { detail: 2 }));
    window.dispatchEvent(new CustomEvent("foxnio:navigate", { detail: 4 }));
  });
  assert.deepEqual(taps, ["workspaces", "tools"]);
  for (const name of ["cmdp-dialog", "image-lightbox-dialog"]) {
    const dialog = document.createElement("dialog");
    dialog.className = name;
    document.body.append(dialog);
    await waitFor(() => assert.equal(states.at(-1).visible, false));
    dialog.remove();
    await waitFor(() => assert.equal(states.at(-1).visible, true));
  }
  view.unmount();
  assert.equal(root.dataset.mobileNav, undefined);
  assert.equal(states.at(-1).visible, false);
});

test("Android uses IME insets for visibility and restores the same tab with the new theme", async () => {
  let state;
  window.foxnioNavigation = { postMessage: (v) => { state = JSON.parse(v); } };
  render(createElement(MobileNavigation, { selected: "settings", onSelect() {} }));
  assert.equal(root.dataset.mobileNav, "android");
  root.toggleAttribute("data-foxnio-ime", true);
  await waitFor(() => assert.equal(state.visible, false));
  assert.equal(root.dataset.mobileNav, undefined);
  root.style.setProperty("--accent", "#ff804f");
  root.toggleAttribute("data-foxnio-ime", false);
  await waitFor(() => assert.equal(state.visible, true));
  assert.equal(state.selected, 3);
  assert.equal(state.accent, 0xff804f);
});
