import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React from "react";
const { act, cleanup, fireEvent, render, waitFor, within } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");

const { FileViewer } = await import("./FileViewer.tsx");

const originalFetch = globalThis.fetch;
const originalWorker = globalThis.Worker;
const originalResizeObserver = globalThis.ResizeObserver;
const originalMatchMedia = window.matchMedia;

let resizeCallbacks = [];
let mockShellWidth = 640;

beforeEach(() => {
  resizeCallbacks = [];
  mockShellWidth = 640;
  globalThis.Worker = class { onmessage = null; onerror = null; postMessage() {} };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.ResizeObserver = class {
    constructor(cb) {
      this._cb = cb;
      resizeCallbacks.push(cb);
    }
    observe() {
      this._cb([{ contentRect: { width: mockShellWidth, height: 600 } }]);
    }
    disconnect() {}
    unobserve() {}
  };
});

afterEach(async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
    cleanup();
  });
  globalThis.fetch = originalFetch;
  globalThis.Worker = originalWorker;
  globalThis.ResizeObserver = originalResizeObserver;
  if (originalMatchMedia) window.matchMedia = originalMatchMedia;
  else delete window.matchMedia;
  localStorage.clear();
});

function setMockWidth(width) {
  mockShellWidth = width;
  for (const cb of resizeCallbacks) {
    cb([{ contentRect: { width, height: 600 } }]);
  }
}

test("line jump highlights target line in hold phase then fade phase, and clears immediately on wrap toggle", async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("/api/git/")) return Response.json({ supported: false });
    return Response.json({ content: lines, language: "text", size: lines.length });
  };

  const view = render(
    React.createElement(FileViewer, {
      filePath: "/ws/lines.txt",
      hostId: "local",
      cwd: "/ws",
      lineTarget: { startLine: 5, endLine: 6, nonce: 1 },
    }),
  );

  await waitFor(() => {
    const line5 = view.container.querySelector('.file-source-line[data-line-number="5"]');
    assert.equal(line5?.getAttribute("data-line-highlighted"), "hold");
  });

  const line6 = view.container.querySelector('.file-source-line[data-line-number="6"]');
  assert.equal(line6?.getAttribute("data-line-highlighted"), "hold");

  // Transition to fade phase after ~600ms
  await waitFor(
    () => {
      const line5 = view.container.querySelector('.file-source-line[data-line-number="5"]');
      assert.equal(line5?.getAttribute("data-line-highlighted"), "fade");
    },
    { timeout: 1400 },
  );

  // Toggling word wrap immediately clears the transient highlight
  fireEvent.click(view.getByRole("button", { name: translate("fileViewer.enableWordWrap") }));
  assert.equal(
    view.container.querySelector('.file-source-line[data-line-number="5"]')?.getAttribute("data-line-highlighted") ?? null,
    null,
  );
});

test("companion 3-tier tree switches across split/overlay/full, supports Esc & dotfiles toggle, and auto-collapses in narrow tier", async () => {
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.startsWith("/api/git/")) return Response.json({ supported: false });
    if (href.includes("type=list")) {
      const pathname = new URL(href, "http://localhost").pathname;
      if (pathname.endsWith("/ws/src")) {
        return Response.json({
          entries: [{ name: "main.ts", isDir: false, size: 12 }],
        });
      }
      return Response.json({
        entries: [
          { name: ".env", isDir: false, size: 10 },
          { name: "src", isDir: true, size: 0 },
          { name: "other.ts", isDir: false, size: 20 },
        ],
      });
    }
    return Response.json({ content: "const x = 1;", language: "typescript", size: 12 });
  };

  const opened = [];
  let treeOpen = true;
  let view;
  const makeViewerElement = (nextOpen) =>
    React.createElement(FileViewer, {
      filePath: "/ws/src/main.ts",
      hostId: "local",
      cwd: "/ws",
      companionTreeOpen: nextOpen,
      onCompanionTreeOpenChange: (v) => {
        treeOpen = v;
        view.rerender(makeViewerElement(v));
      },
      onOpenFile: (fp) => opened.push(fp),
    });
  view = render(makeViewerElement(treeOpen));

  // Split mode at >= 560px; hidden dotfiles hidden by default
  await waitFor(() => assert.ok(view.queryByText("other.ts")));
  assert.equal(view.container.querySelector("[data-companion-tier='split']") !== null, true);
  assert.equal(view.queryByText(".env"), null);

  // Dotfile toggle reveals .env
  fireEvent.click(view.getByRole("button", { name: translate("fileViewer.showHiddenFiles") }));
  await waitFor(() => assert.ok(view.queryByText(".env")));

  // Medium tier (400-559px) renders overlay
  act(() => setMockWidth(480));
  await waitFor(() => assert.ok(view.container.querySelector("[data-companion-tier='overlay']")));

  // Esc closes overlay and restores focus to tree toggle button
  const toggleBtn = view.getByRole("button", { name: translate("fileViewer.toggleCompanionTree") });
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => assert.equal(treeOpen, false));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(document.activeElement, toggleBtn);

  // Narrow tier (< 400px) renders full tree and auto-closes upon selecting a file
  act(() => {
    treeOpen = true;
    view.rerender(
      React.createElement(FileViewer, {
        filePath: "/ws/src/main.ts",
        hostId: "local",
        cwd: "/ws",
        companionTreeOpen: true,
        onCompanionTreeOpenChange: (next) => { treeOpen = next; },
        onOpenFile: (fp) => opened.push(fp),
      }),
    );
    setMockWidth(360);
  });
  await waitFor(() => assert.ok(view.container.querySelector("[data-companion-tier='full']")));
  fireEvent.click(view.getByText("other.ts"));
  assert.deepEqual(opened, ["/ws/other.ts"]);
  assert.equal(treeOpen, false);
});

