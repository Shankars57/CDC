import { randomUUID } from "node:crypto";
import { createCsvFileWriter } from "./lib/file-writer.js";
import { getOperationType } from "./lib/csv.js";

const USER_COLUMNS = ["id", "name", "email", "created_at", "updated_at", "is_deleted"];
const JOB_TERMINAL_STATUSES = new Set(["completed", "failed"]);
const DEFAULT_SINCE = new Date(0);

function sanitizeConsumerId(consumerId) {
  return consumerId.replace(/[^a-zA-Z0-9_-]+/g, "-");
}

function normalizeTimestamp(value) {
  if (!value) {
    return null;
  }

  return value instanceof Date ? value : new Date(value);
}

function maxTimestamp(current, candidate) {
  const next = normalizeTimestamp(candidate);

  if (!next) {
    return current;
  }

  if (!current || next > current) {
    return next;
  }

  return current;
}

async function getWatermarkRecord(executor, consumerId) {
  const result = await executor.query(
    `
      SELECT consumer_id, last_exported_at
      FROM watermarks
      WHERE consumer_id = $1
    `,
    [consumerId]
  );

  return result.rows[0] ?? null;
}

async function upsertWatermark(executor, consumerId, lastExportedAt) {
  await executor.query(
    `
      INSERT INTO watermarks (consumer_id, last_exported_at, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (consumer_id)
      DO UPDATE
      SET last_exported_at = EXCLUDED.last_exported_at,
          updated_at = NOW()
    `,
    [consumerId, lastExportedAt]
  );
}

async function getUpperBound(client, exportType, since) {
  if (exportType === "full") {
    const result = await client.query(
      `
        SELECT MAX(updated_at) AS max_updated_at
        FROM users
      `
    );

    return normalizeTimestamp(result.rows[0]?.max_updated_at);
  }

  if (exportType === "incremental") {
    const result = await client.query(
      `
        SELECT MAX(updated_at) AS max_updated_at
        FROM users
        WHERE is_deleted = FALSE
          AND updated_at > $1
      `,
      [since]
    );

    return normalizeTimestamp(result.rows[0]?.max_updated_at);
  }

  const result = await client.query(
    `
      SELECT MAX(updated_at) AS max_updated_at
      FROM users
      WHERE updated_at > $1
    `,
    [since]
  );

  return normalizeTimestamp(result.rows[0]?.max_updated_at);
}

async function fetchFullBatch(client, { lastId, upperBound, limit }) {
  const result = await client.query(
    `
      SELECT id, name, email, created_at, updated_at, is_deleted
      FROM users
      WHERE is_deleted = FALSE
        AND id > $1
        AND ($2::timestamptz IS NULL OR updated_at <= $2)
      ORDER BY id ASC
      LIMIT $3
    `,
    [lastId, upperBound, limit]
  );

  return result.rows;
}

async function fetchChangedBatch(client, { since, upperBound, cursorTimestamp, cursorId, includeDeleted, limit }) {
  const deletedClause = includeDeleted ? "" : "AND is_deleted = FALSE";
  const result = await client.query(
    `
      SELECT id, name, email, created_at, updated_at, is_deleted
      FROM users
      WHERE updated_at > $1
        AND ($2::timestamptz IS NULL OR updated_at <= $2)
        AND (
          updated_at > $3
          OR (updated_at = $3 AND id > $4)
        )
        ${deletedClause}
      ORDER BY updated_at ASC, id ASC
      LIMIT $5
    `,
    [since, upperBound, cursorTimestamp, cursorId, limit]
  );

  return result.rows;
}

function toUserRow(record) {
  return [
    record.id,
    record.name,
    record.email,
    normalizeTimestamp(record.created_at)?.toISOString(),
    normalizeTimestamp(record.updated_at)?.toISOString(),
    record.is_deleted
  ];
}

function toDeltaRow(record) {
  return [getOperationType(record), ...toUserRow(record)];
}

