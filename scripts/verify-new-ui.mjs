import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:8788";
const GENESIS =
  "01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff4d04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73ffffffff0100f2052a01000000434104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac00000000";
const SEGWIT =
  "02000000000101" + "aa".repeat(32) + "00000000" + "00" + "ffffffff" + "01" + "e803000000000000" + "16" +
  "0014" + "bb".repeat(20) + "02" + "01" + "cc" + "02" + "dddd" + "00000000";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const out = (name, ok, detail = "") => console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + detail}`);

await page.goto(base + "/block/978456", { waitUntil: "networkidle", timeout: 90000 });
const blockText = await page.textContent("body");
out("block page: pool/reward/subsidy/status rows", /Mining pool/.test(blockText ?? "") && /Block reward/.test(blockText ?? "") && /Subsidy/.test(blockText ?? "") && /Chain status/.test(blockText ?? ""));

await page.goto(base + "/tx/aa73b4816285c47069c989753a756c0afe24924a7140fd4456d8c1459e3bc8b7", { waitUntil: "networkidle", timeout: 90000 });
const txText = await page.textContent("body");
out("tx page: confirmations + RBF + spent by", /Confirmations/.test(txText ?? "") && /Replaceable \(BIP125\)/.test(txText ?? "") && /spent by/.test(txText ?? ""));

await page.goto(base + "/address/bc1qple0qagzssapvsmksz7z74v6m8qqz8xm2l68a6", { waitUntil: "networkidle", timeout: 90000 });
await page.click("text=☆ Watch");
await page.waitForTimeout(300);
out("address: watch toggle", (await page.locator("text=★ Watching").count()) > 0);

await page.goto(base + "/watchlist", { waitUntil: "networkidle", timeout: 90000 });
await page.waitForTimeout(1200);
out("watchlist: shows the saved address", (await page.getByText("bc1qple0qagzssapvsmksz7z74v6m8qqz8xm2l68a6").count()) > 0);

await page.goto(base + "/tools/broadcast", { waitUntil: "networkidle", timeout: 90000 });
await page.click("text=Package (CPFP)");
await page.fill("textarea", GENESIS + "\n" + SEGWIT);
await page.click("text=Preview / decode (no broadcast)");
await page.waitForSelector("text=Package preview", { timeout: 30000 });
out("broadcast: package preview lists both txs", (await page.locator("table.data tbody tr").count()) === 2);

await page.goto(base + "/mempool", { waitUntil: "networkidle", timeout: 90000 });
out("mempool: node fee estimates panel", /Node fee estimates/.test((await page.textContent("body")) ?? ""));

await browser.close();
