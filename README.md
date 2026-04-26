# CDC Export Service

A containerized Node.js + PostgreSQL backend for full, incremental, and delta user exports using application-level Change Data Capture (CDC) with per-consumer watermarks.

## What It Does

- Exposes a REST API for `full`, `incremental`, and `delta` exports.
- Treats every export as an asynchronous background job and returns `202 Accepted` immediately.
- Writes CSV files into `output/`, which is mounted from the host into the app container.
- Tracks a separate watermark per consumer through the `watermarks` table.
- Seeds PostgreSQL automatically with 100,000 users on first startup.

## Architecture

- `src/server.js`: boots the HTTP server, PostgreSQL pool, graceful shutdown, and schema checks.
- `src/app.js`: request routing for health checks, export triggers, and watermark lookup.
- `src/export-service.js`: background job orchestration, batched export queries, file generation, and watermark persistence.
- `src/db/schema.js`: shared schema bootstrap used by the app and tests.
- `seeds/001-init.sql`: Docker-driven database initialization plus the 100k-row seed dataset.
- `tests/`: unit and integration coverage using Node's built-in test runner and `pg-mem`.

## CDC Design Notes

- `users` contains `created_at`, `updated_at`, and `is_deleted` so downstream consumers can synchronize from application-level metadata.
- `watermarks` stores one `last_exported_at` value per `consumer_id`.
- Incremental exports include only non-deleted rows whose `updated_at` is greater than the consumer's watermark.
- Delta exports include changed rows of every kind and prepend an `operation` column:
  - `INSERT` when `created_at === updated_at`
  - `UPDATE` when the row changed after creation
  - `DELETE` when `is_deleted = TRUE`
- Full exports establish a global high-water mark for the snapshot so later delta jobs do not replay historical soft-deletes that predate the baseline export.

## API

### `GET /health`

Returns:

```json
{
  "status": "ok",
  "timestamp": "2026-04-26T12:00:00.000Z"
}
```

### `POST /exports/full`

Headers:

```text
X-Consumer-ID: consumer-1
```

Response:

```json
{
  "jobId": "a9b3f5f7-9f0c-4f45-8b74-88f51b3917b1",
  "status": "started",
  "exportType": "full",
  "outputFilename": "full_consumer-1_1714123456789.csv"
}
```

### `POST /exports/incremental`

Same response shape as full export, with `exportType: "incremental"`.

### `POST /exports/delta`

Same response shape as full export, with `exportType: "delta"`.

### `GET /exports/watermark`

Headers:

```text
X-Consumer-ID: consumer-1
```

Success response:

```json
{
  "consumerId": "consumer-1",
  "lastExportedAt": "2026-01-08T00:00:00.000Z"
}
```

If no watermark exists yet, the service returns `404`.

## Local Setup With Docker

1. Ensure Docker Desktop is running.
2. Optionally copy `.env.example` into `.env` and adjust credentials.
3. Start everything:

```bash
docker compose up --build
```

4. Check health:

```bash
curl http://localhost:8080/health
```

5. Trigger a full export:

```bash
curl -X POST http://localhost:8080/exports/full -H "X-Consumer-ID: consumer-1"
```

The generated CSV files appear in `./output`.

## Running Tests

Install dependencies:

```bash
npm install
```

Run tests:

```bash
npm test
```

Generate coverage:

```bash
npm run coverage
```

Run coverage from inside the app container:

```bash
docker compose run --rm app npm run coverage
```

## Database Seeding

The PostgreSQL container automatically executes `seeds/001-init.sql` through `/docker-entrypoint-initdb.d`.

The seed is idempotent and:

- creates the required `users` and `watermarks` tables
- creates the `users(updated_at)` index
- inserts 100,000 users only when the `users` table is empty
- spreads timestamps across 30 days
- marks 1% of users as soft-deleted

## Logging

The app emits structured JSON logs for:

- export job started
- export job completed
- export job failed

Each log includes the relevant `jobId`, `consumerId`, `exportType`, and completion metadata such as `rowsExported` and `durationMs`.

## Verification Checklist

- `docker-compose.yml` defines `app` and `db`, with `depends_on` and a database healthcheck.
- `Dockerfile` builds the application image.
- `.env.example` documents all required environment variables.
- `output/` is mounted into the app container and ignored by git except for `.gitkeep`.
- The schema matches the required `users` and `watermarks` contract.
- The test suite covers full export, incremental export, delta export, health checks, watermark retrieval, and failed-job watermark protection.
