/** Browser-only download helpers. Kept out of the pure export/test modules. */

import { WATCHLIST_JSON_MAX_BYTES } from "./watchlistExport";

export function downloadTextFile(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function downloadWatchlistJson(json: string): void {
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > WATCHLIST_JSON_MAX_BYTES) {
    throw new Error(
      `This watchlist export is ${Math.ceil(bytes / 1000)} kB, above the ${
        WATCHLIST_JSON_MAX_BYTES / 1000
      } kB import limit. Shorten notes or remove entries before exporting.`,
    );
  }
  downloadTextFile(`pqsb-watchlist-${new Date().toISOString().slice(0, 10)}.json`, json, "application/json");
}

export function downloadAddressCsv(kind: "transactions" | "utxos", address: string, csv: string): void {
  const safe = address.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "address";
  downloadTextFile(`pqsb-${safe}-${kind}.csv`, csv, "text/csv;charset=utf-8");
}