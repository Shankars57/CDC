CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_users_updated_at ON users (updated_at);

CREATE TABLE IF NOT EXISTS watermarks (
  id SERIAL PRIMARY KEY,
  consumer_id VARCHAR(255) NOT NULL UNIQUE,
  last_exported_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users LIMIT 1) THEN
    INSERT INTO users (name, email, created_at, updated_at, is_deleted)
    SELECT
      'User ' || gs,
      'user' || lpad(gs::text, 6, '0') || '@example.com',
      created_at,
      created_at + make_interval(hours => (gs % 72), mins => (gs % 31)),
      (gs % 100 = 0)
    FROM (
      SELECT
        gs,
        NOW()
          - INTERVAL '30 days'
          + make_interval(days => (gs % 30), hours => (gs % 24), mins => (gs % 60)) AS created_at
      FROM generate_series(1, 100000) AS gs
    ) AS generated;
  END IF;
END $$;

ANALYZE users;
