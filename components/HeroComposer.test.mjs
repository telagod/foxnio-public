import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import React from "react";
import test from "node:test";
import { clearDraft } from "../lib/draft-store.ts";

const { act, cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { ChatWindow } = await import("./ChatWindow.tsx");

test("Resident Composer transitions Hero -> Active on first message without unmounting ChatInput textarea", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWorker = globalThis.Worker;
  const originalSharedWorker = globalThis.SharedWorker;
  const originalMatchMedia = window.matchMedia;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalScrollTo = Element.prototype.scrollTo;
  const originalScrollIntoView = Element.prototype.scrollIntoView;

  const createdSessionId = "hero-zero-remount-session";
  const workers = [];
  class FakeWorker {
    onmessage = null;
    constructor() { workers.push(this); }
    postMessage(message) {
      if (message.op === "open" && message.channel?.kind === "session") {
        setTimeout(() => {
          this.onmessage?.({ data: { id: message.id, type: "open" } });
          this.onmessage?.({
            data: {
              id: message.id,
              type: "message",
              data: JSON.stringify({ type: "connected", web: { streamId: `s-${message.id}`, sequence: 0 } }),
            },
          });
        }, 0);
      }
    }
  }

  globalThis.Worker = FakeWorker;
  globalThis.SharedWorker = undefined;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  Element.prototype.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};

  const createdPayloads = [];
  let commandCalls = 0;

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/models") return Response.json({ models: [{ provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" }] });
    if (url.pathname === "/api/omp-settings") return Response.json({ settings: {} });
    if (url.pathname === "/api/agent/new" && init.method === "POST") {
      createdPayloads.push(JSON.parse(init.body));
      return Response.json({ success: true, sessionId: createdSessionId, hostId: "local", cwd: "/work/hero-repo", data: {} });
    }
    if (url.pathname === `/api/agent/${createdSessionId}` && init.method === "POST") {
      commandCalls += 1;
      return Response.json({ success: true });
    }
    if (url.pathname === `/api/sessions/${createdSessionId}/state`) {
      return Response.json({ running: true, messageCount: 1 });
    }
    return Response.json({});
  };

  t.after(() => {
    cleanup();
    clearDraft("new:/work/hero-repo");
    clearDraft(createdSessionId);
    globalThis.fetch = originalFetch;
    globalThis.Worker = originalWorker;
    globalThis.SharedWorker = originalSharedWorker;
    globalThis.ResizeObserver = originalResizeObserver;
    window.matchMedia = originalMatchMedia;
    Element.prototype.scrollTo = originalScrollTo;
    Element.prototype.scrollIntoView = originalScrollIntoView;
  });

  const view = render(React.createElement(ChatWindow, {
    session: null,
    newSessionCwd: "/work/hero-repo",
    onSessionCreated() {},
  }));

  await waitFor(() => {
    const root = view.container.querySelector(".chat-window-layout");
    assert.equal(root?.getAttribute("data-chat-phase"), "hero");
  });

  const heroTextarea = view.container.querySelector("textarea");
  assert.ok(heroTextarea, "expected ChatInput textarea inside Hero dock");

  await act(async () => {
    fireEvent.change(heroTextarea, { target: { value: "Hello Resident Composer" } });
    fireEvent.keyDown(heroTextarea, { key: "Enter" });
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

  await waitFor(() => {
    const root = view.container.querySelector(".chat-window-layout");
    assert.equal(root?.getAttribute("data-chat-phase"), "active");
  });

  const activeTextarea = view.container.querySelector("textarea");
  assert.ok(activeTextarea, "expected ChatInput textarea after docking into active phase");
  assert.equal(activeTextarea, heroTextarea, "ChatInput textarea DOM node must NOT unmount/remount across Hero -> Active");
  assert.equal(createdPayloads.length, 1);
  assert.ok(commandCalls >= 1);
});

