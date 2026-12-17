// Verify in the deployed UI that the signet spend is visible (mempool) after broadcast.
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const spend = JSON.parse(readFileSync(".secrets/signet-spend.json", "utf8"));
const BASE = process.argv[2] ?? "https://pqsb-explorer.0xjustshrimp.workers.dev";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(`${BASE}/tx/${spend.txid}`, { waitUntil: "networkidle", timeout: 90000 });
await page.selectOption(".net-select", "signet");
await page.waitForTimeout(3000);
const head = ((await page.textContent(".page-head h1")) ?? "").replace(/\s+/g, " ");
const kv = ((await page.textContent(".kv")) ?? "").replace(/\s+/g, " ");
console.log("heading:", head);
console.log("mempool status shown:", /Unconfirmed \(mempool\)/.test(kv));
console.log("inputs/outputs shown:", /Inputs \(1\)/.test(await page.textContent("body")));
await page.screenshot({ path: "shots/signet-tx-ui.png" });
await browser.close();
