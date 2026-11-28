import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPANION_TREE_DEFAULT_WIDTH,
  COMPANION_TREE_MIN_WIDTH,
  ancestorDirectories,
  clampCompanionTreeWidth,
  isHiddenEntryName,
  resolveCompanionTreeTier,
} from "./companion-tree.ts";

test("resolveCompanionTreeTier switches across <400, 400-559, and >=560 and forces full on mobile", () => {
  assert.equal(resolveCompanionTreeTier(399, false), "full");
  assert.equal(resolveCompanionTreeTier(400, false), "overlay");
  assert.equal(resolveCompanionTreeTier(559, false), "overlay");
  assert.equal(resolveCompanionTreeTier(560, false), "split");
  assert.equal(resolveCompanionTreeTier(900, true), "full");
});

test("clampCompanionTreeWidth enforces 180px tree minimum and 320px content minimum", () => {
  assert.equal(clampCompanionTreeWidth(100, 600), COMPANION_TREE_MIN_WIDTH);
  assert.equal(clampCompanionTreeWidth(400, 600), 280);
  assert.equal(clampCompanionTreeWidth(Number.NaN, 700), COMPANION_TREE_DEFAULT_WIDTH);
});

test("ancestorDirectories walks down from cwd to parent folder cleanly", () => {
  assert.deepEqual(
    ancestorDirectories("/repo/src/components/FileViewer.tsx", "/repo"),
    ["/repo/src", "/repo/src/components"],
  );
  assert.deepEqual(ancestorDirectories("/repo/README.md", "/repo"), []);
  assert.deepEqual(ancestorDirectories("/other/file.ts", "/repo"), []);
  assert.deepEqual(
    ancestorDirectories("C:\\Repo\\src\\App.tsx", "C:\\Repo"),
    ["C:/Repo/src"],
  );
});

test("isHiddenEntryName detects dotfiles without misclassifying dot navigation", () => {
  assert.equal(isHiddenEntryName(".env"), true);
  assert.equal(isHiddenEntryName(".git"), true);
  assert.equal(isHiddenEntryName("src"), false);
  assert.equal(isHiddenEntryName("."), false);
  assert.equal(isHiddenEntryName(".."), false);
});