test("multi-renderer selector distinguishes HTML safe vs sandbox preview and renders CSV tables while preserving scroll across deactivation", async () => {
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.startsWith("/api/git/")) return Response.json({ supported: false });
    if (href.includes("page.html")) {
      return Response.json({ content: "<h1>Hi</h1><script>1</script>", language: "html", size: 28 });
    }
    return Response.json({ content: "colA,colB\n1,2\n", language: "text", size: 14 });
  };

  const view = render(
    React.createElement(FileViewer, {
      filePath: "/ws/page.html",
      hostId: "local",
      cwd: "/ws",
    }),
  );

  const picker = await waitFor(() => {
    const el = view.container.querySelector('[role="combobox"].file-viewer-renderer-select');
    assert.ok(el);
    return el;
  });

  // Switch to Static safe preview -> iframe has sandbox=""
  fireEvent.click(picker);
  let listbox = await waitFor(() => within(document.body).getByRole("listbox"));
  const safeOption = within(listbox).getByRole("option", { name: translate("fileViewer.modeSafePreview") });
  fireEvent.pointerDown(safeOption, { pointerType: "mouse" });
  fireEvent.click(safeOption);
  await waitFor(() => {
    const iframe = view.container.querySelector("iframe");
    assert.equal(iframe?.getAttribute("sandbox"), "");
  });

  // Switch to Interactive sandbox preview -> iframe has sandbox="allow-scripts"
  fireEvent.click(picker);
  listbox = await waitFor(() => within(document.body).getByRole("listbox"));
  const sandboxOption = within(listbox).getByRole("option", { name: translate("fileViewer.modeSandboxPreview") });
  fireEvent.pointerDown(sandboxOption, { pointerType: "mouse" });
  fireEvent.click(sandboxOption);
  await waitFor(() => {
    const iframe = view.container.querySelector("iframe");
    assert.equal(iframe?.getAttribute("sandbox"), "allow-scripts");
  });

  // Scroll retention across active: false -> true
  const csvView = render(
    React.createElement(FileViewer, {
      filePath: "/ws/data.csv",
      hostId: "local",
      cwd: "/ws",
      active: true,
      initialScrollTop: 180,
    }),
  );
  await waitFor(() => assert.ok(csvView.container.querySelector("table.file-viewer-csv-table")));
  const scroller = csvView.container.querySelector(".file-viewer-content");
  assert.equal(scroller.scrollTop, 180);

  csvView.rerender(
    React.createElement(FileViewer, {
      filePath: "/ws/data.csv",
      hostId: "local",
      cwd: "/ws",
      active: false,
      initialScrollTop: 180,
    }),
  );
  csvView.rerender(
    React.createElement(FileViewer, {
      filePath: "/ws/data.csv",
      hostId: "local",
      cwd: "/ws",
      active: true,
      initialScrollTop: 180,
    }),
  );
  await waitFor(() => assert.equal(csvView.container.querySelector(".file-viewer-content")?.scrollTop, 180));
});

test("ImageViewer supports 25%-400% zoom and Fit, and renders SVGs strictly as <img> tags", () => {
  const view = render(
    React.createElement(FileViewer, {
      filePath: "/ws/logo.svg",
      hostId: "local",
      cwd: "/ws",
    }),
  );

  // Never inject raw SVG into DOM
  const img = view.container.querySelector("img");
  assert.ok(img);
  assert.equal(img.parentElement?.querySelector("svg") ?? null, null);
  assert.equal(img.getAttribute("data-zoom-mode"), "fit");

  fireEvent.click(view.getByRole("button", { name: translate("fileViewer.zoomIn") }));
  assert.equal(img.getAttribute("data-zoom-mode"), "manual");
  assert.equal(img.getAttribute("data-zoom-level"), "1.25");

  fireEvent.click(view.getByRole("button", { name: translate("fileViewer.zoomOut") }));
  assert.equal(img.getAttribute("data-zoom-level"), "1");

  fireEvent.click(view.getByRole("button", { name: translate("fileViewer.zoomFit") }));
  assert.equal(img.getAttribute("data-zoom-mode"), "fit");
});
