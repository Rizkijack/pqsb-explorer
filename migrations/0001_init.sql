-- PQSB Explorer: D1 schema
CREATE TABLE IF NOT EXISTS pqsb_tx (
  txid TEXT PRIMARY KEY,
  block_height INTEGER,
  block_hash TEXT,
  block_time INTEGER,
  kind TEXT NOT NULL,               -- segwit | legacy | unknown
  confidence TEXT NOT NULL,         -- strong | weak
  script_bytes INTEGER,
  ops INTEGER,
  witness_items INTEGER,
  level_hint TEXT,                  -- security target as described by the source
  note TEXT,
  source TEXT NOT NULL,             -- paper | on-demand | cron-mempool | cron-block
  verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pqsb_tx_height ON pqsb_tx (block_height DESC);
CREATE INDEX IF NOT EXISTS idx_pqsb_tx_verified ON pqsb_tx (verified DESC);

CREATE TABLE IF NOT EXISTS scan_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
