import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const base = process.env.BASE ?? "http://127.0.0.1:8788";
const routes = [
  ["home", "/"],
  ["blocks", "/blocks"],
  ["block", "/block/978456"],
  ["tx", "/tx/aa73b4816285c47069c989753a756c0afe24924a7140fd4456d8c1459e3bc8b7"],
  ["address", "/address/bc1qple0qagzssapvsmksz7z74v6m8qqz8xm2l68a6"],
  ["mempool", "/mempool"],
  ["mining", "/mining"],
  ["lightning", "/lightning"],
  ["broadcast", "/tools/broadcast"],
  ["txs", "/txs"],
  ["tools", "/tools"],
  ["fee", "/tools/fee"],
  ["verify", "/tools/verify"],
  ["boost", "/tools/boost"],
  ["pqsb", "/pqsb"],
  ["explainer", "/pqsb/explainer"],
  ["api", "/api-docs"],
];

mkdirSync("shots", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
for (const [name, route] of routes) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base + route, { waitUntil: "networkidle", timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `shots/${name}-1440.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `shots/${name}-390.png` });
  await page.close();
  console.log("shot", name);
}
await browser.close();
console.log("done");
