import { describe, expect, it } from "vitest";
import { classifyQuery } from "../worker/search";

describe("classifyQuery", () => {
  it("recognises a block height", () => {
    expect(classifyQuery("978456")).toEqual({ kind: "block-height", value: "978456" });
  });

  it("recognises a 64 hex txid or block hash and lowercases it", () => {
    const q = "AA" + "0f".repeat(31);
    expect(classifyQuery(q)).toEqual({ kind: "hex", value: q.toLowerCase() });
  });

  it("recognises bech32 and base58 addresses, mainnet and testnet", () => {
    expect(classifyQuery("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq").kind).toBe("address");
    expect(classifyQuery("tb1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh").kind).toBe("address");
    expect(classifyQuery("1BoatSLRHtKNngkdXEeobR76b53LETtpyT").kind).toBe("address");
    expect(classifyQuery("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy").kind).toBe("address");
    expect(classifyQuery("mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn").kind).toBe("address");
  });

  it("rejects everything else", () => {
    expect(classifyQuery("hello world").kind).toBe("unknown");
    expect(classifyQuery("123456789").kind).toBe("block-height");
    expect(classifyQuery("").kind).toBe("unknown");
  });
});
