import test from "node:test";
import assert from "node:assert/strict";
import { createTestContext, parseCsv, requestJson } from "./helpers/context.js";

const baseUsers = [
  {
    id: 1,
    name: "Alice",
    email: "alice@example.com",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    isDeleted: false
  },
  {
    id: 2,
    name: "Bob",
    email: "bob@example.com",
    createdAt: "2026-01-02T00:00:00.000Z",
    updatedAt: "2026-01-03T00:00:00.000Z",
    isDeleted: false
  },
  {
    id: 3,
    name: "Carla",
    email: "carla@example.com",
    createdAt: "2026-01-03T00:00:00.000Z",
    updatedAt: "2026-01-04T00:00:00.000Z",
    isDeleted: true
  }
];

test("GET /health returns service metadata", async (t) => {
  const context = await createTestContext({ users: baseUsers });
  t.after(() => context.close());

  const response = await requestJson(context.baseUrl, "/health");

  assert.equal(response.status, 200);
  assert.equal(response.body.status, "ok");
  assert.match(response.body.timestamp, /^\d{4}-\d{2}-\d{2}T/);
});

test("GET /exports/watermark returns 404 when no watermark exists", async (t) => {
  const context = await createTestContext({ users: baseUsers });
  t.after(() => context.close());

  const response = await requestJson(context.baseUrl, "/exports/watermark", {
    headers: {
      "X-Consumer-ID": "consumer-404"
    }
  });

  assert.equal(response.status, 404);
  assert.equal(response.body.error, "Watermark not found.");
});

test("POST /exports/full creates a file, updates the watermark, and logs the job", async (t) => {
  const context = await createTestContext({ users: baseUsers });
  t.after(() => context.close());

  const response = await requestJson(context.baseUrl, "/exports/full", {
    method: "POST",
    headers: {
      "X-Consumer-ID": "consumer-full"
    }
  });

  assert.equal(response.status, 202);
  assert.equal(response.body.exportType, "full");

  const job = await context.exportService.waitForJob(response.body.jobId);
  assert.equal(job.status, "completed");

  const csv = await context.readOutputFile(response.body.outputFilename);
  const parsed = parseCsv(csv);
  const watermark = await context.exportService.getWatermark("consumer-full");

  assert.deepEqual(parsed.headers, ["id", "name", "email", "created_at", "updated_at", "is_deleted"]);
  assert.equal(parsed.rows.length, 2);
  assert.equal(watermark.lastExportedAt.toISOString(), "2026-01-04T00:00:00.000Z");
  assert.ok(context.logs.find((entry) => entry.event === "Export job started" && entry.jobId === response.body.jobId));
  assert.ok(context.logs.find((entry) => entry.event === "Export job completed" && entry.jobId === response.body.jobId));
});

test("POST /exports/incremental exports only changed non-deleted rows", async (t) => {
  const context = await createTestContext({ users: baseUsers });
  t.after(() => context.close());

  const fullExport = await requestJson(context.baseUrl, "/exports/full", {
    method: "POST",
    headers: {
      "X-Consumer-ID": "consumer-incremental"
    }
  });

  await context.exportService.waitForJob(fullExport.body.jobId);

  await context.pool.query(
    `
      UPDATE users
      SET name = 'Bob Updated', updated_at = '2026-01-05T00:00:00.000Z'
      WHERE id = 2
    `
  );

  await context.pool.query(
    `
      UPDATE users
      SET updated_at = '2026-01-06T00:00:00.000Z'
      WHERE id = 3
    `
  );

  const response = await requestJson(context.baseUrl, "/exports/incremental", {
    method: "POST",
    headers: {
      "X-Consumer-ID": "consumer-incremental"
    }
  });

  const job = await context.exportService.waitForJob(response.body.jobId);
  const csv = await context.readOutputFile(response.body.outputFilename);
  const parsed = parseCsv(csv);
  const watermark = await context.exportService.getWatermark("consumer-incremental");

  assert.equal(response.status, 202);
  assert.equal(job.status, "completed");
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(parsed.rows[0], [
    "2",
    "Bob Updated",
    "bob@example.com",
    "2026-01-02T00:00:00.000Z",
    "2026-01-05T00:00:00.000Z",
    "false"
  ]);
  assert.equal(watermark.lastExportedAt.toISOString(), "2026-01-05T00:00:00.000Z");
});

test("POST /exports/delta includes INSERT, UPDATE, and DELETE operations", async (t) => {
  const context = await createTestContext({ users: baseUsers });
  t.after(() => context.close());

  const fullExport = await requestJson(context.baseUrl, "/exports/full", {
    method: "POST",
    headers: {
      "X-Consumer-ID": "consumer-delta"
    }
  });

  await context.exportService.waitForJob(fullExport.body.jobId);

  await context.pool.query(
    `
      INSERT INTO users (id, name, email, created_at, updated_at, is_deleted)
      VALUES (4, 'Dana', 'dana@example.com', '2026-01-06T00:00:00.000Z', '2026-01-06T00:00:00.000Z', FALSE)
    `
  );

  await context.pool.query(
    `
      UPDATE users
      SET name = 'Bob Delta', updated_at = '2026-01-07T00:00:00.000Z'
      WHERE id = 2
    `
  );

  await context.pool.query(
    `
      UPDATE users
      SET is_deleted = TRUE, updated_at = '2026-01-08T00:00:00.000Z'
      WHERE id = 1
    `
  );

  const response = await requestJson(context.baseUrl, "/exports/delta", {
    method: "POST",
    headers: {
      "X-Consumer-ID": "consumer-delta"
    }
  });

  const job = await context.exportService.waitForJob(response.body.jobId);
  const csv = await context.readOutputFile(response.body.outputFilename);
  const parsed = parseCsv(csv);
  const operations = parsed.rows.map((row) => row[0]);

  assert.equal(response.status, 202);
  assert.equal(job.status, "completed");
  assert.deepEqual(parsed.headers, ["operation", "id", "name", "email", "created_at", "updated_at", "is_deleted"]);
  assert.deepEqual(operations, ["INSERT", "UPDATE", "DELETE"]);
});
