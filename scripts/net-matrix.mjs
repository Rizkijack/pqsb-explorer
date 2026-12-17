// Quick live matrix: one core endpoint per supported network.
const BASE = process.argv[2] ?? "https://pqsb-explorer.0xjustshrimp.workers.dev";
for (const n of ["mainnet", "testnet", "testnet4", "signet"]) {
  const r = await fetch(`${BASE}/api/network?network=${n}`);
  const j = await r.json();
  console.log(
    n.padEnd(8),
    r.status,
    "tip",
    j.tip?.height ?? "null",
    "| mempool",
    j.mempool?.count ?? "-",
    "| fee",
    j.fees?.fastestFee ?? "-",
    "| USD",
    j.price?.USD ?? "-",
  );
}
