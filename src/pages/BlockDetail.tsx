import { useEffect, useState } from "react";
import { SavantPanel } from "../components/SavantPanel";
import { TxRow } from "../components/lists";
import { Badge, Crumb, Kv, LoadMore, Panel, StateView } from "../components/ui";
import { api } from "../lib/api";
import { fmtBtc, fmtBytes, fmtDate, fmtNum, shortHash } from "../lib/format";
import { identifyPool } from "../lib/pools";
import { Link } from "../lib/router";
import type { Block, PqsbScanResult, Tx } from "../lib/types";
import { useApi } from "../lib/useApi";

export function BlockDetail({ id }: { id: string }) {
  const { data: block, loading, error } = useApi<Block>(`/block/${id}`);
  const { data: blockStatus } = useApi<{ in_best_chain: boolean; next_best?: string }>(
    block ? `/block/${block.id}/status` : null,
  );
  const { data: coinbaseTxid } = useApi<string>(block ? `/block/${block.id}/txid/0` : null);
  const { data: coinbase } = useApi<Tx>(coinbaseTxid ? `/tx/${coinbaseTxid}` : null);
  const [pageStart, setPageStart] = useState(0);
  const [loaded, setLoaded] = useState<Tx[]>([]);
  const { data: page } = useApi<Tx[]>(block ? `/block/${block.id}/txs?start=${pageStart}` : null);

  useEffect(() => {
    if (page) setLoaded((prev) => dedupe([...prev, ...page]));
  }, [page]);

  const [scan, setScan] = useState<PqsbScanResult | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [savantHit, setSavantHit] = useState<string | null>(null);

  const subsidy = block ? Math.floor(5_000_000_000 / 2 ** Math.floor(block.height / 210_000)) : 0;
  const coinbaseOut = coinbase ? coinbase.vout.reduce((s, v) => s + v.value, 0) : null;
  const blockFees = coinbaseOut !== null ? Math.max(0, coinbaseOut - subsidy) : null;
  const pool = coinbase ? identifyPool(coinbase.vin[0]?.scriptsig ?? "") : null;

  async function runScan(startAt = 0) {
    if (!block || scanBusy) return;
    setScanBusy(true);
    setScanError(null);
    try {
      const r = await api<PqsbScanResult>(`/pqsb/scan?block=${block.id}&start=${startAt}`);
      setScan(r);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanBusy(false);
    }
  }

  return (
    <>
      <Crumb items={[{ label: "Blocks", to: "/blocks" }, { label: block ? `#${fmtNum(block.height)}` : id }]} />
      <StateView loading={loading && !block} error={error}>
        {block ? (
          <>
            <div className="page-head">
              <div>
                <h1>Block #{fmtNum(block.height)}</h1>
                {blockStatus && !blockStatus.in_best_chain ? (
                  <Badge tone="red">orphaned: not in the best chain</Badge>
                ) : null}
                <p className="mono" style={{ color: "var(--muted)", wordBreak: "break-all" }}>
                  {block.id}
                </p>
              </div>
              <div className="btn-row" style={{ padding: 0 }}>
                <Link className="btn" to={`/block/${block.height - 1}`}>
                  ← Prev
                </Link>
                <Link className="btn" to={`/block/${block.height + 1}`}>
                  Next →
                </Link>
              </div>
            </div>

            <div className="grid-3" style={{ marginBottom: 12 }}>
              <div className="kpi">
                <label>Transactions</label>
                <div className="value">{fmtNum(block.tx_count)}</div>
              </div>
              <div className="kpi">
                <label>Size</label>
                <div className="value">{fmtBytes(block.size)}</div>
                <div className="sub">{fmtNum(block.weight)} WU</div>
              </div>
              <div className="kpi">
                <label>Timestamp</label>
                <div className="value" style={{ fontSize: 15 }}>
                  {fmtDate(block.timestamp)}
                </div>
                <div className="sub">{block.timestamp}</div>
              </div>
            </div>

            <Panel title="Block header">
              <Kv
                rows={[
                  ["Height", fmtNum(block.height)],
                  ["Hash", <span className="hash">{block.id}</span>],
                  ["Previous block", block.previousblockhash ? <Link className="hash" to={`/block/${block.previousblockhash}`}>{block.previousblockhash}</Link> : "—"],
                  ["Merkle root", <span className="hash dim">{block.merkle_root}</span>],
                  ["Version", fmtNum(block.version)],
                  ["Nonce", fmtNum(block.nonce)],
                  ["Bits", block.bits.toString(16).padStart(8, "0")],
                  ["Difficulty", fmtNum(block.difficulty, 4)],
                  ["Median time", fmtDate(block.mediantime)],
                  ["Mining pool", pool ?? <span style={{ color: "var(--muted)" }}>unknown (no known tag in the coinbase)</span>],
                  ["Block reward", coinbaseOut !== null ? `${fmtBtc(coinbaseOut)} (${fmtNum(coinbaseOut)} sats)` : "…"],
                  ["Subsidy", fmtBtc(subsidy)],
                  ["Fees", blockFees !== null ? fmtBtc(blockFees) : "…"],
                  [
                    "Chain status",
                    blockStatus
                      ? blockStatus.in_best_chain
                        ? "in the best chain"
                        : "NOT in the best chain (orphaned)"
                      : "…",
                  ],
                ]}
              />
            </Panel>

            <div style={{ height: 12 }} />

            <SavantPanel scope="block" subject={block.id} title="Savant: block" />

            <div style={{ height: 12 }} />

            <Panel
              title={
                <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                  PQSB scan <Badge tone="purple">heuristic</Badge>
                </span>
              }
              action={
                <button className="btn primary" onClick={() => runScan(0)} disabled={scanBusy}>
                  {scanBusy ? "Scanning…" : "Scan this block"}
                </button>
              }
            >
              <div className="panel-pad" style={{ fontSize: 12.5, color: "var(--muted)" }}>
                Runs the PQSB script fingerprint over one page of 25 transactions, page by page. Candidates land in the
                PQSB registry. This is not the official <span className="mono">qsb2 scan</span> verifier, which needs a
                Bitcoin Core node.
              </div>
              {scanError ? <div className="state error">Scan failed: {scanError}</div> : null}
              {scan ? (
                <>
                  <div className="panel-pad" style={{ paddingTop: 0, fontSize: 12.5 }}>
                    Scanned txs {fmtNum(scan.start)}–{fmtNum(scan.start + scan.scanned - 1)} of {fmtNum(scan.txCount)} ·{" "}
                    <strong>{scan.hits.length}</strong> PQSB candidate{scan.hits.length === 1 ? "" : "s"} in this page
                  </div>
                  {scan.hits.map((hit) => (
                    <div key={hit.txid}>
                      <div className="row">
                        <div className="row-icon">{hit.kind === "legacy" ? "LGCY" : "SGW"}</div>
                        <div className="row-main">
                          <div className="row-title">
                            <Link className="hash" to={`/tx/${hit.txid}`}>
                              {shortHash(hit.txid, 12, 8)}
                            </Link>
                            <Badge tone={hit.confidence === "strong" ? "green" : "amber"}>{hit.confidence}</Badge>
                            {hit.hasNonceOutput ? <Badge tone="blue">OP_RETURN nonce</Badge> : null}
                          </div>
                          <div className="row-sub">{hit.evidence.join(" · ")}</div>
                        </div>
                        <div className="row-meta">
                          {fmtNum(hit.scriptBytes)} B script
                          <button
                            className="btn row-savant-btn"
                            onClick={() => setSavantHit(savantHit === hit.txid ? null : hit.txid)}
                            aria-expanded={savantHit === hit.txid}
                          >
                            {savantHit === hit.txid ? "Hide Savant" : "Savant"}
                          </button>
                        </div>
                      </div>
                      {savantHit === hit.txid ? (
                        <div className="savant-embed">
                          <SavantPanel scope="pqsb" subject={hit.txid} title="Savant: PQSB candidate" />
                        </div>
                      ) : null}
                    </div>
                  ))}
                  {scan.nextStart !== null ? (
                    <LoadMore onClick={() => runScan(scan.nextStart ?? 0)} loading={scanBusy} label="Scan next 25 transactions" />
                  ) : (
                    <div className="panel-pad" style={{ paddingTop: 8, fontSize: 12, color: "var(--muted)" }}>
                      End of block reached.
                    </div>
                  )}
                </>
              ) : null}
            </Panel>

            <div style={{ height: 12 }} />

            <Panel
              title={`Transactions in this block (${fmtNum(loaded.length)} loaded)`}
            >
              {loaded.map((tx) => (
                <TxRow key={tx.txid} tx={tx} />
              ))}
              {page && page.length > 0 ? (
                <LoadMore onClick={() => setPageStart((s) => s + page.length)} label="Load 25 more transactions" />
              ) : (
                <div className="panel-pad" style={{ fontSize: 12, color: "var(--muted)" }}>
                  {loaded.length >= block.tx_count ? "All transactions loaded." : "Loading…"}
                </div>
              )}
            </Panel>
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
