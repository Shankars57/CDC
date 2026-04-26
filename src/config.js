import path from "node:path";

export function loadConfig(env = process.env) {
  const port = Number.parseInt(env.PORT ?? "8080", 10);
  const batchSize = Number.parseInt(env.EXPORT_BATCH_SIZE ?? "5000", 10);

  if (Number.isNaN(port) || port <= 0) {
    throw new Error("PORT must be a positive integer.");
  }

  if (Number.isNaN(batchSize) || batchSize <= 0) {
    throw new Error("EXPORT_BATCH_SIZE must be a positive integer.");
  }

  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required.");
  }

  return {
    port,
    batchSize,
    databaseUrl: env.DATABASE_URL,
    outputDir: path.resolve(env.OUTPUT_DIR ?? path.join(process.cwd(), "output"))
  };
}
