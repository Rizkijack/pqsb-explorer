export interface SegwitLevel {
  level: number;
  positions: number;
  commitments: number;
  cap: number;
  lengths: string;
  signerTries: string;
}

/** PQSB-segwit levels of the tags lock (docs/tags.md): per-try forger bound 2^-level. */
export const SEGWIT_LEVELS: SegwitLevel[] = [
  { level: 64, positions: 8, commitments: 113, cap: 1, lengths: "58, then seven of 59", signerTries: "2^11.46" },
  { level: 72, positions: 8, commitments: 113, cap: 1, lengths: "57, then seven of 59", signerTries: "2^19.46" },
  { level: 77, positions: 9, commitments: 82, cap: 4, lengths: "57, then eight of 59", signerTries: "2^24.90" },
  { level: 79, positions: 8, commitments: 113, cap: 2, lengths: "56, then seven of 59", signerTries: "2^26.99" },
  { level: 80, positions: 8, commitments: 113, cap: 1, lengths: "56, then seven of 59", signerTries: "2^27.46" },
  { level: 85, positions: 9, commitments: 82, cap: 4, lengths: "56, then eight of 59", signerTries: "2^32.90" },
  { level: 87, positions: 8, commitments: 113, cap: 2, lengths: "55, then seven of 59", signerTries: "2^34.99" },
  { level: 88, positions: 8, commitments: 113, cap: 1, lengths: "55, then seven of 59", signerTries: "2^35.46" },
  { level: 93, positions: 9, commitments: 82, cap: 4, lengths: "55, then eight of 59", signerTries: "2^40.90" },
  { level: 95, positions: 8, commitments: 113, cap: 2, lengths: "54, then seven of 59", signerTries: "2^42.99" },
];

export interface LegacyLevel {
  level: number;
  d: string;
  signerTries: string;
  rtx5090: string;
  m3Gpu: string;
}

/** PQSB-legacy levels (docs/legacy.md). */
export const LEGACY_LEVELS: LegacyLevel[] = [
  { level: 92, d: "57, 57, 57, 57", signerTries: "2^19.80", rtx5090: "under a second", m3Gpu: "under a second" },
  { level: 100, d: "56, 57, 57, 57", signerTries: "2^26.11", rtx5090: "under a second", m3Gpu: "2 s" },
  { level: 108, d: "56, 56, 57, 57", signerTries: "2^27.25", rtx5090: "under a second", m3Gpu: "8 s" },
  { level: 116, d: "56, 56, 56, 57", signerTries: "2^28.05", rtx5090: "under a second", m3Gpu: "15 s" },
  { level: 124, d: "56, 56, 56, 56", signerTries: "2^28.71", rtx5090: "under a second", m3Gpu: "26 s" },
  { level: 132, d: "55, 56, 56, 56", signerTries: "2^35.15", rtx5090: "11 s", m3Gpu: "19 min" },
  { level: 140, d: "56, 56, 55, 55", signerTries: "2^41.27", rtx5090: "17 min", m3Gpu: "25 h" },
];

export const LEVEL_CAVEATS: string[] = [
  "A level is the classical forgery work, in bits, for a forger who already holds the openings of one spend: it passes one try with probability at most 2^-level. It is not a claim about an attacker with a quantum computer.",
  "The level applies in flight, between the broadcast of a spend and its confirmation. Unspent PQSB coins have about 150-bit security, because no opening is public before the spend.",
  "Against a quantum attacker the puzzle is a search, so Grover's algorithm applies: about 2^(level/2) evaluations of the forgery test, each a reversible circuit for several SHA-256 computations, run one after another on one coherent machine.",
  "The bound is in the random-oracle model, and the implementation's measured spends vary the nonce through locktime and sequence fields, outside the nonce model of the proof. The paper's Remark 3 shows a near-collision attack that beats the bound at 64, 72, 80 and 88 bits when the nonce is predictable; uniform 256-bit OP_RETURN nonces remove it.",
  "For PQSB-segwit the ordinary ECDSA co-signature can be broken by a quantum computer once the spend is public, but the spend still has to forge the positions at the level's bound before it is mined.",
  "The scripts have not been machine-checked, and the implementation is unaudited research software. Do not trust it with coins you cannot afford to lose.",
];
