import { useEffect, useState } from "react";
import { api } from "./api";

export interface TipInfo {
  height: number | null;
  hash: string | null;
  reorg: boolean;
}

let shared: TipInfo = { height: null, hash: null, reorg: false };
const listeners = new Set<(t: TipInfo) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let lastHash: string | null = null;

function publish(next: Partial<TipInfo>): void {
  shared = { ...shared, ...next };
  for (const l of listeners) l(shared);
}

async function check(): Promise<void> {
  try {
    const t = await api<{ height: number | null; hash: string | null }>("/tip");
    if (t.hash && lastHash && t.hash !== lastHash) {
      let reorg = false;
      try {
        const st = await api<{ in_best_chain: boolean }>(`/block/${lastHash}/status`);
        reorg = st.in_best_chain === false;
      } catch {
        // unknown old tip: no reorg signal
      }
      if (reorg) publish({ reorg: true });
      window.dispatchEvent(new Event("pqsb:newblock"));
    }
    if (t.hash) lastHash = t.hash;
    publish({ height: t.height, hash: t.hash });
  } catch {
    // offline: keep the last known tip
  }
}

export function dismissReorg(): void {
  publish({ reorg: false });
}

/** Shared tip poller: one interval for the whole app, 10 s.
 *  useApi(path, tipTick) consumers re-fetch when a new block arrives. */
export function useTip(): TipInfo {
  const [state, setState] = useState<TipInfo>(shared);
  useEffect(() => {
    const listener = (t: TipInfo) => setState(t);
    listeners.add(listener);
    if (!timer) {
      void check();
      timer = setInterval(check, 10_000);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return state;
}
