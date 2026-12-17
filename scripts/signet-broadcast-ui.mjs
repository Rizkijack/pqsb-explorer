// Broadcast the signed signet spend through the live /tools/broadcast UI,
// then confirm the txid on signet Esplora. Run after .secrets/signet-spend.json exists.
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const spend = JSON.parse(readFileSync(".secrets/signet-spend.json", "utf8"));
const BASE = process.argv[2] ?? "https://pqsb-explorer.0xjustshrimp.workers.dev";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(`${BASE}/tools/broadcast`, { waitUntil: "networkidle", timeout: 90000 });
await page.selectOption(".net-select", "signet");
await page.waitForTimeout(1200); // the page remounts on a network switch

await page.fill("textarea", spend.hex);
await page.click("text=Preview / decode (no broadcast)");
await page.waitForSelector("text=Preview", { timeout: 30000 });
const preview = (await page.textContent(".kpi .value.mono")) ?? "";
if (!preview.includes(spend.txid)) throw new Error(`preview txid mismatch: ${preview}`);

await page.check("input[type=checkbox]");
await page.click("text=Broadcast transaction");
const outcome = await Promise.race([
  page.waitForSelector("text=Accepted as", { timeout: 180000 }).then(() => "accepted"),
  page.waitForSelector("text=Broadcast failed", { timeout: 180000 }).then(() => "failed"),
]).catch(() => "timeout");
console.log("UI outcome:", outcome);
const body = ((await page.textContent("body")) ?? "").replace(/\s+/g, " ");
const line = body.match(/Accepted as[^A-Z]*|Broadcast failed[^A-Z]*/)?.[0] ?? "";
console.log("UI message:", line.slice(0, 160));
await page.screenshot({ path: "shots/signet-broadcast.png" });

let seen = false;
for (let i = 0; i < 6 && !seen; i++) {
  const res = await fetch(`https://mempool.space/signet/api/tx/${spend.txid}`);
  if (res.ok) {
    seen = true;
    const status = await (await fetch(`https://mempool.space/signet/api/tx/${spend.txid}/status`)).json();
    console.log("signet sees the tx:", JSON.stringify(status));
  } else {
    await new Promise((r) => setTimeout(r, 10000));
  }
}
await browser.close();
if (!seen) {
  console.log("signet does not see the tx yet (the broadcast may still be propagating)");
  process.exit(1);
}
