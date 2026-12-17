-- SubQ Savant explanations, cached per transaction so the API is paid once per txid.
CREATE TABLE IF NOT EXISTS ai_explain (
  txid TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  explanation TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
