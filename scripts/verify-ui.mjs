import { chromium } from "playwright";

const base = process.env.BASE ?? "http://127.0.0.1:8788";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

// 1) the full-chain difficulty chart really renders
await page.goto(base + "/mining", { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(1500);
const chart = await page.evaluate(() => {
  const svg = document.querySelector('svg[aria-label="Difficulty history"]');
  if (!svg) return { ok: false };
  const paths = [...svg.querySelectorAll("path")].map((p) => (p.getAttribute("d") ?? "").length);
  return { ok: true, paths, ticks: svg.querySelectorAll("text").length };
});
console.log("mining chart:", JSON.stringify(chart));

// 2) each tool page mounts its form
for (const [path, selector] of [
  ["/tools/fee", "form, .kpi"],
  ["/tools/verify", "form"],
  ["/tools/boost", "form"],
]) {
  await page.goto(base + path, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(300);
  console.log(path, (await page.locator(selector).count()) > 0 ? "ok" : "MISSING");
}

// 3) the network switch actually drives API calls with network=signet
await page.goto(base + "/", { waitUntil: "networkidle", timeout: 60000 });
const reqs = [];
page.on("request", (r) => {
  if (r.url().includes("/api/")) reqs.push(r.url());
});
await page.selectOption(".net-select", "signet");
await page.waitForTimeout(3000);
const signetReqs = reqs.filter((u) => u.includes("network=signet")).length;
console.log("signet API requests after switch:", signetReqs);
const tip = (await page.textContent(".topstrip"))?.replace(/\s+/g, " ").slice(0, 140);
console.log("topstrip:", tip);
await page.selectOption(".net-select", "mainnet");

// 4) the PQSB explainer lab runs both searches
await page.goto(base + "/pqsb/explainer", { waitUntil: "networkidle", timeout: 60000 });
await page.click("text=Run the owner's search");
await page.click("text=Run the adversary's search");
await page.waitForTimeout(500);
const raceNums = await page.locator(".race-num").allTextContents();
console.log("explainer race:", JSON.stringify(raceNums));

// 5) the difficulty chart shows a tooltip on hover
await page.goto(base + "/mining", { waitUntil: "networkidle", timeout: 60000 });
const svg = page.locator('svg[aria-label="Difficulty history"]');
await svg.scrollIntoViewIfNeeded();
await page.waitForTimeout(800);
const box = await svg.boundingBox();
const before = await svg.locator("text").count();
if (box) await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
await page.waitForTimeout(300);
const after = await svg.locator("text").count();
console.log("chart tooltip texts: before", before, "after", after);

await browser.close();
