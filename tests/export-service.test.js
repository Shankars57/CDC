import test from "node:test";
import assert from "node:assert/strict";
import { createTestContext } from "./helpers/context.js";
import { createCsvFileWriter } from "../src/lib/file-writer.js";

const users = [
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
  }
];

test("failed exports do not advance the consumer watermark", async (t) => {
  let invocationCount = 0;
  const writerFactory = async (options) => {
    invocationCount += 1;

    if (invocationCount === 2) {
      const writer = await createCsvFileWriter(options);

      return {
        writeRows(rows) {
          return writer.writeRows(rows);
        },
        finalize() {
          throw new Error("Forced writer failure");
        },
        abort() {
          return writer.abort();
        }
      };
    }

    return createCsvFileWriter(options);
  };

  const context = await createTestContext({ users, writerFactory });
  t.after(() => context.close());

  const initialJob = context.exportService.startFullExport("consumer-failure");
  await context.exportService.waitForJob(initialJob.jobId);

  const initialWatermark = await context.exportService.getWatermark("consumer-failure");
  assert.equal(initialWatermark.lastExportedAt.toISOString(), "2026-01-03T00:00:00.000Z");

  await context.pool.query(
    `
      UPDATE users
      SET updated_at = '2026-01-09T00:00:00.000Z'
      WHERE id = 2
    `
  );

  const failedJob = context.exportService.startDeltaExport("consumer-failure");
  const finalJob = await context.exportService.waitForJob(failedJob.jobId);
  const finalWatermark = await context.exportService.getWatermark("consumer-failure");

  assert.equal(finalJob.status, "failed");
  assert.match(finalJob.error, /Forced writer failure/);
  assert.equal(finalWatermark.lastExportedAt.toISOString(), "2026-01-03T00:00:00.000Z");
});
