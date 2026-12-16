import { useState } from "react";
import { BlockRow } from "../components/lists";
import { LoadMore, StateView } from "../components/ui";
import { api } from "../lib/api";
import type { Block } from "../lib/types";
import { useApi } from "../lib/useApi";

export function Blocks() {
  const { data, loading, error } = useApi<Block[]>("/blocks");
  const [older, setOlder] = useState<Block[]>([]);
  const [busy, setBusy] = useState(false);

  const all = dedupe([...(data ?? []), ...older]);

  async function loadOlder() {
    const last = all[all.length - 1];
    if (!last || busy) return;
    setBusy(true);
    try {
      const next = await api<Block[]>(`/blocks?start=${last.height - 1}`);
      setOlder((prev) => dedupe([...prev, ...next]));
    } catch {
      // the state below keeps the already loaded blocks
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Blocks</h1>
          <p>The Bitcoin chain, newest first. Each block links to its transactions and to the PQSB scanner.</p>
        </div>
      </div>
      <StateView loading={loading && !data} error={error}>
        <section className="panel">
          <div className="panel-head">
            <h2>Chain tip{all[0] ? ` · #${all[0].height.toLocaleString("en-US")}` : ""}</h2>
            <span className="badge">{all.length} loaded</span>
          </div>
          {all.map((b) => (
            <BlockRow key={b.id} block={b} />
          ))}
          {all.length > 0 ? <LoadMore onClick={loadOlder} loading={busy} label="Load 10 older blocks" /> : null}
        </section>
      </StateView>
    </>
  );
}

function dedupe(list: Block[]): Block[] {
  const seen = new Set<string>();
  return list.filter((b) => (seen.has(b.id) ? false : (seen.add(b.id), true)));
}
