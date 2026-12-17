// Claim signet sats for the wallet in .secrets/signet-wallet.json from the
// ArkFaucet agent API (no captcha), then poll the private status URL.
// The status token is never printed: it goes to .secrets/faucet-claim.json.
import { readFileSync, writeFileSync } from "node:fs";

const WALLET = ".secrets/signet-wallet.json";
const CLAIM = ".secrets/faucet-claim.json";
const API = "https://arkfaucet.com/api";
const AMOUNT = Number(process.argv[2] ?? 1500);

const wallet = JSON.parse(readFileSync(WALLET, "utf8"));

async function post() {
  const res = await fetch(`${API}/request`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rail: "onchain", destination: wallet.address, amount_sats: AMOUNT }),
  });
  const body = await res.json();
  writeFileSync(CLAIM, JSON.stringify({ claimedAt: new Date().toISOString(), httpStatus: res.status, ...body }, null, 2), {
    mode: 0o600,
  });
  console.log("claim HTTP", res.status, "status:", body.status ?? body.error ?? "?");
  return body;
}

async function poll(statusUrl, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const res = await fetch(statusUrl);
    const body = await res.json();
    const state = body.status ?? body.state ?? "?";
    console.log(`poll ${i + 1}: ${state}`);
    if (["sent", "failed", "unknown"].includes(state)) return body;
    await new Promise((r) => setTimeout(r, 6000));
  }
  return null;
}

let claim;
try {
  claim = JSON.parse(readFileSync(CLAIM, "utf8"));
  console.log("reusing saved claim");
} catch {
  claim = await post();
}

const statusUrl = claim.claim_status_url ?? claim.status_url;
if (!statusUrl) {
  console.log("no status url; response keys:", Object.keys(claim).join(", "));
  process.exit(1);
}
const final = await poll(statusUrl);
console.log("final:", final ? JSON.stringify({ status: final.status, txid: final.txid ?? final.tx_id ?? null }) : "timeout");
