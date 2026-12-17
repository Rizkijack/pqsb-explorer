// Toy model of a PQSB lock, rebuilt from the mechanism (not the page):
// a pool of committed secrets, h gates, each gate accepting a signature
// only when its length fits a doorway (probability p = 2^-doorway).
// The owner holds the whole pool; the adversary saw one spend and holds
// one secret per gate.

export interface ToyParams {
  gates: number;
  pool: number;
  doorway: number;
}

export interface ToyRun {
  tries: number;
  success: boolean;
  lamps: boolean[];
}

export function fitProbability(doorway: number): number {
  return Math.pow(2, -doorway);
}

/** P(one owner try passes every gate) with distinct secrets per gate. */
export function ownerTryProbability(p: ToyParams): number {
  const pfit = fitProbability(p.doorway);
  let q = 1;
  for (let g = 0; g < p.gates; g++) q *= 1 - Math.pow(1 - pfit, Math.max(0, p.pool - g));
  return q;
}

/** P(one adversary try passes every gate): h disclosed secrets, one per gate. */
export function adversaryTryProbability(p: ToyParams): number {
  return Math.pow(fitProbability(p.doorway), p.gates);
}

/** How much easier the owner's search is, per try. */
export function selectionFactor(p: ToyParams): number {
  return ownerTryProbability(p) / adversaryTryProbability(p);
}

export function expectedOwnerTries(p: ToyParams): number {
  const q = ownerTryProbability(p);
  return q > 0 ? 1 / q : Infinity;
}

export function expectedAdversaryTries(p: ToyParams): number {
  const q = adversaryTryProbability(p);
  return q > 0 ? 1 / q : Infinity;
}

export function runOwner(p: ToyParams, cap = 200_000, rand: () => number = Math.random): ToyRun {
  const pfit = fitProbability(p.doorway);
  const lamps: boolean[] = Array(p.gates).fill(false);
  for (let tries = 1; tries <= cap; tries++) {
    let ok = true;
    for (let g = 0; g < p.gates; g++) {
      let passed = false;
      for (let i = 0; i < p.pool - g; i++) {
        if (rand() < pfit) {
          passed = true;
          lamps[g] = true;
          break;
        }
      }
      if (!passed) {
        ok = false;
        break;
      }
    }
    if (ok) return { tries, success: true, lamps };
  }
  return { tries: cap, success: false, lamps };
}

export function runAdversary(p: ToyParams, cap = 2_000_000, rand: () => number = Math.random): ToyRun {
  const pfit = fitProbability(p.doorway);
  const lamps: boolean[] = Array(p.gates).fill(false);
  for (let tries = 1; tries <= cap; tries++) {
    let ok = true;
    for (let g = 0; g < p.gates; g++) {
      if (rand() < pfit) {
        lamps[g] = true;
      } else {
        ok = false;
        break;
      }
    }
    if (ok) return { tries, success: true, lamps };
  }
  return { tries: cap, success: false, lamps };
}

/** Deterministic PRNG for reproducible simulations and tests. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
