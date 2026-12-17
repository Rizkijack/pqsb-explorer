import { describe, expect, it } from "vitest";
import { json } from "../worker/upstream";

describe("API json responses", () => {
  it("defaults dynamic JSON to no-store while preserving status and content type", async () => {
    const response = json({ ok: true }, 201);

    expect(response.status).toBe(201);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true });
  });

  it("allows an explicit cache-control override and keeps other headers", () => {
    const response = json({ ok: true }, 200, {
      "cache-control": "public, max-age=60",
      "x-custom": "kept",
    });

    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(response.headers.get("x-custom")).toBe("kept");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  });
});