test("Hero stage uses safe scroll alignment and hideDefaultHeroIntro omits default brand before topExtension", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWorker = globalThis.Worker;
  const originalSharedWorker = globalThis.SharedWorker;
  const originalMatchMedia = window.matchMedia;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalScrollTo = Element.prototype.scrollTo;
  const originalScrollIntoView = Element.prototype.scrollIntoView;

  const createdSessionId = "fox-hero-zero-remount-session";
  class FakeWorker {
    onmessage = null;
    postMessage(message) {
      if (message.op === "open" && message.channel?.kind === "session") {
        setTimeout(() => {
          this.onmessage?.({ data: { id: message.id, type: "open" } });
          this.onmessage?.({
            data: {
              id: message.id,
              type: "message",
              data: JSON.stringify({ type: "connected", web: { streamId: `s-${message.id}`, sequence: 0 } }),
            },
          });
        }, 0);
      }
    }
  }

  globalThis.Worker = FakeWorker;
  globalThis.SharedWorker = undefined;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  Element.prototype.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/models") return Response.json({ models: [{ provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" }] });
    if (url.pathname === "/api/omp-settings") return Response.json({ settings: {} });
    if (url.pathname === "/api/agent/new" && init.method === "POST") {
      return Response.json({ success: true, sessionId: createdSessionId, hostId: "local", cwd: "/work/fox-repo", data: {} });
    }
    if (url.pathname === `/api/agent/${createdSessionId}` && init.method === "POST") {
      return Response.json({ success: true });
    }
    if (url.pathname === `/api/sessions/${createdSessionId}/state`) {
      return Response.json({ running: true, messageCount: 1 });
    }
    return Response.json({});
  };

  t.after(() => {
    cleanup();
    clearDraft("new:/work/fox-repo");
    clearDraft(createdSessionId);
    globalThis.fetch = originalFetch;
    globalThis.Worker = originalWorker;
    globalThis.SharedWorker = originalSharedWorker;
    globalThis.ResizeObserver = originalResizeObserver;
    window.matchMedia = originalMatchMedia;
    Element.prototype.scrollTo = originalScrollTo;
    Element.prototype.scrollIntoView = originalScrollIntoView;
  });

  const view = render(React.createElement(ChatWindow, {
    session: null,
    newSessionCwd: "/work/fox-repo",
    hideDefaultHeroIntro: true,
    topExtension: React.createElement("div", { "data-testid": "fox-hero-ext" }, "FOX Primary Header"),
    newSessionWorkspace: React.createElement("div", { className: "new-session-workspace is-compact", "data-testid": "compact-ws" }, "fox-repo"),
    onSessionCreated() {},
  }));

  await waitFor(() => {
    assert.ok(view.container.querySelector(".chat-hero-stage"));
  });

  const heroStage = view.container.querySelector(".chat-hero-stage");
  const heroInner = view.container.querySelector(".chat-hero-inner");
  const bottomSpacer = view.container.querySelector(".chat-hero-bottom-spacer");

  assert.equal(heroStage?.style.justifyContent, "flex-start");
  assert.match(heroStage?.style.flex ?? "", /auto/);
  assert.equal(heroInner?.style.marginTop, "auto");
  assert.ok(bottomSpacer?.style.minHeight === "0px" || bottomSpacer?.style.minHeight === "0");

  assert.equal(view.container.querySelector(".empty-chat-brand"), null);
  assert.equal(view.container.querySelector(".empty-session-intro"), null);

  const ext = view.container.querySelector('[data-testid="fox-hero-ext"]');
  const ws = view.container.querySelector('[data-testid="compact-ws"]');
  assert.ok(ext && ws);
  assert.ok(
    Boolean(ext.compareDocumentPosition(ws) & Node.DOCUMENT_POSITION_FOLLOWING),
    "topExtension must precede compact newSessionWorkspace when hideDefaultHeroIntro is true",
  );

  const heroTextarea = view.container.querySelector("textarea");
  assert.ok(heroTextarea);

  await act(async () => {
    fireEvent.change(heroTextarea, { target: { value: "Talk to Primary FOX" } });
    fireEvent.keyDown(heroTextarea, { key: "Enter" });
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

  await waitFor(() => {
    assert.equal(view.container.querySelector(".chat-window-layout")?.getAttribute("data-chat-phase"), "active");
  });

  assert.equal(view.container.querySelector("textarea"), heroTextarea, "textarea must survive Hero -> Active with hideDefaultHeroIntro");
});
