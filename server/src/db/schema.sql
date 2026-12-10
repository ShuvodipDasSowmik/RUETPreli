-- Idempotent schema: runs on every startup.
CREATE TABLE IF NOT EXISTS rule_cache (
  cache_key   TEXT PRIMARY KEY,         -- sha256(prompt version | model | rule text)
  rule_text   TEXT NOT NULL,
  compiled    JSONB NOT NULL,
  model       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
