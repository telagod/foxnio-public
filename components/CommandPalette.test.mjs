import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { act, cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { CommandPaletteMount } = await import("./CommandPaletteMount.tsx");
const { SessionSidebarRail } = await import("./SessionSidebar-rail.tsx");
const { SessionSidebar } = await import("./SessionSidebar.tsx");

const originalFetch = globalThis.fetch;
const originalResizeObserver = globalThis.ResizeObserver;
const originalMatchMedia = window.matchMedia;
const originalElementScrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  globalThis.CSS ??= { escape: (value) => value };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  globalThis.ResizeObserver = originalResizeObserver;
  if (originalMatchMedia) window.matchMedia = originalMatchMedia;
  else delete window.matchMedia;
  Element.prototype.scrollIntoView = originalElementScrollIntoView;
  localStorage.clear();
});

test("CommandPaletteMount unifies session search, NDJSON transcript search, and archived tab restore", async () => {
  const nowIso = new Date().toISOString();
  const activeSessions = [
    {
      id: "s-title",
      name: "Billing cleanup",
      cwd: "/srv/billing",
      modified: nowIso,
      messageCount: 4,
    },
    {
      id: "s-transcript",
      name: "General exploration",
      cwd: "/srv/auth",
      modified: nowIso,
      messageCount: 12,
    },
  ];
  const archivedSessions = [
    {
      key: "arch-1",
      id: "s-arch-1",
      name: "Old migration thread",
      cwd: "/srv/web",
      firstMessage: "Migrate auth tokens to PKCE",
      messageCount: 18,
      size: 4096,
      created: nowIso,
      modified: nowIso,
      archivedAt: nowIso,
      hostId: "local",
    },
  ];

  const restorePayloads = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith("/api/sessions/search")) {
      const stream = new ReadableStream({
        start(controller) {
          const line = `${JSON.stringify({ scores: { "s-transcript": 95 } })}\n`;
          controller.enqueue(new TextEncoder().encode(line));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
    }
    if (url.startsWith("/api/sessions/archive")) {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        restorePayloads.push(body);
        return new Response(JSON.stringify({ ok: true, sessionId: "s-arch-1" }), { status: 200 });
      }
      return new Response(JSON.stringify({ archives: archivedSessions }), { status: 200 });
    }
    if (url.startsWith("/api/sessions")) {
      return new Response(JSON.stringify({ sessions: activeSessions }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  const selectedSessions = [];
  const searchHighlights = [];
  const restoredIds = [];

  const view = render(
    React.createElement(CommandPaletteMount, {
      onSelectSession: (s) => selectedSessions.push(s.id),
      onNewSession: () => {},
      onSearchHighlight: (q) => searchHighlights.push(q),
      onArchiveRestored: (id) => restoredIds.push(id),
    }),
  );

  // 1. Open unified palette on default "all" tab via custom event
  act(() => {
    window.dispatchEvent(new CustomEvent("omp:open-command-palette", { detail: { tab: "all" } }));
  });

  // First open also imports the palette chunk.
  await view.findByRole("dialog", {}, { timeout: 4000 });
  assert.equal(view.queryByTestId("command-palette-tab-messages"), null);

  const inputEl = document.body.querySelector("[data-testid='command-palette-input']");
  assert.ok(inputEl);

  // 2. Type query -> triggers debounced /api/sessions/search NDJSON stream & surfaces transcript match badge
  fireEvent.change(inputEl, { target: { value: "pkce" } });

  await waitFor(() => {
    const matchItem = document.body.querySelector("[data-testid='command-palette-session-s-transcript']");
    assert.ok(matchItem, "transcript-matched session renders");
    assert.match(matchItem.textContent ?? "", /Message match/);
  });

  fireEvent.click(document.body.querySelector("[data-testid='command-palette-session-s-transcript']"));
  assert.deepEqual(selectedSessions, ["s-transcript"]);
  assert.deepEqual(searchHighlights, ["pkce"]);

  // 3. Re-open directly on the "archived" tab and restore an archived session
  act(() => {
    window.dispatchEvent(new CustomEvent("omp:open-command-palette", { detail: { tab: "archived" } }));
  });

  await waitFor(() => {
    const archivedTab = document.body.querySelector("[data-testid='command-palette-tab-archived']");
    assert.ok(archivedTab);
    assert.equal(archivedTab.getAttribute("aria-selected"), "true");
    assert.ok(document.body.querySelector("[data-testid='command-palette-archive-arch-1']"));
  });

  await act(async () => {
    fireEvent.click(document.body.querySelector("[data-testid='command-palette-restore-arch-1']"));
  });

  assert.deepEqual(restorePayloads, [{ key: "arch-1", hostId: "local" }]);
  assert.deepEqual(restoredIds, ["s-arch-1"]);
});

test("SessionSidebarRail and expanded unifiedTopBar sidebar omit duplicate Search and Archive buttons", () => {
  const railView = render(
    React.createElement(SessionSidebarRail, {
      onExpandSidebar: () => {},
      onAddWorkspace: () => {},
      onOpenSettings: () => {},
      hideTopToggle: true,
    }),
  );

  assert.equal(railView.queryByLabelText(/Quick search/i), null);
  assert.equal(railView.queryByLabelText(/Archived Sessions/i), null);
  cleanup();

  const sidebarHtml = renderToStaticMarkup(
    React.createElement(SessionSidebar, {
      selectedSessionId: null,
      onSelectSession: () => {},
      addProjectOpen: false,
      setAddProjectOpen: () => {},
      unifiedTopBar: true,
    }),
  );

  assert.equal(sidebarHtml.includes("sidebar-session-search"), false);
  assert.equal(sidebarHtml.includes('aria-label="Archived Sessions"'), false);
});

test("message search keeps the local scope, pages empty slices and opens the matched entry", async () => {
  const queries = [];
  const selected = [];
  const highlights = [];
  globalThis.fetch = async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/app-info") return Response.json({ capabilities: { messageSearch: true } });
    if (url.pathname === "/api/sessions") return Response.json({ sessions: [
      { id: "s1", hostId: "remote", name: "Other host", modified: new Date().toISOString() },
      { id: "s1", hostId: "local", name: "Project", modified: new Date().toISOString() },
    ] });
    if (url.pathname === "/api/sessions/archive") return Response.json({ archives: [] });
    if (url.pathname === "/api/sessions/messages/search") {
      queries.push([url.searchParams.get("q"), url.searchParams.get("cursor")]);
      const more = !url.searchParams.has("cursor");
      return Response.json({ scope: "local", partial: more, cursor: more ? "next" : null, skippedFiles: 0,
        results: more ? [] : [{ sessionId: "s1", entryId: "e2", snippet: "👋 a+b result", matchStart: 3, matchEnd: 6, role: "user" }] });
    }
    throw new Error("Unexpected request " + url.pathname);
  };
  const view = render(React.createElement(CommandPaletteMount, {
    onNewSession: () => {}, onSelectSession: (s) => selected.push(s.hostId),
    onSearchHighlight: (q, hit) => highlights.push([q, hit]),
  }));
  act(() => { window.dispatchEvent(new CustomEvent("omp:open-command-palette", { detail: { tab: "messages" } })); });
  const node = (s) => document.body.querySelector(s);
  const messages = await view.findByTestId("command-palette-tab-messages", {}, { timeout: 4000 });
  assert.equal(messages.getAttribute("aria-selected"), "true");
  fireEvent.change(node('[data-testid="command-palette-input"]'), { target: { value: "a+b" } });
  await waitFor(() => assert.ok(node(".cmdp-message-more")));
  assert.equal(node('[data-testid="command-palette-empty"]'), null);
  fireEvent.click(node(".cmdp-message-more"));
  await waitFor(() => assert.equal(node(".cmdp-message mark")?.textContent, "a+b"));
  assert.deepEqual(queries, [["a+b", null], ["a+b", "next"]]);
  fireEvent.click(node(".cmdp-message"));
  assert.deepEqual(selected, ["local"]);
  assert.deepEqual(highlights, [['"a+b"', { sessionId: "s1", entryId: "e2", ordinal: 0 }]]);
});
