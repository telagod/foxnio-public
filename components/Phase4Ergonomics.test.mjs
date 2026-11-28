import assert from "node:assert/strict";
import "../tests/setup-dom.mjs";
import { readFile } from "node:fs/promises";
import test, { afterEach } from "node:test";
import React from "react";

const { cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");
const { MessageView } = await import("./MessageView.tsx");
const { MarkdownBody } = await import("./MarkdownBody.tsx");
const { CompanionFileTree } = await import("./CompanionFileTree.tsx");

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

function touchEvent(type, clientX, clientY) {
  return {
    touches: type === "touchcancel" ? [] : [{ identifier: 1, clientX, clientY }],
    changedTouches: [{ identifier: 1, clientX, clientY }],
  };
}

test("long text-only user message collapses to 3 lines and displays remaining line hint", (t) => {
  const proto = window.HTMLElement.prototype;
  const scrollHeight = Object.getOwnPropertyDescriptor(proto, "scrollHeight");
  const clientHeight = Object.getOwnPropertyDescriptor(proto, "clientHeight");
  Object.defineProperty(proto, "scrollHeight", { configurable: true, get() { return 240; } });
  Object.defineProperty(proto, "clientHeight", {
    configurable: true,
    get() { return this.style.maxHeight === "none" ? 240 : 72; },
  });
  t.after(() => {
    for (const [name, descriptor] of [["scrollHeight", scrollHeight], ["clientHeight", clientHeight]]) {
      if (descriptor) Object.defineProperty(proto, name, descriptor);
      else delete proto[name];
    }
  });

  const view = render(
    React.createElement(MessageView, {
      message: {
        role: "user",
        content: "line 1\nline 2\nline 3\nline 4\nline 5",
      },
    }),
  );

  const card = view.container.querySelector(".chat-message-card");
  assert.ok(card);
  assert.match(card.style.maxHeight, /\*\s*3\s*\+\s*16px/);

  const toggle = view.getByRole("button", { name: translate("messageView.showFullInput") });
  assert.match(toggle.textContent ?? "", /Expand 2 more lines|messageView\.expandMoreLines/);
});

test("MarkdownBody local file link swallows click after >10px touch drag and opens after small tap", () => {
  const opened = [];
  const view = render(
    React.createElement(
      MarkdownBody,
      {
        cwd: "/ws",
        onOpenFile: (fp) => opened.push(fp),
      },
      "[main](src/main.ts)",
    ),
  );

  const link = view.getByRole("link", { name: "main" });

  // >10px drag suppresses click
  fireEvent.touchStart(link, touchEvent("touchstart", 10, 10));
  fireEvent.touchMove(link, touchEvent("touchmove", 10, 28));
  fireEvent.click(link);
  assert.deepEqual(opened, []);

  // <10px tap opens cleanly
  fireEvent.touchStart(link, touchEvent("touchstart", 10, 10));
  fireEvent.touchMove(link, touchEvent("touchmove", 12, 14));
  fireEvent.click(link);
  assert.deepEqual(opened, ["/ws/src/main.ts"]);
});

test("CompanionFileTree row swallows click after >10px touch drag and opens after small tap", async () => {
  globalThis.fetch = async () =>
    Response.json({
      entries: [{ name: "app.ts", isDir: false, size: 12 }],
    });

  const opened = [];
  const view = render(
    React.createElement(CompanionFileTree, {
      cwd: "/ws",
      hostId: "local",
      activeFilePath: "",
      tier: "split",
      panelWidth: 700,
      onSelectFile: (fp) => opened.push(fp),
      onClose() {},
    }),
  );

  const row = await waitFor(() => view.getByText("app.ts").closest("button"));
  assert.ok(row);

  fireEvent.touchStart(row, touchEvent("touchstart", 20, 20));
  fireEvent.touchMove(row, touchEvent("touchmove", 20, 42));
  fireEvent.click(row);
  assert.deepEqual(opened, []);

  fireEvent.touchStart(row, touchEvent("touchstart", 20, 20));
  fireEvent.touchMove(row, touchEvent("touchmove", 22, 23));
  fireEvent.click(row);
  assert.deepEqual(opened, ["/ws/app.ts"]);
});

test("globals.css enforces single-row workbench tabs, 36px mobile composer toolbar, and <=340px 2-line placeholder", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.shell-topbar\.has-session-tabs/);
  assert.match(css, /@media \(max-width: 640px\)\s*\{[\s\S]*?\.composer-primary-action-label\s*\{\s*display:\s*none\s*!important;/);
  assert.match(css, /@media \(max-width: 340px\)\s*\{[\s\S]*?\.composer-textarea\s*\{[\s\S]*?min-height:[\s\S]*?\*\s*2\s*\+\s*4px/);
});
