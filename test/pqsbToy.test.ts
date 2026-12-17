import { describe, expect, it } from "vitest";
import {
  adversaryTryProbability,
  expectedAdversaryTries,
  fitProbability,
  mulberry32,
  ownerTryProbability,
  runAdversary,
  runOwner,
  selectionFactor,
} from "../src/lib/pqsbToy";

describe("pqsb toy model", () => {
  it("doorway probabilities are powers of two", () => {
    expect(fitProbability(4)).toBeCloseTo(1 / 16);
    expect(fitProbability(6)).toBeCloseTo(1 / 64);
    expect(fitProbability(8)).toBeCloseTo(1 / 256);
  });

  it("the adversary must pass every gate with one secret each", () => {
    expect(adversaryTryProbability({ gates: 2, pool: 24, doorway: 4 })).toBeCloseTo(1 / 256);
    expect(expectedAdversaryTries({ gates: 4, pool: 24, doorway: 8 })).toBeCloseTo(2 ** 32);
  });

  it("the owner is more likely to pass a try than the adversary", () => {
    const params = { gates: 3, pool: 24, doorway: 6 };
    expect(ownerTryProbability(params)).toBeGreaterThan(adversaryTryProbability(params));
    expect(selectionFactor(params)).toBeGreaterThan(100);
  });

  it("a larger pool only helps the owner", () => {
    const small = ownerTryProbability({ gates: 3, pool: 12, doorway: 6 });
    const big = ownerTryProbability({ gates: 3, pool: 48, doorway: 6 });
    expect(big).toBeGreaterThan(small);
  });

  it("simulations reproduce the analytic expectation within a wide band", () => {
    const params = { gates: 2, pool: 24, doorway: 4 };
    const owner = runOwner(params, 100_000, mulberry32(1));
    expect(owner.success).toBe(true);
    // expected owner tries ~ 1 / (1-(15/16)^24)^2 ~ 2.1
    expect(owner.tries).toBeLessThan(200);

    const adv = runAdversary(params, 100_000, mulberry32(2));
    expect(adv.success).toBe(true);
    // expected adversary tries = 256, allow a wide band
    expect(adv.tries).toBeGreaterThan(2);
    expect(adv.tries).toBeLessThan(5000);
  });
});