export function createExportService({
  pool,
  outputDir,
  logger,
  batchSize = 5000,
  writerFactory = createCsvFileWriter
}) {
  const jobs = new Map();

  async function runExportJob(job) {
    const startedAt = Date.now();
    let client;
    let writer;

    logger.info("Export job started", {
      jobId: job.jobId,
      consumerId: job.consumerId,
      exportType: job.exportType
    });

    try {
      client = await pool.connect();
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");

      const watermarkRecord = await getWatermarkRecord(client, job.consumerId);
      const since = normalizeTimestamp(watermarkRecord?.last_exported_at) ?? DEFAULT_SINCE;
      const upperBound = await getUpperBound(client, job.exportType, since);
      const headers = job.exportType === "delta" ? ["operation", ...USER_COLUMNS] : USER_COLUMNS;

      writer = await writerFactory({
        outputDir,
        filename: job.outputFilename,
        headers
      });

      let rowsExported = 0;
      let lastExportedAt = null;

      if (job.exportType === "full") {
        let lastId = 0;

        while (true) {
          const batch = await fetchFullBatch(client, {
            lastId,
            upperBound,
            limit: batchSize
          });

          if (batch.length === 0) {
            break;
          }

          await writer.writeRows(batch.map(toUserRow));
          rowsExported += batch.length;
          lastId = batch[batch.length - 1].id;

          for (const record of batch) {
            lastExportedAt = maxTimestamp(lastExportedAt, record.updated_at);
          }
        }
      } else {
        let cursorTimestamp = since;
        let cursorId = 0;
        const includeDeleted = job.exportType === "delta";
        const rowMapper = job.exportType === "delta" ? toDeltaRow : toUserRow;

        while (true) {
          const batch = await fetchChangedBatch(client, {
            since,
            upperBound,
            cursorTimestamp,
            cursorId,
            includeDeleted,
            limit: batchSize
          });

          if (batch.length === 0) {
            break;
          }

          await writer.writeRows(batch.map(rowMapper));
          rowsExported += batch.length;

          const lastRow = batch[batch.length - 1];
          cursorTimestamp = normalizeTimestamp(lastRow.updated_at);
          cursorId = lastRow.id;

          for (const record of batch) {
            lastExportedAt = maxTimestamp(lastExportedAt, record.updated_at);
          }
        }
      }

      await client.query("COMMIT");
      await writer.finalize();

      const watermarkToPersist =
        job.exportType === "full" ? upperBound ?? lastExportedAt : lastExportedAt;

      if (watermarkToPersist) {
        await upsertWatermark(pool, job.consumerId, watermarkToPersist);
      }

      const completedAt = new Date().toISOString();
      Object.assign(job, {
        status: "completed",
        rowsExported,
        completedAt,
        lastExportedAt: watermarkToPersist?.toISOString() ?? null
      });

      logger.info("Export job completed", {
        jobId: job.jobId,
        consumerId: job.consumerId,
        exportType: job.exportType,
        rowsExported,
        durationMs: Date.now() - startedAt
      });
    } catch (error) {
      if (client) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Ignore rollback failures in cleanup.
        }
      }

      if (writer) {
        try {
          await writer.abort();
        } catch {
          // Ignore cleanup failures; the original error is more useful.
        }
      }

      Object.assign(job, {
        status: "failed",
        error: error.message,
        completedAt: new Date().toISOString()
      });

      logger.error("Export job failed", {
        jobId: job.jobId,
        consumerId: job.consumerId,
        exportType: job.exportType,
        error: error.message,
        durationMs: Date.now() - startedAt
      });
    } finally {
      client?.release();
    }
  }

  function startExport(exportType, consumerId) {
    const jobId = randomUUID();
    const safeConsumerId = sanitizeConsumerId(consumerId);
    const outputFilename = `${exportType}_${safeConsumerId}_${Date.now()}.csv`;
    const job = {
      jobId,
      consumerId,
      exportType,
      outputFilename,
      status: "started",
      createdAt: new Date().toISOString()
    };

    jobs.set(jobId, job);
    setImmediate(() => {
      void runExportJob(job);
    });

    return {
      jobId,
      status: "started",
      exportType,
      outputFilename
    };
  }

  return {
    startFullExport(consumerId) {
      return startExport("full", consumerId);
    },
    startIncrementalExport(consumerId) {
      return startExport("incremental", consumerId);
    },
    startDeltaExport(consumerId) {
      return startExport("delta", consumerId);
    },
    async getWatermark(consumerId) {
      const record = await getWatermarkRecord(pool, consumerId);

      if (!record) {
        return null;
      }

      return {
        consumerId: record.consumer_id,
        lastExportedAt: normalizeTimestamp(record.last_exported_at)
      };
    },
    getJob(jobId) {
      return jobs.get(jobId) ?? null;
    },
    async waitForJob(jobId, { timeoutMs = 5000, pollMs = 25 } = {}) {
      const deadline = Date.now() + timeoutMs;

      while (Date.now() < deadline) {
        const job = jobs.get(jobId);

        if (job && JOB_TERMINAL_STATUSES.has(job.status)) {
          return job;
        }

        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }

      throw new Error(`Timed out waiting for job ${jobId}.`);
    }
  };
}
