-- Known PQSB mainnet transactions, as published in the PQSB paper's references.
-- verified = 1: these are the spends the Espresso Systems team reported, not heuristic hits.
INSERT OR IGNORE INTO pqsb_tx
  (txid, block_height, block_hash, block_time, kind, confidence, script_bytes, ops, witness_items,
   level_hint, note, source, verified, created_at)
VALUES
  ('aa73b4816285c47069c989753a756c0afe24924a7140fd4456d8c1459e3bc8b7', 978456, NULL, NULL,
   'segwit', 'strong', NULL, NULL, NULL, '~80.2-bit target',
   'PQSB-SegWit spend, P2WSH layout with pins (prior version of the lock). Paper ref [15].',
   'paper', 1, strftime('%s','now')),
  ('fa160ab0659890d7d6945f63fd84448b074f1592d476b4fed931254778cd57b4', 978542, NULL, NULL,
   'segwit', 'strong', NULL, NULL, NULL, '~88.09-bit target',
   'PQSB-SegWit spend, 79-commitment P2WSH layout. Paper ref [16].',
   'paper', 1, strftime('%s','now')),
  ('d3bbe6673309c8ab83bd88efaa1fb1752227e9c2c39e7dfbff68839a0a295840', 978653, NULL, NULL,
   'segwit', 'strong', NULL, NULL, NULL, '~91.42-bit target',
   'PQSB-SegWit spend, 110-commitment P2WSH layout. Paper ref [17].',
   'paper', 1, strftime('%s','now')),
  ('ec6e77343c41b96a5bd141687aabf792ef4d2dd151bb6d439701372249b445f2', 978560, NULL, NULL,
   'legacy', 'strong', NULL, NULL, NULL, '124-bit target',
   'PQSB-legacy 124-bit spend, mined by MARA Pool; funded in block 978,535. Paper ref [13].',
   'paper', 1, strftime('%s','now'));
