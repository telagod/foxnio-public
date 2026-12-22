import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { createElement } from "react";

const { cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { MobileNavigation } = await import("./MobileNavigation");
const root = document.documentElement;
const visible = () => root.hasAttribute("data-mobile-nav");

afterEach(() => {
  cleanup();
  root.removeAttribute("data-foxnio-ime");
});

test("one set of tabs handles selection in the browser and installed app", () => {
  const taps = [];
  const nav = (selected) => createElement(MobileNavigation, { selected, onSelect: (tab) => taps.push(tab) });
  const view = render(nav("chat"));
  const tabs = view.getAllByRole("button");
  assert.equal(tabs.length, 4);
  assert.equal(tabs[0].getAttribute("aria-current"), "page");
  for (const tab of tabs) fireEvent.click(tab);
  assert.deepEqual(taps, ["chat", "workspaces", "tools", "settings"]);
  view.rerender(nav("tools"));
  assert.equal(tabs[0].getAttribute("aria-current"), null);
  assert.equal(tabs[2].getAttribute("aria-current"), "page");
  assert.equal(visible(), true);
  view.unmount();
  assert.equal(visible(), false);
});

test("full-screen overlays release the reserved bar space until dismissed", async () => {
  render(createElement(MobileNavigation, { selected: "chat", onSelect() {} }));
  for (const name of ["cmdp-dialog", "image-lightbox-dialog", "composer-editor-overlay"]) {
    const dialog = document.createElement("dialog");
    dialog.className = name;
    document.body.append(dialog);
    await waitFor(() => assert.equal(visible(), false));
    dialog.remove();
    await waitFor(() => assert.equal(visible(), true));
  }
});

test("Tools shows unread notifications without changing tab selection", () => {
  const nav = (unread) => createElement(MobileNavigation, { selected: "chat", unread, onSelect() {} });
  const view = render(nav(100));
  const [chat, , tools] = view.getAllByRole("button");
  assert.equal(tools.querySelector(".panel-opener-badge").textContent, "99+");
  assert.match(tools.getAttribute("aria-description"), /100/);
  view.rerender(nav(4));
  assert.equal(chat.getAttribute("aria-current"), "page");
  assert.equal(tools.querySelector(".panel-opener-badge").textContent, "4");
  view.rerender(nav(0));
  assert.equal(tools.getAttribute("aria-description"), null);
  assert.equal(tools.querySelector(".panel-opener-badge"), null);
});

test("system keyboard insets hide and restore the same tab while the editor retains focus", async () => {
  const view = render(createElement(MobileNavigation, { selected: "settings", onSelect() {} }));
  const editor = document.createElement("textarea");
  document.body.append(editor);
  try {
    editor.focus();
    assert.equal(visible(), true);
    root.toggleAttribute("data-foxnio-ime", true);
    await waitFor(() => assert.equal(visible(), false));
    root.toggleAttribute("data-foxnio-ime", false);
    await waitFor(() => assert.equal(visible(), true));
    assert.equal(view.getAllByRole("button")[3].getAttribute("aria-current"), "page");
    assert.equal(document.activeElement, editor);
  } finally {
    editor.remove();
  }
});
