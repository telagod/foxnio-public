import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import React from "react";
const { act, cleanup, fireEvent, render, waitFor } = await import("@testing-library/react/pure.js");
const { translate } = await import("@/lib/i18n");

const { TurnChangedFilesCard } = await import("./TurnChangedFilesCard.tsx");

afterEach(cleanup);

function makeChangedFile(index) {
  return {
    filePath: `/ws/src/file-${index}.ts`,
    relativePath: `src/file-${index}.ts`,
    fileName: `file-${index}.ts`,
    action: "modified",
    patch: `--- a/src/file-${index}.ts\n+++ b/src/file-${index}.ts\n@@ -1 +1 @@\n-old-${index}\n+new-${index}\n`,
    additions: 1,
    deletions: 1,
    isBinary: false,
  };
}

test("TurnChangedFilesCard shows single-line summary for 1 file and triggers diff hover preview after delay", async () => {
  const diffs = [];
  const view = render(
    React.createElement(TurnChangedFilesCard, {
      files: [makeChangedFile(1)],
      cwd: "/ws",
      hostId: "local",
      hoverDelayMs: 30,
      onOpenDiff: (f) => diffs.push(f.filePath),
    }),
  );

  const row = view.getByText(/src\/file-1\.ts/).closest(".turn-changed-files-single");
  assert.ok(row);
  fireEvent.mouseEnter(row);

  await waitFor(() => assert.ok(view.container.querySelector("[data-turn-diff-preview='true']")), { timeout: 2000 });
  assert.match(view.container.textContent ?? "", /\+new-1/);

  // Flush React passive effects before dispatching Escape under heavy parallel load
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    fireEvent.keyDown(window, { key: "Escape" });
  });
  await waitFor(() => assert.equal(view.container.querySelector("[data-turn-diff-preview='true']"), null), { timeout: 2000 });

  fireEvent.click(view.getByText(/src\/file-1\.ts/).closest("button"));
  assert.deepEqual(diffs, ["/ws/src/file-1.ts"]);
});

test("TurnChangedFilesCard shows first 4 rows for >4 files and expands on click", async () => {
  const files = Array.from({ length: 6 }, (_, i) => makeChangedFile(i + 1));
  const view = render(
    React.createElement(TurnChangedFilesCard, {
      files,
      cwd: "/ws",
      hostId: "local",
      onOpenDiff() {},
    }),
  );

  assert.equal(view.container.querySelectorAll(".turn-changed-files-row").length, 4);
  const expandBtn = view.getByRole("button", {
    name: translate("turnChangedFiles.showAll", { count: 6 }),
  });
  await act(async () => {
    fireEvent.click(expandBtn);
  });
  assert.equal(view.container.querySelectorAll(".turn-changed-files-row").length, 6);
});
