import fs from "node:fs";
import { rm, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { formatCsvRow } from "./csv.js";

function writeChunk(stream, chunk) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      stream.off("drain", onDrain);
      reject(error);
    };

    const onDrain = () => {
      stream.off("error", onError);
      resolve();
    };

    stream.once("error", onError);

    if (stream.write(chunk)) {
      stream.off("error", onError);
      resolve();
      return;
    }

    stream.once("drain", onDrain);
  });
}

function closeStream(stream) {
  return new Promise((resolve, reject) => {
    stream.once("error", reject);
    stream.end(() => resolve());
  });
}

export async function createCsvFileWriter({ outputDir, filename, headers }) {
  await mkdir(outputDir, { recursive: true });

  const tempPath = path.join(outputDir, `${filename}.${randomUUID()}.tmp`);
  const finalPath = path.join(outputDir, filename);
  const stream = fs.createWriteStream(tempPath, { encoding: "utf8" });
  let finalized = false;

  await writeChunk(stream, formatCsvRow(headers));

  return {
    async writeRows(rows) {
      if (rows.length === 0) {
        return;
      }

      const payload = rows.map((row) => formatCsvRow(row)).join("");
      await writeChunk(stream, payload);
    },
    async finalize() {
      if (finalized) {
        return finalPath;
      }

      finalized = true;
      await closeStream(stream);
      await rename(tempPath, finalPath);

      return finalPath;
    },
    async abort() {
      if (!finalized) {
        finalized = true;
        stream.destroy();
      }

      await rm(tempPath, { force: true });
    }
  };
}
