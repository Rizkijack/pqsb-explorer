// Live end-to-end test of every feature against the deployed PQSB Explorer.
// Usage: node scripts/live-e2e.mjs [base-url]
// Uses real Bitcoin data; never broadcasts a transaction.

import { chromium } from "playwright";
import { getPublicKey, hashes, sign } from "@noble/secp256k1";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";

const BASE = process.argv[2] ?? "https://pqsb-explorer.0xjustshrimp.workers.dev";
const TXID = "aa73b4816285c47069c989753a756c0afe24924a7140fd4456d8c1459e3bc8b7";
const ADDRESS = "bc1qple0qagzssapvsmksz7z74v6m8qqz8xm2l68a6";
const GENESIS_COINBASE =
  "01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff4d04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73ffffffff0100f2052a01000000434104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac00000000";

hashes.sha256 = sha256;
hashes.hmacSha256 = (k, m) => hmac(sha256, k, m);

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
}

async function step(name, fn) {
  try {
    const r = await fn();
    check(name, r !== false, typeof r === "string" ? r : "");
  } catch (err) {
    check(name, false, String(err).split("\n")[0].slice(0, 180));
  }
}

function base58(bytes) {
  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let num = 0n;
  for (const b of bytes) num = (num << 8n) | BigInt(b);
  let out = "";
  while (num > 0n) {
    out = ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return "1".repeat(zeros) + out;
}

function hash160(b) {
  return ripemd160(sha256(b));
}

function p2pkhAddress(pub) {
  const payload = new Uint8Array([0x00, ...hash160(pub)]);
  return base58(new Uint8Array([...payload, ...sha256(sha256(payload)).slice(0, 4)]));
}

function bitcoinMessageHash(message) {
  const MAGIC = "Bitcoin Signed Message:\n";
  const enc = new TextEncoder();
  const m = enc.encode(MAGIC);
  const s = enc.encode(message);
  const payload = new Uint8Array([m.length, ...m, s.length, ...s]);
  return sha256(sha256(payload));
}

function signedMessageVector() {
  const priv = new Uint8Array(32).fill(5);
  const pub = getPublicKey(priv, true);
  const address = p2pkhAddress(pub);
  const message = "live e2e signature check";
  const recovered = sign(bitcoinMessageHash(message), priv, { format: "recovered", prehash: false });
  const sig = new Uint8Array([27 + recovered[0] + 4, ...recovered.subarray(1)]);
  return { address, message, signature: Buffer.from(sig).toString("base64") };
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const networkRequests = [];
page.on("request", (r) => {
  if (r.url().includes("/api/")) networkRequests.push(r.url());
});

const go = async (path) => {
  await page.goto(BASE + path, { waitUntil: "networkidle", timeout: 90000 });
  await page.waitForTimeout(600);
};

// ── 1. Home dashboard ─────────────────────────────────────────────────────────
await step("home: six stat tiles", async () => {
  await go("/");
  return (await page.locator(".stat-strip .stat").count()) >= 6;
});
await step("home: latest blocks and transactions have rows", async () => {
  return (await page.locator(".row").count()) >= 8;
});
await step("home: PQSB lens panel", async () => (await page.getByText("Quantum-safe spends tracked").count()) > 0);
await step("home: Savant explain box", async () => (await page.locator(".explain-box").count()) > 0);
await step("home: live BTC price chart draws", async () => {
  await page.waitForFunction(
    () => (document.querySelector(".price-line")?.getAttribute("d")?.length ?? 0) > 30,
    undefined,
    { timeout: 60000 },
  );
  return (await page.locator(".price-dot").count()) > 0;
});
await step("home: fear & greed table renders", async () => {
  await page.waitForSelector(".fng-now", { timeout: 60000 });
  return (await page.locator("table.data tbody tr").count()) >= 10;
});

// ── 2. Search ────────────────────────────────────────────────────────────────
await step("search: block height resolves", async () => {
  await page.fill(".search input", "978456");
  await page.click(".search button");
  await page.waitForURL(/\/block\//, { timeout: 45000 });
  await page.waitForSelector("h1:has-text('Block #')", { timeout: 45000 });
  const h1 = await page.textContent("h1");
  return /Block #978,456/.test(h1 ?? "");
});
await step("search: txid resolves", async () => {
  await page.fill(".search input", TXID);
  await page.click(".search button");
  await page.waitForURL(new RegExp(`/tx/${TXID}`), { timeout: 45000 });
  return true;
});
await step("search: address resolves", async () => {
  await page.fill(".search input", ADDRESS);
  await page.click(".search button");
  await page.waitForURL(new RegExp(`/address/${ADDRESS}`), { timeout: 45000 });
  return true;
});
await step("search: unknown query shows a message", async () => {
  await page.fill(".search input", "definitely-not-a-chain-thing");
  await page.click(".search button");
  await page.waitForSelector(".search-msg", { timeout: 20000 });
  return (await page.textContent(".search-msg"))?.includes("No block") ?? false;
});

// ── 3. Blocks ───────────────────────────────────────────────────────────────
await step("blocks: list and load older", async () => {
  await go("/blocks");
  await page.waitForSelector(".panel .row", { timeout: 30000 });
  const before = await page.locator(".panel .row").count();
  await page.click(".load-more");
  await page.waitForFunction((n) => document.querySelectorAll(".panel .row").length > n, before, { timeout: 45000 });
  const after = await page.locator(".panel .row").count();
  return before >= 10 && after > before;
});

// ── 4. Block detail + PQSB scan ──────────────────────────────────────────────
await step("block: header table", async () => {
  await go("/block/978456");
  return (await page.getByText("Block header").count()) > 0;
});
await step("block: transactions page loads", async () => (await page.getByText(/Transactions in this block \(\d+ loaded\)/).count()) > 0);
await step("block: PQSB scan returns a page", async () => {
  await page.click("text=Scan this block");
  await page.waitForSelector("text=/Scanned txs/", { timeout: 60000 });
  return (await page.getByText(/Scanned txs \d+–\d+ of/).count()) > 0;
});

// ── 5. Transaction detail ───────────────────────────────────────────────────
await step("tx: summary and inputs/outputs", async () => {
  await go(`/tx/${TXID}`);
  return (await page.getByText("Summary").count()) > 0 && (await page.getByText(/Inputs \(1\)/).count()) > 0;
});
await step("tx: PQSB analysis marks the verified spend", async () => {
  return (await page.getByText("verified spend").count()) > 0;
});
await step("tx: raw hex toggle", async () => {
  await page.click("text=Show hex");
  await page.waitForSelector(".hexbox", { timeout: 30000 });
  const hex = await page.textContent(".hexbox");
  return (hex ?? "").length > 100;
});
await step("tx: Savant explain (cached)", async () => {
  await page.click("text=/Explain (again|this transaction)/");
  await page.waitForSelector(".prose", { timeout: 90000 });
  const text = await page.textContent(".prose");
  return (text ?? "").length > 100;
});

// ── 6. Address ──────────────────────────────────────────────────────────────
await step("address: balance, txs and UTXO tab", async () => {
  await go(`/address/${ADDRESS}`);
  const balance = await page.getByText("Balance").count();
  const txRows = await page.locator(".row").count();
  await page.click("text=/^UTXOs/");
  await page.waitForTimeout(500);
  return balance > 0 && txRows > 0;
});

// ── 7. Mempool ──────────────────────────────────────────────────────────────
await step("mempool: stats, projection and histogram", async () => {
  await go("/mempool");
  return (
    (await page.getByText("Projected blocks").count()) > 0 &&
    (await page.getByText("Fee histogram").count()) > 0 &&
    (await page.locator(".row").count()) > 0
  );
});

// ── 8. Mining ──────────────────────────────────────────────────────────────
await step("mining: pools show numbers and the difficulty chart renders", async () => {
  await go("/mining");
  await page.waitForFunction(
    () => {
      const svg = document.querySelector('svg[aria-label="Difficulty history"]');
      return (svg?.querySelector("path")?.getAttribute("d")?.length ?? 0) > 1000;
    },
    undefined,
    { timeout: 60000 },
  );
  await page.waitForSelector("table.data tbody tr", { timeout: 30000 });
  const cells = await page.locator("table.data tbody tr:first-child td").allTextContents();
  return cells.length >= 5 && !cells.includes("—");
});

// ── 9. Lightning ────────────────────────────────────────────────────────────
await step("lightning: stats and rankings", async () => {
  await go("/lightning");
  return (await page.getByText("Most connected nodes").count()) > 0 && (await page.getByText("Most liquid nodes").count()) > 0;
});
await step("lightning: search returns rows", async () => {
  await go("/lightning");
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.fill(".explain-form input", "ACINQ");
    await page.click(".explain-form button");
    try {
      await page.waitForSelector(".explain-box .row, .explain-error", { timeout: 60000 });
    } catch {
      return false;
    }
    if ((await page.locator(".explain-box .row").count()) > 0) return true;
    await page.waitForTimeout(8000);
  }
  return false;
});
await step("lightning: node detail page", async () => {
  const nodePath = "/lightning/node/03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f";
  for (let attempt = 0; attempt < 3; attempt++) {
    await go(nodePath);
    try {
      await page.waitForSelector("text=Node details", { timeout: 45000 });
      return (await page.getByText("ACINQ").count()) > 0;
    } catch {
      await page.waitForTimeout(3000);
    }
  }
  return false;
});

// ── 10. Tools ──────────────────────────────────────────────────────────────
await step("tools: index has four tools", async () => {
  await go("/tools");
  return (await page.locator(".card").count()) >= 4;
});
await step("tools/fee: 200 vB × 5 sat/vB = 1,000 sats", async () => {
  await go("/tools/fee");
  await page.fill('label:has-text("Virtual size") input', "200");
  await page.fill('label:has-text("Fee rate") input', "5");
  return (await page.getByText("1,000 sats").count()) > 0;
});
await step("tools/verify: real signature matches its address", async () => {
  const v = signedMessageVector();
  await go("/tools/verify");
  await page.fill('label:has-text("Address") input', v.address);
  await page.fill("textarea", v.message);
  await page.fill('label:has-text("Signature") input', v.signature);
  await page.click("button:has-text('Verify')");
  await page.waitForSelector(".badge", { timeout: 20000 });
  return (await page.getByText("valid signature for this address").count()) > 0;
});
await step("tools/broadcast: decodes the genesis coinbase without sending", async () => {
  await go("/tools/broadcast");
  await page.fill("textarea", GENESIS_COINBASE);
  await page.click("text=Preview / decode (no broadcast)");
  await page.waitForSelector("text=Preview", { timeout: 20000 });
  return (await page.getByText("4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b").count()) > 0;
});
await step("tools/boost: CPFP and RBF figures for a mempool tx", async () => {
  const recent = await (await fetch(`${BASE}/api/recent`)).json();
  const txid = recent[0]?.txid;
  if (!txid) return "no recent tx";
  await go("/tools/boost");
  await page.fill(".explain-form input", txid);
  await page.click(".explain-form button");
  await page.waitForSelector("text=CPFP: child pays for parent", { timeout: 30000 });
  return (await page.getByText("Child must pay at least").count()) > 0;
});

await step("pqsb explainer: lab runs both searches", async () => {
  await go("/pqsb/explainer");
  await page.click("text=Run the owner's search");
  await page.click("text=Run the adversary's search");
  const nums = await page.locator(".race-num").allTextContents();
  return nums.length === 2 && nums.every((n) => /tries|no luck/.test(n));
});

// ── 11. Network switch (real-time) ──────────────────────────────────────────
await step("network: switching to Signet refetches with network=signet", async () => {
  await go("/");
  networkRequests.length = 0;
  await page.selectOption(".net-select", "signet");
  await page.waitForTimeout(4000);
  const signet = networkRequests.filter((u) => u.includes("network=signet")).length;
  await page.selectOption(".net-select", "mainnet");
  await page.waitForTimeout(1500);
  return signet >= 3;
});
await step("network: signet blocks page shows signet heights", async () => {
  await go("/blocks");
  await page.selectOption(".net-select", "signet");
  await page.waitForFunction(
    () => {
      const t = document.querySelector(".panel .row-title a")?.textContent ?? "";
      const m = t.match(/#([\d,]+)/);
      return m ? Number(m[1].replace(/,/g, "")) < 1_000_000 : false;
    },
    undefined,
    { timeout: 60000 },
  );
  const first = (await page.textContent(".panel .row-title a")) ?? "";
  await page.selectOption(".net-select", "mainnet");
  return /#\d/.test(first);
});

await page.screenshot({ path: "shots/live-e2e-final.png" });
await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log("FAILED:", failed.map((f) => f.name).join(" | "));
  process.exit(1);
}
