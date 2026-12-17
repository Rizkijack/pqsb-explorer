import { useEffect, useState } from "react";

export type Network = "mainnet" | "testnet" | "testnet4" | "signet";

const KEY = "pqsb.network";
const EVENT = "pqsb:network";

export const NETWORKS: { id: Network; label: string; short: string }[] = [
  { id: "mainnet", label: "Bitcoin mainnet", short: "Mainnet" },
  { id: "testnet", label: "Bitcoin testnet3", short: "Testnet" },
  { id: "testnet4", label: "Bitcoin testnet4", short: "Testnet4" },
  { id: "signet", label: "Bitcoin signet", short: "Signet" },
];

export function getNetwork(): Network {
  const v = localStorage.getItem(KEY);
  return v === "testnet" || v === "testnet4" || v === "signet" ? v : "mainnet";
}

export function setNetwork(n: Network): void {
  localStorage.setItem(KEY, n);
  window.dispatchEvent(new Event(EVENT));
}

export function useNetwork(): Network {
  const [n, setN] = useState<Network>(getNetwork);
  useEffect(() => {
    const on = () => setN(getNetwork());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return n;
}

export function networkLabel(n: Network): string {
  return NETWORKS.find((x) => x.id === n)?.short ?? "Mainnet";
}

/** Append the active network to an API path. */
export function withNetwork(path: string): string {
  const n = getNetwork();
  if (n === "mainnet") return path;
  return `${path}${path.includes("?") ? "&" : "?"}network=${n}`;
}
