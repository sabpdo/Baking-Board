import { test } from "node:test";
import assert from "node:assert/strict";
import { pdfReadPlan, pdfTruncationWarnings } from "./pdf.ts";

test("PDF read plan exposes pages read/total + warnings (24)", () => {
  assert.deepEqual(pdfReadPlan(4), {
    pagesRead: 4, totalPages: 4, truncated: false, warnings: [],
  });
  const long = pdfReadPlan(40);
  assert.equal(long.pagesRead, 12);
  assert.equal(long.totalPages, 40);
  assert.equal(long.truncated, true);
  assert.match(long.warnings[0], /first 12 of 40 pages/);
  const scanned = pdfReadPlan(9, { kind: "scanned" });
  assert.equal(scanned.pagesRead, 6);
  assert.match(scanned.warnings[0], /first 6 of 9 pages/);
  assert.deepEqual(pdfTruncationWarnings(3, 3), []);
  assert.match(pdfTruncationWarnings(3, 10)[0], /first 3 of 10 pages/);
});
