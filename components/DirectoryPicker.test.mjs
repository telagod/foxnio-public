import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import React from "react";
import test from "node:test";
import { translate } from "../lib/i18n/index.tsx";

const { act, cleanup, fireEvent, render, screen, waitFor, within } = await import("@testing-library/react/pure.js");
const { DirectoryPicker } = await import("./DirectoryPicker.tsx");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("DirectoryPicker Miller two-column flow: select, preview, deselect, step-forward, draft guard, and collapsed aux sections", async () => {
  const originalFetch = globalThis.fetch;
  const trees = {
    "/home/user": {
      path: "/home/user",
      parentPath: "/home",
      directories: [
        { name: "alpha", path: "/home/user/alpha" },
        { name: "beta", path: "/home/user/beta" },
      ],
    },
    "/home/user/alpha": {
      path: "/home/user/alpha",
      parentPath: "/home/user",
      directories: [
        { name: "packages", path: "/home/user/alpha/packages" },
        { name: "docs", path: "/home/user/alpha/docs" },
      ],
    },
    "/home/user/alpha/packages": {
      path: "/home/user/alpha/packages",
      parentPath: "/home/user/alpha",
      directories: [],
    },
  };
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/cwd/picker") return Response.json({ available: false });
    if (url.pathname === "/api/cwd/browse") {
      const target = url.searchParams.get("path") ?? "/home/user";
      return Response.json(trees[target] ?? { path: target, parentPath: "/home", directories: [] });
    }
    return Response.json({});
  };

  try {
    render(React.createElement(DirectoryPicker, {
      onCancel() {},
      onSelect() {},
      host: { id: "local", name: "This machine" },
    }));

    const pathInput = await screen.findByLabelText(translate("directoryPicker.pathPlaceholder"));
    await waitFor(() => assert.equal(pathInput.value, "/home/user"));

    // Clone and launch config sections start collapsed by default.
    assert.equal(document.querySelector(".directory-picker-clone-url"), null);
    assert.equal(document.querySelector(".directory-picker-profile"), null);

    // Click alpha in left column -> highlights alpha, updates pathInput, and previews its children in right column.
    const miller = document.querySelector(".directory-picker-miller");
    assert.ok(miller);
    const alphaBtn = await within(miller).findByTitle("/home/user/alpha");
    fireEvent.click(alphaBtn);
    await waitFor(() => assert.equal(pathInput.value, "/home/user/alpha"));
    const packagesBtn = await within(miller).findByTitle("/home/user/alpha/packages");
    assert.ok(packagesBtn);

    // Clicking selected alpha again deselects back to currentPath.
    fireEvent.click(within(miller).getByTitle("/home/user/alpha"));
    await waitFor(() => assert.equal(pathInput.value, "/home/user"));
    assert.equal(within(miller).queryByTitle("/home/user/alpha/packages"), null);

    // Re-select alpha then click preview child `packages` in right column -> steps forward cleanly.
    fireEvent.click(within(miller).getByTitle("/home/user/alpha"));
    fireEvent.click(await within(miller).findByTitle("/home/user/alpha/packages"));
    await waitFor(() => assert.equal(pathInput.value, "/home/user/alpha/packages"));

    // Editing path input without submitting disables primary confirm button ("Select this folder").
    const selectBtn = screen.getByRole("button", { name: translate("directoryPicker.selectThisFolder") });
    assert.equal(selectBtn.disabled, false);
    fireEvent.change(pathInput, { target: { value: "/home/user/uncommitted-edit" } });
    assert.equal(selectBtn.disabled, true);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("DirectoryPicker drops stale out-of-order browse responses", async () => {
  const originalFetch = globalThis.fetch;
  const slowSlow = deferred();
  let browseCalls = 0;

  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/cwd/picker") return Response.json({ available: false });
    if (url.pathname === "/api/cwd/browse") {
      browseCalls += 1;
      const requested = url.searchParams.get("path");
      if (!requested) {
        return Response.json({
          path: "/root",
          parentPath: "/",
          directories: [
            { name: "slow-dir", path: "/root/slow-dir" },
            { name: "fast-dir", path: "/root/fast-dir" },
          ],
        });
      }
      if (requested === "/root/slow-dir") {
        await slowSlow.promise;
        return Response.json({ path: "/root/slow-dir", parentPath: "/root", directories: [] });
      }
      if (requested === "/root/fast-dir") {
        return Response.json({ path: "/root/fast-dir", parentPath: "/root", directories: [] });
      }
    }
    return Response.json({});
  };

  try {
    render(React.createElement(DirectoryPicker, {
      onCancel() {},
      onSelect() {},
      host: { id: "local", name: "This machine" },
    }));

    const pathInput = await screen.findByLabelText(translate("directoryPicker.pathPlaceholder"));
    await waitFor(() => assert.equal(pathInput.value, "/root"));

    // Navigate via form submission: slow request first, then immediately navigate to fast-dir.
    fireEvent.change(pathInput, { target: { value: "/root/slow-dir" } });
    fireEvent.click(screen.getByRole("button", { name: translate("directoryPicker.go") }));
    fireEvent.change(pathInput, { target: { value: "/root/fast-dir" } });
    fireEvent.click(screen.getByRole("button", { name: translate("directoryPicker.go") }));

    await waitFor(() => assert.equal(pathInput.value, "/root/fast-dir"));

    // Now resolve stale request; fast-dir must win.
    await act(async () => {
      slowSlow.resolve();
      await Promise.resolve();
    });
    assert.equal(pathInput.value, "/root/fast-dir");
    assert.ok(browseCalls >= 3);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("DirectoryPicker inline New folder validates names, surfaces 409 inline, closes only subdialog on Esc, and selects without registering", async () => {
  const originalFetch = globalThis.fetch;
  let onSelectCalled = 0;
  let onCancelCalled = 0;
  const dirs = [{ name: "existing", path: "/work/existing" }];

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/cwd/picker") return Response.json({ available: false });
    if (url.pathname === "/api/cwd/browse" && (!init.method || init.method === "GET")) {
      return Response.json({ path: "/work", parentPath: "/", directories: [...dirs] });
    }
    if (url.pathname === "/api/cwd/browse" && init.method === "POST") {
      const body = JSON.parse(init.body);
      if (body.name === "conflict") {
        return Response.json({ error: "Already exists", code: "directory_exists" }, { status: 409 });
      }
      const created = { name: body.name, path: `/work/${body.name}` };
      dirs.push(created);
      return Response.json(created, { status: 201 });
    }
    return Response.json({});
  };

  try {
    render(React.createElement(DirectoryPicker, {
      onCancel() { onCancelCalled += 1; },
      onSelect() { onSelectCalled += 1; },
      host: { id: "local", name: "This machine" },
    }));

    const pathInput = await screen.findByLabelText(translate("directoryPicker.pathPlaceholder"));
    await waitFor(() => assert.equal(pathInput.value, "/work"));

    const newFolderTrigger = screen.getByRole("button", { name: translate("directoryPicker.newFolder") });
    fireEvent.click(newFolderTrigger);

    // Subdialog renders parent context and Escape closes only the subdialog, returning focus to trigger.
    const subdialog = await screen.findByRole("dialog", { name: translate("directoryPicker.newFolderTitle") });
    assert.ok(subdialog.textContent.includes("/work"));
    assert.ok(subdialog.textContent.includes("This machine"));
    fireEvent.keyDown(subdialog, { key: "Escape" });
    await waitFor(() => assert.equal(screen.queryByRole("dialog", { name: translate("directoryPicker.newFolderTitle") }), null));
    assert.equal(onCancelCalled, 0, "Esc in subdialog must not cancel the outer DirectoryPicker");

    // Reopen and test invalid name + 409 recovery + successful empty folder creation.
    fireEvent.click(newFolderTrigger);
    const nameInput = await screen.findByLabelText(translate("directoryPicker.newFolderNameLabel"));
    const createBtn = screen.getByRole("button", { name: translate("directoryPicker.newFolderCreate") });

    fireEvent.change(nameInput, { target: { value: "bad/name" } });
    fireEvent.click(createBtn);
    assert.equal((await screen.findByRole("alert")).textContent, translate("errors.invalid_directory_name"));

    fireEvent.change(nameInput, { target: { value: "conflict" } });
    fireEvent.click(createBtn);
    await waitFor(() => assert.ok(screen.getByRole("alert")));

    fireEvent.change(nameInput, { target: { value: "fresh-app" } });
    fireEvent.click(createBtn);

    await waitFor(() => assert.equal(pathInput.value, "/work/fresh-app"));
    assert.equal(onSelectCalled, 0, "creating a folder must not auto-register it as a workspace");
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});
