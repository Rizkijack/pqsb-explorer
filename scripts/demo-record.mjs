// Records a scripted demo of the live PQSB Explorer with Playwright video.
// Output: demo/raw/*.webm, timings in demo/timings.json.
// Then convert with ffmpeg (see scripts/demo-encode.mjs or the README notes).
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = process.argv[2] ?? "https://pqsb-explorer.0xjustshrimp.workers.dev";
const OUT = "demo";
const TXID = "aa73b4816285c47069c989753a756c0afe24924a7140fd4456d8c1459e3bc8b7";
const GENESIS =
  "01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff4d04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73ffffffff0100f2052a01000000434104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac00000000";
const SEGWIT =
  "02000000000101" +
  "aa".repeat(32) +
  "00000000" +
  "00" +
  "ffffffff" +
  "01" +
  "e803000000000000" +
  "16" +
  "0014" +
  "bb".repeat(20) +
  "02" +
  "01" +
  "cc" +
  "02" +
  "dddd" +
  "00000000";

const TITLE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:#08080b;color:#f5f5f6;overflow:hidden}
  body{display:grid;place-items:center;font-family:Inter,'Segoe UI',Arial,sans-serif}
  .wrap{text-align:center}
  .mark{font-weight:900;font-size:180px;line-height:.9;letter-spacing:-.06em;
    background:linear-gradient(120deg,#4f8cff,#c8ff3d);-webkit-background-clip:text;background-clip:text;color:transparent}
  .sub{margin-top:8px;font-size:34px;font-weight:800;letter-spacing:-.03em}
  .line{margin-top:18px;font-family:ui-monospace,Consolas,monospace;font-size:13px;letter-spacing:.22em;color:#7f7f8c;text-transform:uppercase}
  .dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#22c55e;margin-right:8px}
</style></head><body><div class="wrap">
  <div class="mark">PQSB</div>
  <div class="sub">Bitcoin, with a quantum lens.</div>
  <div class="line"><span class="dot"></span>demo · december 2026</div>
</div></body></html>`;

mkdirSync(`${OUT}/raw`, { recursive: true });

const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL ?? "chrome", headless: true });
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  recordVideo: { dir: `${OUT}/raw`, size: { width: 1280, height: 800 } },
  bypassCSP: true,
});
const page = await context.newPage();
const video = page.video();
const t0 = Date.now();
const timings = [];

await page.addInitScript(() => {
  const inject = () => {
    if (!document.body || document.getElementById("demo-ui")) return;
    const style = document.createElement("style");
    style.id = "demo-ui";
    style.textContent = `
      #demo-sub{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483647;
        max-width:82%;padding:10px 18px;border-radius:10px;background:rgba(8,8,11,.88);
        border:1px solid rgba(79,140,255,.45);color:#e7e9ee;font:600 15px/1.4 Inter,'Segoe UI',Arial,sans-serif;
        text-align:center;backdrop-filter:blur(6px);box-shadow:0 8px 30px rgba(0,0,0,.5)}
      #demo-badge{position:fixed;right:18px;top:16px;z-index:2147483647;padding:5px 10px;border-radius:999px;
        background:rgba(8,8,11,.85);border:1px solid #2a2a3a;color:#8f93a3;
        font:600 10px/1 ui-monospace,Consolas,monospace;letter-spacing:.14em}
      #demo-cursor{position:fixed;left:0;top:0;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;
        border:2px solid #c8ff3d;background:rgba(200,255,61,.18);z-index:2147483647;pointer-events:none;
        box-shadow:0 0 12px rgba(200,255,61,.6);transition:transform .08s linear}
      #demo-ripple{position:fixed;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;
        border:2px solid #c8ff3d;z-index:2147483646;pointer-events:none;opacity:0}
      #demo-ripple.go{animation:demo-ripple .5s ease-out forwards}
      @keyframes demo-ripple{0%{opacity:.9;transform:scale(1)}100%{opacity:0;transform:scale(3.2)}}
    `;
    document.head.appendChild(style);
    const sub = document.createElement("div");
    sub.id = "demo-sub";
    const badge = document.createElement("div");
    badge.id = "demo-badge";
    const cursor = document.createElement("div");
    cursor.id = "demo-cursor";
    const ripple = document.createElement("div");
    ripple.id = "demo-ripple";
    document.body.append(sub, badge, cursor, ripple);
    sub.textContent = sessionStorage.getItem("demo-caption") ?? "";
    badge.textContent = sessionStorage.getItem("demo-badge") ?? "";
    document.addEventListener("mousemove", (e) => {
      cursor.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
      ripple.style.left = `${e.clientX}px`;
      ripple.style.top = `${e.clientY}px`;
    });
    document.addEventListener("mousedown", () => {
      ripple.classList.remove("go");
      void ripple.offsetWidth;
      ripple.classList.add("go");
    });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", inject);
  else inject();
});

async function setCaption(text, stepNo, total) {
  await page.evaluate(
    ({ text, stepNo, total }) => {
      const sub = document.getElementById("demo-sub");
      const badge = document.getElementById("demo-badge");
      if (sub) sub.textContent = text;
      if (badge) badge.textContent = `STEP ${stepNo} / ${total}`;
      try {
        sessionStorage.setItem("demo-caption", text);
        sessionStorage.setItem("demo-badge", `STEP ${stepNo} / ${total}`);
      } catch {
        // private mode: captions just won't survive a navigation
      }
    },
    { text, stepNo, total },
  );
}

async function moveTo(locator, { steps = 14 } = {}) {
  const el = locator.first();
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  if (!box) throw new Error("element has no box");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y, { steps });
  await page.waitForTimeout(260);
  return { x, y };
}

async function clickEl(locator) {
  await moveTo(locator);
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
  await page.waitForTimeout(350);
}

async function fillEl(locator, value) {
  await clickEl(locator);
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Delete");
  await page.keyboard.type(value, { delay: 22 });
}

const SCENES = [
  {
    caption: "PQSB Explorer: a Bitcoin block explorer with a quantum lens.",
    run: async () => {
      await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForSelector(".poster-title", { timeout: 60000 });
      await page.waitForTimeout(1200);
    },
  },
  {
    caption: "Live market data: BTC price chart and the Fear & Greed index.",
    run: async () => {
      await page.mouse.wheel(0, 1150);
      await page.waitForTimeout(1800);
    },
  },
  {
    caption: "Search any address, transaction, block or hash.",
    run: async () => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await fillEl(page.locator(".search input"), TXID);
      await clickEl(page.locator(".search button"));
      await page.waitForURL(/\/tx\//, { timeout: 60000 });
      await page.waitForSelector("text=PQSB analysis", { timeout: 60000 });
    },
  },
  {
    caption: "Each transaction is fingerprinted: verified PQSB spend or candidate.",
    run: async () => {
      await page.waitForTimeout(1500);
    },
  },
  {
    caption: "SubQ Savant reads the full transaction and every script, then explains it.",
    run: async () => {
      await clickEl(page.locator("text=/Explain (again|this transaction)/"));
      await page.waitForSelector(".prose", { timeout: 120000 });
      await page.waitForTimeout(1200);
    },
  },
  {
    caption: "Blocks carry pool, reward, fees and chain status.",
    run: async () => {
      await page.goto(BASE + "/block/978456", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForSelector("text=Mining pool", { timeout: 60000 });
      await page.waitForTimeout(900);
    },
  },
  {
    caption: "Scan any block for PQSB script shapes, page by page.",
    run: async () => {
      await clickEl(page.locator("text=Scan this block"));
      await page.waitForSelector("text=/Scanned txs/", { timeout: 90000 });
      await page.waitForTimeout(900);
    },
  },
  {
    caption: "Tools: a fee calculator, message verification, CPFP/RBF, broadcast.",
    run: async () => {
      await page.goto(BASE + "/tools/fee", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForSelector("text=Fee calculator", { timeout: 60000 });
      await fillEl(page.locator('label:has-text("Virtual size") input'), "200");
      await fillEl(page.locator('label:has-text("Fee rate") input'), "5");
      await page.waitForTimeout(700);
    },
  },
  {
    caption: "Decode a raw transaction locally, then broadcast only after confirming.",
    run: async () => {
      await page.goto(BASE + "/tools/broadcast", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForSelector("text=Raw transaction hex", { timeout: 60000 });
      await clickEl(page.locator("text=Package (CPFP)"));
      await fillEl(page.locator("textarea"), GENESIS + "\n" + SEGWIT);
      await clickEl(page.locator("text=Preview / decode (no broadcast)"));
      await page.waitForSelector("text=Package preview", { timeout: 60000 });
      await page.waitForTimeout(900);
    },
  },
  {
    caption: "Lightning Network explorer from public gossip data.",
    run: async () => {
      await page.goto(BASE + "/lightning", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForSelector("text=Most connected nodes", { timeout: 60000 });
      await page.waitForTimeout(1200);
    },
  },
  {
    caption: "One switch for mainnet, testnet, testnet4 and signet.",
    run: async () => {
      await page.selectOption(".net-select", "signet");
      await page.waitForTimeout(2500);
      await page.selectOption(".net-select", "mainnet");
      await page.waitForTimeout(1200);
    },
  },
  {
    caption: "Live at pqsb-explorer.0xjustshrimp.workers.dev",
    run: async () => {
      await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForTimeout(2200);
    },
  },
];

// title card, recorded as the first screen
try {
  await setCaption("PQSB Explorer demo", 0, SCENES.length);
  await page.goto("data:text/html," + encodeURIComponent(TITLE_HTML));
  await page.waitForTimeout(2600);

  let stepNo = 0;
  for (const scene of SCENES) {
    stepNo++;
    timings.push({ step: stepNo, text: scene.caption, offsetMs: Date.now() - t0 });
    await setCaption(scene.caption, stepNo, SCENES.length);
    await page.waitForTimeout(200);
    await scene.run();
    const readMs = Math.max(1500, scene.caption.length * 45);
    await page.waitForTimeout(readMs);
  }

  await setCaption("Built for the Contextmaxxing Competition with SubQ Savant.", 0, SCENES.length);
  await page.waitForTimeout(2200);
} finally {
  writeFileSync(
    `${OUT}/timings.json`,
    JSON.stringify({ base: BASE, startedAt: new Date(t0).toISOString(), timings }, null, 2),
  );
  await context.close();
  await browser.close();
}

const videoPath = await video.path();
console.log("recorded:", videoPath);
