import { useEffect, useState } from "react";
import { Badge, Panel } from "../components/ui";
import { api } from "../lib/api";
import { fmtBtc } from "../lib/format";
import { Link } from "../lib/router";
import type { AddressStats } from "../lib/types";
import { removeWatch, useWatchlist } from "../lib/watchlist";

export function Watchlist() {
  const list = useWatchlist();
  const [rows, setRows] = useState<Record<string, { confirmed: number; pending: number }>>({});

  useEffect(() => {
    let alive = true;
    Promise.all(
      list.slice(0, 20).map(async (w) => {
        try {
          const a = await api<AddressStats>(`/address/${w.address}`);
          return [
            w.address,
            {
              confirmed: a.chain_stats.funded_txo_sum - a.chain_stats.spent_txo_sum,
              pending: a.mempool_stats.funded_txo_sum - a.mempool_stats.spent_txo_sum,
            },
          ] as const;
        } catch {
          return [w.address, { confirmed: 0, pending: 0 }] as const;
        }
      }),
    ).then((entries) => {
      if (alive) setRows(Object.fromEntries(entries));
    });
    return () => {
      alive = false;
    };
  }, [list]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            Watchlist <Badge tone="blue">{list.length}</Badge>
          </h1>
          <p>Addresses you saved in this browser. Balances are fetched when you open this page.</p>
        </div>
      </div>
      <Panel title="Watched addresses">
        {list.length === 0 ? <div className="state">Nothing yet. Open an address and press ☆ Watch.</div> : null}
        {list.slice(0, 20).map((w) => (
          <div className="row" key={w.address}>
            <div className="row-icon">ADDR</div>
            <div className="row-main">
              <div className="row-title">
                <Link className="hash" to={`/address/${w.address}`}>
                  {w.address}
                </Link>
              </div>
              <div className="row-sub">added {new Date(w.added).toISOString().slice(0, 10)}</div>
            </div>
            <div className="row-meta">
              <div>{rows[w.address] ? fmtBtc(rows[w.address].confirmed) : "…"}</div>
              {rows[w.address]?.pending ? (
                <div style={{ color: "var(--amber)" }}>{fmtBtc(rows[w.address].pending)} pending</div>
              ) : null}
            </div>
            <button className="row-action" onClick={() => removeWatch(w.address)}>
              Remove
            </button>
          </div>
        ))}
        {list.length > 20 ? (
          <div className="state">Showing 20 of {list.length} watched addresses.</div>
        ) : null}
      </Panel>
    </>
  );
}
