import { useEffect, useState } from "react";
import { TxRow } from "../components/lists";
import { Badge, Crumb, Kv, LoadMore, Panel, StateView } from "../components/ui";
import { api } from "../lib/api";
import { fmtBtc, fmtNum } from "../lib/format";
import { Link } from "../lib/router";
import { isWatched, toggleWatch, useWatchlist } from "../lib/watchlist";
import type { AddressStats, Tx, Utxo } from "../lib/types";
import { useApi } from "../lib/useApi";

export function Address({ addr }: { addr: string }) {
  const { data: stats, loading, error } = useApi<AddressStats>(`/address/${addr}`);
  const { data: firstPage } = useApi<Tx[]>(`/address/${addr}/txs`);
  const { data: utxos } = useApi<Utxo[]>(`/address/${addr}/utxo`);
  const { data: mempoolTxs } = useApi<Tx[]>(`/address/${addr}/mempool`);
  const watchlist = useWatchlist();
  const watching = watchlist.some((w) => w.address === addr) || isWatched(addr);
  const [tab, setTab] = useState<"txs" | "utxo" | "mempool">("txs");
  const [loaded, setLoaded] = useState<Tx[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (firstPage) setLoaded((prev) => dedupe([...prev, ...firstPage]));
  }, [firstPage]);

  async function loadMore() {
    const last = loaded[loaded.length - 1];
    if (!last || busy) return;
    setBusy(true);
    try {
      const next = await api<Tx[]>(`/address/${addr}/txs?start=${last.txid}`);
      setLoaded((prev) => dedupe([...prev, ...next]));
    } finally {
      setBusy(false);
    }
  }

  const chain = stats?.chain_stats;
  const mem = stats?.mempool_stats;
  const utxoList = utxos ?? [];
  const shownUtxos = utxoList.slice(0, 100);
  const confirmedBalance = chain ? chain.funded_txo_sum - chain.spent_txo_sum : 0;
  const memBalance = mem ? mem.funded_txo_sum - mem.spent_txo_sum : 0;
  const totalReceived = (chain?.funded_txo_sum ?? 0) + (mem?.funded_txo_sum ?? 0);

  return (
    <>
      <Crumb items={[{ label: "Address" }, { label: addr }]} />
      <StateView loading={loading && !stats} error={error}>
        {stats ? (
          <>
            <div className="page-head">
              <div style={{ minWidth: 0 }}>
                <h1 style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  Address <Badge tone="blue">bitcoin</Badge>
                </h1>
                <p className="mono" style={{ color: "var(--muted)", wordBreak: "break-all" }}>
                  {addr}
                </p>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn" onClick={() => toggleWatch(addr)}>
                  {watching ? "★ Watching" : "☆ Watch"}
                </button>
                <Link className="btn" to="/watchlist">
                  Watchlist
                </Link>
              </div>
            </div>

            <div className="grid-3" style={{ marginBottom: 12 }}>
              <div className="kpi">
                <label>Balance</label>
                <div className="value">{fmtBtc(confirmedBalance)}</div>
                {memBalance !== 0 ? <div className="sub">+ {fmtBtc(memBalance)} unconfirmed</div> : null}
              </div>
              <div className="kpi">
                <label>Total received</label>
                <div className="value">{fmtBtc(totalReceived)}</div>
                <div className="sub">
                  {fmtNum((chain?.funded_txo_count ?? 0) + (mem?.funded_txo_count ?? 0))} outputs funded
                </div>
              </div>
              <div className="kpi">
                <label>Transactions</label>
                <div className="value">{fmtNum((chain?.tx_count ?? 0) + (mem?.tx_count ?? 0))}</div>
                <div className="sub">{fmtNum(chain?.spent_txo_count ?? 0)} outputs spent</div>
              </div>
            </div>

            <Panel title="Address details">
              <Kv
                rows={[
                  ["Address", <span className="hash">{addr}</span>],
                  ["Confirmed balance", fmtBtc(confirmedBalance)],
                  ["Unconfirmed balance", fmtBtc(memBalance)],
                  ["Confirmed received", fmtBtc(chain?.funded_txo_sum)],
                  ["Confirmed sent", fmtBtc(chain?.spent_txo_sum)],
                  ["Confirmed txs", fmtNum(chain?.tx_count)],
                  ["Mempool txs", fmtNum(mem?.tx_count)],
                ]}
              />
            </Panel>

            <div style={{ height: 12 }} />

            <section className="panel">
              <div className="tabs">
                <button className={tab === "txs" ? "active" : ""} onClick={() => setTab("txs")}>
                  Transactions ({fmtNum(loaded.length)} loaded)
                </button>
                <button className={tab === "utxo" ? "active" : ""} onClick={() => setTab("utxo")}>
                  UTXOs ({fmtNum(utxoList.length)})
                </button>
                <button className={tab === "mempool" ? "active" : ""} onClick={() => setTab("mempool")}>
                  Mempool ({fmtNum(mempoolTxs?.length ?? 0)})
                </button>
              </div>
              {tab === "txs" ? (
                <>
                  {loaded.map((tx) => (
                    <TxRow key={tx.txid} tx={tx} showBlock />
                  ))}
                  {loaded.length > 0 ? <LoadMore onClick={loadMore} loading={busy} label="Load 25 older transactions" /> : null}
                  {loaded.length === 0 ? <div className="state">No transactions for this address yet.</div> : null}
                </>
              ) : tab === "utxo" ? (
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Transaction</th>
                        <th>Output</th>
                        <th>Value</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownUtxos.map((u) => (
                        <tr key={`${u.txid}:${u.vout}`}>
                          <td>
                            <Link className="hash" to={`/tx/${u.txid}`}>
                              {u.txid.slice(0, 16)}…
                            </Link>
                          </td>
                          <td>#{u.vout}</td>
                          <td className="mono">{fmtBtc(u.value)}</td>
                          <td>{u.status.confirmed ? <Badge tone="green">confirmed</Badge> : <Badge tone="amber">mempool</Badge>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {(utxos ?? []).length === 0 ? <div className="state">No unspent outputs.</div> : null}
                  {utxoList.length > 100 ? (
                    <div className="state">
                      Showing the first 100 of {fmtNum(utxoList.length)} UTXOs. Large addresses are capped to keep the
                      page fast.
                    </div>
                  ) : null}
                </div>
              ) : (
                <>
                  {(mempoolTxs ?? []).map((tx) => (
                    <TxRow key={tx.txid} tx={tx} showBlock />
                  ))}
                  {mempoolTxs && mempoolTxs.length === 0 ? (
                    <div className="state">No unconfirmed transactions for this address.</div>
                  ) : null}
                  {!mempoolTxs ? <div className="state">Loading…</div> : null}
                </>
              )}
            </section>
          </>
        ) : null}
      </StateView>
    </>
  );
}

function dedupe(list: Tx[]): Tx[] {
  const seen = new Set<string>();
  return list.filter((t) => (seen.has(t.txid) ? false : (seen.add(t.txid), true)));
}
