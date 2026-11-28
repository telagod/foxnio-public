import assert from "node:assert/strict";
import test from "node:test";
import { extractTurnChangedFiles, isPureAddOrDeletePatch } from "./turn-changed-files.ts";

test("extractTurnChangedFiles deduplicates edits, counts diff lines, excludes errors, and marks binaries", () => {
  const patch1 = [
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,3 @@",
    " const x = 1;",
    "-const y = 2;",
    "+const y = 3;",
    "+const z = 4;",
  ].join("\n");
  const patch2 = [
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,2 @@",
    "-const z = 4;",
    "+const z = 5;",
  ].join("\n");

  const messages = [
    { role: "user", content: "edit files" },
    {
      role: "assistant",
      content: [
        { type: "toolCall", toolCallId: "t1", toolName: "edit", input: { path: "src/a.ts" } },
        { type: "toolCall", toolCallId: "t2", toolName: "edit", input: { path: "/ws/src/a.ts" } },
        { type: "toolCall", toolCallId: "t3", toolName: "write", input: { path: "new.txt", content: "one\ntwo\n" } },
        { type: "toolCall", toolCallId: "t4", toolName: "write", input: { path: "img/out.png" } },
        { type: "toolCall", toolCallId: "t5", toolName: "edit", input: { path: "bad.ts" } },
        { type: "toolCall", toolCallId: "t6", toolName: "read", input: { path: "readme.md" } },
      ],
    },
  ];

  const results = new Map([
    ["t1", { role: "toolResult", toolCallId: "t1", content: "ok", isError: false, details: { patch: patch1 } }],
    ["t2", { role: "toolResult", toolCallId: "t2", content: "ok", isError: false, details: { patch: patch2 } }],
    ["t3", { role: "toolResult", toolCallId: "t3", content: "written", isError: false }],
    ["t4", { role: "toolResult", toolCallId: "t4", content: "written", isError: false }],
    ["t5", { role: "toolResult", toolCallId: "t5", content: "permission denied", isError: true }],
    ["t6", { role: "toolResult", toolCallId: "t6", content: "text", isError: false }],
  ]);

  const files = extractTurnChangedFiles(messages, 0, messages.length, results, "/ws");
  assert.equal(files.length, 3);
  assert.equal(files[0].relativePath, "src/a.ts");
  assert.equal(files[0].additions, 3);
  assert.equal(files[0].deletions, 2);
  assert.equal(files[1].filePath, "/ws/new.txt");
  assert.equal(files[1].action, "added");
  assert.equal(files[1].additions, 2);
  assert.equal(files[2].fileName, "out.png");
  assert.equal(files[2].isBinary, true);
  assert.equal(files[2].action, "binary");
});

test("isPureAddOrDeletePatch detects add-only and delete-only patches for single-column display", () => {
  const addOnly = "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n line\n+added\n";
  const delOnly = "--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1 @@\n line\n-removed\n";
  const mixed = "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n";
  assert.equal(isPureAddOrDeletePatch(addOnly), true);
  assert.equal(isPureAddOrDeletePatch(delOnly), true);
  assert.equal(isPureAddOrDeletePatch(mixed), false);
  assert.equal(isPureAddOrDeletePatch(mixed, "added"), true);
});
