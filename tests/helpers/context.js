import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { newDb } from "pg-mem";
import { ensureSchema } from "../../src/db/schema.js";
import { createExportService } from "../../src/export-service.js";
import { createApp } from "../../src/app.js";

export async function createTestContext({ users = [], writerFactory, batchSize = 2 } = {}) {
  const database = newDb();
  const adapter = database.adapters.createPg();
  const pool = new adapter.Pool();
  const outputDir = await mkdtemp(path.join(os.tmpdir(), "cdc-export-"));
  const logs = [];

  await ensureSchema(pool);

  for (const user of users) {
    await pool.query(
      `
        INSERT INTO users (id, name, email, created_at, updated_at, is_deleted)
        VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [user.id, user.name, user.email, user.createdAt, user.updatedAt, user.isDeleted]
    );
  }

  const logger = {
    info(event, fields = {}) {
      logs.push({ level: "info", event, ...fields });
    },
    error(event, fields = {}) {
      logs.push({ level: "error", event, ...fields });
    }
  };

  const exportService = createExportService({
    pool,
    outputDir,
    logger,
    writerFactory,
    batchSize
  });

  const app = createApp({
    exportService,
    clock: () => new Date("2026-04-26T12:00:00.000Z")
  });

  const server = http.createServer(app);

  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    pool,
    outputDir,
    logs,
    exportService,
    baseUrl,
    async readOutputFile(filename) {
      return readFile(path.join(outputDir, filename), "utf8");
    },
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });

      await pool.end();
      await rm(outputDir, { recursive: true, force: true });
    }
  };
}

export async function requestJson(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "GET",
    ...options,
    headers: {
      ...(options.headers ?? {})
    }
  });
  const text = await response.text();

  return {
    status: response.status,
    body: text ? JSON.parse(text) : null
  };
}

export function parseCsv(content) {
  const lines = content.trim().split(/\r?\n/);

  return {
    headers: lines[0]?.split(",") ?? [],
    rows: lines.slice(1).filter(Boolean).map((line) => line.split(","))
  };
}

