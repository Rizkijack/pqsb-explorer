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

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface EventTargetLike {
  dispatchEvent(event: unknown): boolean;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

function storage(): StorageLike | null {
  try {
    const scope = globalThis as { localStorage?: StorageLike; window?: { localStorage?: StorageLike } };
    return scope.localStorage ?? scope.window?.localStorage ?? null;
  } catch {
    return null;
  }
}

function eventTarget(): EventTargetLike | null {
  try {
    return (globalThis as { window?: EventTargetLike }).window ?? null;
  } catch {
    return null;
  }
}

function emit(type: string): void {
  const target = eventTarget();
  if (!target) return;
  try {
    const EventCtor = (globalThis as { Event?: new (name: string) => unknown }).Event;
    if (EventCtor) target.dispatchEvent(new EventCtor(type));
  } catch {
    // Non-browser test environment: there are no listeners to notify.
  }
}

export function getNetwork(): Network {
  const v = storage()?.getItem(KEY);
  return v === "testnet" || v === "testnet4" || v === "signet" ? v : "mainnet";
}

export function setNetwork(n: Network): void {
  try {
    storage()?.setItem(KEY, n);
  } catch {
    // Storage can be blocked; the in-memory event still updates mounted views.
  }
  emit(EVENT);
}

export function useNetwork(): Network {
  const [n, setN] = useState<Network>(getNetwork);
  useEffect(() => {
    const target = eventTarget();
    if (!target) return;
    const on = () => setN(getNetwork());
    target.addEventListener(EVENT, on);
    return () => target.removeEventListener(EVENT, on);
  }, []);
  return n;
}

export function networkLabel(n: Network): string {
  return NETWORKS.find((x) => x.id === n)?.short ?? "Mainnet";
}

/** Append an explicit network to an API path, replacing any existing network param. */
export function withExplicitNetwork(path: string, network: Network): string {
  const queryAt = path.indexOf("?");
  const pathname = queryAt >= 0 ? path.slice(0, queryAt) : path;
  const params = new URLSearchParams(queryAt >= 0 ? path.slice(queryAt + 1) : "");
  params.delete("network");
  params.set("network", network);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/** Append the active network to an API path unless the caller already made it explicit. */
export function withNetwork(path: string): string {
  const n = getNetwork();
  const queryAt = path.indexOf("?");
  if (queryAt >= 0 && new URLSearchParams(path.slice(queryAt + 1)).has("network")) return path;
  if (n === "mainnet") return path;
  return `${path}${path.includes("?") ? "&" : "?"}network=${n}`;
}