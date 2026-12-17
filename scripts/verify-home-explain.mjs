import { chromium } from "playwright";

const base = "https://pqsb-explorer.0xjustshrimp.workers.dev";
const txid = "aa73b4816285c47069c989753a756c0afe24924a7140fd4456d8c1459e3bc8b7";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.on("console", (m) => {
  if (m.type() === "error") console.log("[console error]", m.text());
});
await page.goto(base + "/", { waitUntil: "networkidle", timeout: 60000 });
await page.waitForSelector(".explain-box", { timeout: 20000 });
await page.fill(".explain-form input", txid);
await page.click(".explain-form button");
await page.waitForSelector(".explain-result", { timeout: 30000 });
const text = (await page.textContent(".explain-text")) ?? "";
const meta = (await page.textContent(".explain-meta")) ?? "";
console.log("RESULT OK, first 200 chars:");
console.log(text.slice(0, 200));
console.log("META:", meta.replace(/\s+/g, " ").trim());
await page.screenshot({ path: "shots/home-explain-live.png" });
await browser.close();
