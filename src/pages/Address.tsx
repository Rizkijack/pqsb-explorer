import { useEffect, useRef, useState, type CSSProperties } from "react";
import { SavantPanel } from "../components/SavantPanel";
import { TxRow } from "../components/lists";
import { Badge, Crumb, Kv, LoadMore, Panel, StateView } from "../components/ui";
import { api } from "../lib/api";
import { fmtBtc, fmtNum } from "../lib/format";
import { useNetwork } from "../lib/network";
import { Link } from "../lib/router";
import { isWatched, toggleWatch, updateWatch, updateWatchEntry, useWatchlist, WATCHLIST_LIMITS } from "../lib/watchlist";
import { downloadAddressCsv } from "../lib/download";
import { exportAddressCsv, type CsvExportProgress } from "../lib/watchlistExport";
import type { AddressStats, Tx, Utxo } from "../lib/types";
import { useApi } from "../lib/useApi";

const watchInputStyle: CSSProperties = {
  width: "100%",
  minWidth: 0,
  height: 32,
  padding: "0 10px",
  borderRadius: 6,
  border: "1px solid var(--border)",
  background: "var(--surface-2)",
  color: "var(--text)",
  fontSize: 12.5,
};

export function Address({ addr }: { addr: string }) {
  const encodedAddr = encodeURIComponent(addr);
  const { data: stats, loading, error } = useApi<AddressStats>(`/address/${encodedAddr}`);
  const { data: firstPage } = useApi<Tx[]>(`/address/${encodedAddr}/txs`);
  const { data: utxos } = useApi<Utxo[]>(`/address/${encodedAddr}/utxo`);
  const { data: mempoolTxs } = useApi<Tx[]>(`/address/${encodedAddr}/mempool`);
  const network = useNetwork();
  const watchlist = useWatchlist();
  const watchEntry =
    watchlist.find((entry) => entry.address === addr && entry.network === network) ??
    watchlist.find((entry) => entry.address === addr && entry.network === undefined);
  const watching = !!watchEntry || isWatched(addr, network);
  const [tab, setTab] = useState<"txs" | "utxo" | "mempool">("txs");
  const [loaded, setLoaded] = useState<Tx[]>([]);
  const [busy, setBusy] = useState(false);
  const [editWatch, setEditWatch] = useState(false);
  const [watchDraft, setWatchDraft] = useState({ label: "", note: "", group: "" });
  const [watchMsg, setWatchMsg] = useState<string | null>(null);
  const [csvBusy, setCsvBusy] = useState<"transactions" | "utxos" | null>(null);
  const [csvProgress, setCsvProgress] = useState("");
  const [csvError, setCsvError] = useState<string | null>(null);
  const csvAbort = useRef<AbortController | null>(null);

  function openWatchEditor(): void {
    setWatchDraft({
      label: watchEntry?.label ?? "",
      note: watchEntry?.note ?? "",
      group: watchEntry?.group ?? "",
    });
    setWatchMsg(null);
    setEditWatch(true);
  }

  function saveWatchDetails(): void {
    try {
      const changed = watchEntry
        ? updateWatchEntry(addr, watchEntry.network, watchDraft)
        : updateWatch(addr, watchDraft);
      setWatchMsg(changed ? "Saved in this browser only." : "No changes to save.");
    } catch (err) {
      setWatchMsg(err instanceof Error ? err.message : "Could not save watch details.");
    }
  }

  async function exportCsv(kind: "transactions" | "utxos"): Promise<void> {
    csvAbort.current?.abort();
    const controller = new AbortController();
    csvAbort.current = controller;
    setCsvBusy(kind);
    setCsvError(null);
    setCsvProgress("Starting export…");
    const onProgress = (progress: CsvExportProgress) => setCsvProgress(progress.message);
    try {
      const result = await exportAddressCsv({
        address: addr,
        kind,
        network,
        signal: controller.signal,
        onProgress,
      });
      downloadAddressCsv(kind, addr, result.csv);
      setCsvProgress(
        `Exported ${result.rowCount} ${kind === "utxos" ? "UTXOs" : "transactions"}${
          result.truncated ? " (truncated to the export limit)" : ""
        }.`,
      );
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") setCsvProgress("Export cancelled.");
      else setCsvError(err instanceof Error ? err.message : "Export failed.");
    } finally {
      if (csvAbort.current === controller) {
        csvAbort.current = null;
        setCsvBusy(null);
      }
    }
  }

  useEffect(() => {
    return () => {
      // Abort in-flight CSV work when the address/network changes or the page unmounts.
      csvAbort.current?.abort();
    };
  }, [network, addr]);

  useEffect(() => {
    if (firstPage) setLoaded((prev) => dedupe([...prev, ...firstPage]));
  }, [firstPage]);

  async function loadMore() {
    const last = loaded[loaded.length - 1];
    if (!last || busy) return;
    setBusy(true);
    try {
      const next = await api<Tx[]>(`/address/${encodedAddr}/txs?start=${encodeURIComponent(last.txid)}`);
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
                <h1 style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  Address <Badge tone="blue">bitcoin</Badge>
                  {watchEntry?.label ? <Badge>{watchEntry.label}</Badge> : null}
                </h1>
                <p className="mono" style={{ color: "var(--muted)", wordBreak: "break-all" }}>
                  {addr}
                </p>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  className="btn"
                  onClick={() => {
                    try {
                      const added = toggleWatch(addr, network);
                      if (!added) setEditWatch(false);
                      setWatchMsg(added ? "Saved in this browser only." : "Removed from this browser.");
                    } catch (err) {
                      setWatchMsg(err instanceof Error ? err.message : "Could not update the watchlist.");
                    }
                  }}
                >
                  {watching ? "★ Watching" : "☆ Watch"}
                </button>
                {watching ? (
                  <button className="btn" onClick={() => (editWatch ? setEditWatch(false) : openWatchEditor())}>
                    {editWatch ? "Close editor" : "Edit watch"}
                  </button>
                ) : null}
                <Link className="btn" to="/watchlist">
                  Watchlist
                </Link>
              </div>
              {watchMsg && !editWatch ? (
                <div className="sub" role="status" style={{ marginTop: 6 }}>
                  {watchMsg}
                </div>
              ) : null}
            </div>

            {watching && editWatch ? (
              <div
                style={{
                  display: "grid",
                  gap: 8,
                  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                  padding: 12,
                  marginBottom: 12,
                  border: "1px solid var(--border-soft)",
                  borderRadius: 8,
                  background: "var(--surface)",
                }}
              >
                <input
                  style={watchInputStyle}
                  value={watchDraft.label}
                  maxLength={WATCHLIST_LIMITS.label}
                  onChange={(event) => setWatchDraft({ ...watchDraft, label: event.target.value })}
                  placeholder="Label"
                  aria-label="Watch label"
                />
                <input
                  style={watchInputStyle}
                  value={watchDraft.group}
                  maxLength={WATCHLIST_LIMITS.group}
                  onChange={(event) => setWatchDraft({ ...watchDraft, group: event.target.value })}
                  placeholder="Group"
                  aria-label="Watch group"
                />
                <textarea
                  style={{ ...watchInputStyle, height: "auto", minHeight: 58, padding: "7px 10px", resize: "vertical" }}
                  value={watchDraft.note}
                  maxLength={WATCHLIST_LIMITS.note}
                  onChange={(event) => setWatchDraft({ ...watchDraft, note: event.target.value })}
                  placeholder="Private note"
                  aria-label="Watch note"
                />
                <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
                  <button className="btn primary" onClick={saveWatchDetails}>
                    Save
                  </button>
                  <button className="btn" onClick={() => setEditWatch(false)}>
                    Cancel
                  </button>
                  <span style={{ fontSize: 12, color: "var(--muted)", alignSelf: "center" }}>
                    Stored in this browser only; never sent to the server. {watchMsg}
                  </span>
                </div>
              </div>
            ) : null}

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

            <div
              style={{
                display: "flex",
                gap: 8,
                flexWrap: "wrap",
                alignItems: "center",
                marginBottom: 12,
              }}
            >
              <button className="btn" onClick={() => void exportCsv("transactions")} disabled={csvBusy !== null}>
                Transactions CSV
              </button>
              <button className="btn" onClick={() => void exportCsv("utxos")} disabled={csvBusy !== null}>
                UTXOs CSV
              </button>
              {csvBusy ? (
                <button className="btn" onClick={() => csvAbort.current?.abort()}>
                  Cancel export
                </button>
              ) : null}
              {csvProgress ? <span style={{ fontSize: 12, color: "var(--muted)" }}>{csvProgress}</span> : null}
              {csvError ? (
                <span className="state error" style={{ padding: "4px 8px" }}>
                  {csvError}
                </span>
              ) : null}
              <span style={{ fontSize: 12, color: "var(--muted)" }}>
                Exports are page-bounded; labels and notes are not included.
              </span>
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

            <SavantPanel
              scope="address"
              subject={addr}
              title="Savant: address"
              autoLoadEvidence={false}
              autoLoadCached={false}
            />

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
