import { useEffect, useState } from "react";

export interface Watched {
  address: string;
  added: number;
}

const KEY = "pqsb.watchlist.v1";
const EVENT = "pqsb:watchlist";

export function getWatchlist(): Watched[] {
  try {
    const raw = localStorage.getItem(KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (x): x is Watched => !!x && typeof (x as Watched).address === "string" && (x as Watched).address.length > 0,
    );
  } catch {
    return [];
  }
}

function save(list: Watched[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // storage blocked: the watchlist just does not persist
  }
  window.dispatchEvent(new Event(EVENT));
}

export function isWatched(address: string): boolean {
  return getWatchlist().some((w) => w.address === address);
}

export function toggleWatch(address: string): boolean {
  const list = getWatchlist();
  const exists = list.some((w) => w.address === address);
  if (exists) save(list.filter((w) => w.address !== address));
  else save([{ address, added: Date.now() }, ...list]);
  return !exists;
}

export function removeWatch(address: string): void {
  save(getWatchlist().filter((w) => w.address !== address));
}

export function useWatchlist(): Watched[] {
  const [list, setList] = useState<Watched[]>(getWatchlist);
  useEffect(() => {
    const on = () => setList(getWatchlist());
    window.addEventListener(EVENT, on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.removeEventListener("storage", on);
    };
  }, []);
  return list;
}
