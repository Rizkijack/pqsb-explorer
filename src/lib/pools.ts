// Best-effort mining pool identification from a coinbase scriptSig.
// The tag is what pools put in the coinbase; it is not consensus data.

const POOL_TAGS: { tag: string; name: string }[] = [
  { tag: "Foundry USA", name: "Foundry USA" },
  { tag: "AntPool", name: "AntPool" },
  { tag: "F2Pool", name: "F2Pool" },
  { tag: "ViaBTC", name: "ViaBTC" },
  { tag: "MARA", name: "MARA Pool" },
  { tag: "Braiins", name: "Braiins Pool" },
  { tag: "slush", name: "Braiins Pool" },
  { tag: "Luxor", name: "Luxor" },
  { tag: "OCEAN", name: "OCEAN" },
  { tag: "SpiderPool", name: "SpiderPool" },
  { tag: "SECPOOL", name: "SECPOOL" },
  { tag: "Binance", name: "Binance Pool" },
  { tag: "Coinbase", name: "Coinbase" },
  { tag: "SBI Crypto", name: "SBI Crypto" },
  { tag: "Ultimus", name: "Ultimus" },
  { tag: "KuCoin", name: "KuCoin Pool" },
  { tag: "OKX", name: "OKX Pool" },
  { tag: "BTC.com", name: "BTC.com" },
  { tag: "Poolin", name: "Poolin" },
  { tag: "EMCD", name: "EMCD" },
  { tag: "WhitePool", name: "WhitePool" },
  { tag: "NiceHash", name: "NiceHash" },
];

/** Printable ASCII of a hex script (opcodes included); enough to find a tag. */
export function scriptToText(hex: string): string {
  let out = "";
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const c = parseInt(hex.slice(i, i + 2), 16);
    out += c >= 32 && c < 127 ? String.fromCharCode(c) : " ";
  }
  return out;
}

export function identifyPool(coinbaseScriptSigHex: string): string | null {
  const text = scriptToText(coinbaseScriptSigHex).toLowerCase();
  for (const { tag, name } of POOL_TAGS) {
    if (text.includes(tag.toLowerCase())) return name;
  }
  return null;
}
