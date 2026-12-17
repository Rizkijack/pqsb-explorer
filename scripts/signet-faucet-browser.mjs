// Try the captcha signet faucet in a real browser. If Turnstile does not
// hand out a token on its own, stop: solving the challenge is the human's job.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";

const wallet = JSON.parse(readFileSync(".secrets/signet-wallet.json", "utf8"));
const url = process.argv[2] ?? "https://alt.signetfaucet.com/";

const browser = await chromium.launch({ channel: "chrome", headless: process.argv[3] !== "headed" });
const page = await browser.newPage();
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(6000);

const hasInput = await page.locator("#address").count();
console.log("faucet page:", url, "| address input:", hasInput);
if (hasInput) {
  await page.fill("#address", wallet.address);
  await page.waitForTimeout(10000);
  const token = await page.evaluate(() => (window.turnstile ? window.turnstile.getResponse() : "") ?? "");
  console.log("turnstile token:", token ? `present (${token.length} chars)` : "absent");
  if (token) {
    await page.click("#sendButton");
    await page.waitForTimeout(10000);
    const msg = (await page.textContent("#faucet_err"))?.replace(/\s+/g, " ").slice(0, 300);
    console.log("faucet message:", msg);
  }
}
await page.screenshot({ path: "shots/faucet.png" });
await browser.close();
