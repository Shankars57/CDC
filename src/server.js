import http from "node:http";
import { Pool } from "pg";
import { loadConfig } from "./config.js";
import { ensureSchema } from "./db/schema.js";
import { createExportService } from "./export-service.js";
import { logger } from "./logger.js";
import { createApp } from "./app.js";

async function main() {
  const config = loadConfig();
  const pool = new Pool({
    connectionString: config.databaseUrl
  });

  await ensureSchema(pool);

  const exportService = createExportService({
    pool,
    outputDir: config.outputDir,
    logger,
    batchSize: config.batchSize
  });

  const app = createApp({ exportService });
  const server = http.createServer(app);

  const shutdown = async (signal) => {
    logger.info("Application shutdown requested", { signal });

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
    process.exit(0);
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  await new Promise((resolve) => {
    server.listen(config.port, resolve);
  });

  logger.info("Application started", {
    port: config.port,
    outputDir: config.outputDir
  });
}

main().catch((error) => {
  logger.error("Application startup failed", { error: error.message });
  process.exit(1);
});
