-- PQSB scanner telemetry: bounded run history and per-block progress.
--
-- Runs are append-only attempt records (cron or on-demand). Block progress is
-- one row per height, advanced by each scanned page. Both are operational
-- telemetry only: they never change paper provenance or manual review state.

CREATE TABLE IF NOT EXISTS pqsb_scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('cron', 'on-demand')),
  status TEXT NOT NULL
    CHECK (status IN ('running', 'ok', 'partial', 'error')),
  started_at INTEGER NOT NULL,             -- unix seconds
  finished_at INTEGER,                     -- unix seconds
  duration_ms INTEGER,
  blocks_scanned INTEGER NOT NULL DEFAULT 0,
  txs_scanned INTEGER NOT NULL DEFAULT 0,
  hits INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_pqsb_scan_runs_recent
  ON pqsb_scan_runs (started_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_pqsb_scan_runs_source
  ON pqsb_scan_runs (source, id DESC);

CREATE TABLE IF NOT EXISTS pqsb_scan_blocks (
  height INTEGER PRIMARY KEY,
  hash TEXT,
  tx_count INTEGER NOT NULL DEFAULT 0,
  scanned_tx INTEGER NOT NULL DEFAULT 0,
  hits INTEGER NOT NULL DEFAULT 0,
  first_scan_at INTEGER NOT NULL,          -- unix seconds
  last_scan_at INTEGER NOT NULL,           -- unix seconds
  error TEXT,
  next_start INTEGER                       -- NULL when the block is complete
);

CREATE INDEX IF NOT EXISTS idx_pqsb_scan_blocks_recent
  ON pqsb_scan_blocks (last_scan_at DESC, height DESC);