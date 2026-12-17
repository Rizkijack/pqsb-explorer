-- Scope-aware Savant explanations and Q&A cache.
-- Key format matches buildSavantCacheKey: savant:v<version>:<network>:<scope>:<subject>:<task>:<questionHash|->
CREATE TABLE IF NOT EXISTS ai_savant_cache (
  cache_key TEXT PRIMARY KEY,
  scope TEXT NOT NULL,               -- tx | block | address | pqsb
  network TEXT NOT NULL,             -- mainnet | testnet | testnet4 | signet
  subject TEXT NOT NULL,             -- txid, block height/hash, address, or PQSB txid
  context_version INTEGER NOT NULL,
  task TEXT NOT NULL,                -- explain | answer
  question_hash TEXT NOT NULL,       -- sha256 of normalized question; '-' for explanations
  model TEXT NOT NULL,
  content TEXT NOT NULL,
  evidence_json TEXT,                -- deterministic evidence snapshot; NULL for legacy rows
  prompt_chars INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_savant_scope
  ON ai_savant_cache (scope, network, subject, context_version);
CREATE INDEX IF NOT EXISTS idx_ai_savant_created
  ON ai_savant_cache (created_at DESC);

-- Keep every existing transaction explanation available through the new
-- network-aware cache. The old ai_explain table is retained for compatibility.
INSERT OR IGNORE INTO ai_savant_cache
  (cache_key, scope, network, subject, context_version, task, question_hash,
   model, content, evidence_json, prompt_chars, created_at)
SELECT
  'savant:v1:mainnet:tx:' || txid || ':explain:-',
  'tx', 'mainnet', txid, 1, 'explain', '', model, explanation, NULL, 0, created_at
FROM ai_explain;