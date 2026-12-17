-- PQSB review workflow and append-only external verifier audit trail.
--
-- `verified` remains paper provenance (see 0002_seed_known.sql). A successful
-- qsb2 sidecar verification is intentionally stored only in
-- pqsb_verifications and is exposed separately as external_verified.

ALTER TABLE pqsb_tx ADD COLUMN review_status TEXT NOT NULL DEFAULT 'candidate'
  CHECK (review_status IN ('candidate', 'under_review', 'false_positive'));
ALTER TABLE pqsb_tx ADD COLUMN review_note TEXT;
ALTER TABLE pqsb_tx ADD COLUMN reviewer TEXT;
ALTER TABLE pqsb_tx ADD COLUMN reviewed_at INTEGER;
ALTER TABLE pqsb_tx ADD COLUMN review_updated_at INTEGER;
-- 1 = observed, 0 = checked and absent, NULL = not recorded (legacy rows).
ALTER TABLE pqsb_tx ADD COLUMN has_nonce_output INTEGER;

CREATE INDEX IF NOT EXISTS idx_pqsb_tx_review_status
  ON pqsb_tx (review_status, block_height DESC);

CREATE TABLE IF NOT EXISTS pqsb_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  txid TEXT NOT NULL,
  method TEXT NOT NULL,                 -- qsb2
  status TEXT NOT NULL
    CHECK (status IN ('verified', 'not_verified', 'error', 'timeout')),
  verifier_version TEXT,
  evidence_json TEXT,
  error_json TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (txid) REFERENCES pqsb_tx(txid)
);

CREATE INDEX IF NOT EXISTS idx_pqsb_verifications_txid
  ON pqsb_verifications (txid, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_pqsb_verifications_success
  ON pqsb_verifications (txid, status, created_at DESC);

-- Audit rows are append-only through both the Worker API and direct SQL.
CREATE TRIGGER IF NOT EXISTS pqsb_verifications_no_update
BEFORE UPDATE ON pqsb_verifications
BEGIN
  SELECT RAISE(ABORT, 'pqsb_verifications is append-only');
END;

CREATE TRIGGER IF NOT EXISTS pqsb_verifications_no_delete
BEFORE DELETE ON pqsb_verifications
BEGIN
  SELECT RAISE(ABORT, 'pqsb_verifications is append-only');
END;