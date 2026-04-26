import test from "node:test";
import assert from "node:assert/strict";
import { escapeCsvValue, formatCsvRow, getOperationType } from "../src/lib/csv.js";

test("escapeCsvValue quotes commas, quotes, and new lines", () => {
  assert.equal(escapeCsvValue("alpha,beta"), "\"alpha,beta\"");
  assert.equal(escapeCsvValue("say \"hi\""), "\"say \"\"hi\"\"\"");
  assert.equal(escapeCsvValue("line1\nline2"), "\"line1\nline2\"");
});

test("formatCsvRow serializes values in CSV order", () => {
  assert.equal(formatCsvRow([1, "Alice", true]), "1,Alice,true\n");
});

test("getOperationType distinguishes inserts, updates, and deletes", () => {
  assert.equal(
    getOperationType({
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
      is_deleted: false
    }),
    "INSERT"
  );

  assert.equal(
    getOperationType({
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
      is_deleted: false
    }),
    "UPDATE"
  );

  assert.equal(
    getOperationType({
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
      is_deleted: true
    }),
    "DELETE"
  );
});
