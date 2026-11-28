import assert from "node:assert/strict";
import test from "node:test";
import { parseDelimitedTable } from "./csv-preview.ts";

test("parseDelimitedTable parses quoted commas, escaped quotes, CRLF, and ragged rows", () => {
  const csv = 'name,note,count\r\n"Alice, A.","said ""hi""",3\r\nBob,ok\r\n';
  const parsed = parseDelimitedTable(csv, ",");
  assert.deepEqual(parsed, {
    headers: ["name", "note", "count"],
    rows: [
      ["Alice, A.", 'said "hi"', "3"],
      ["Bob", "ok", ""],
    ],
    truncated: false,
    totalRows: 2,
  });
});

test("parseDelimitedTable supports TSV and caps displayed rows", () => {
  const tsv = ["col1\tcol2", "a\t1", "b\t2", "c\t3"].join("\n");
  const parsed = parseDelimitedTable(tsv, "\t", 2);
  assert.deepEqual(parsed, {
    headers: ["col1", "col2"],
    rows: [
      ["a", "1"],
      ["b", "2"],
    ],
    truncated: true,
    totalRows: 3,
  });
  assert.equal(parseDelimitedTable("   \n ", ","), null);
});
