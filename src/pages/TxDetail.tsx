import { useEffect, useState } from "react";
import { Badge, Crumb, Kv, Panel, Spinner, StateView } from "../components/ui";
import { api, apiPost, ApiError } from "../lib/api";
import { decodeOpReturn, fmtBtc, fmtBytes, fmtDate, fmtNum, fmtVsize, satVb, shortHash } from "../lib/format";
import { Link } from "../lib/router";
import type { ExplainResult, PqsbTxLookup, Tx, TxOutspend } from "../lib/types";
import { useApi } from "../lib/useApi";
import { useTip } from "../lib/tip";

export function TxDetail({ txid }: { txid: string }) {
  const { data: tx, loading, error } = useApi<Tx>(`/tx/${txid}`);
  const { data: pqsb } = useApi<PqsbTxLookup>(`/pqsb/tx/${txid}`);
  const tip = useTip();
  const { data: outspends } = useApi<TxOutspend[]>(tx ? `/tx/${txid}/outspends` : null);
  const [hex, setHex] = useState<string | null>(null);
  const [hexBusy, setHexBusy] = useState(false);
  const [hexError, setHexError] = useState<string | null>(null);
  const [explain, setExplain] = useState<ExplainResult | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api<ExplainResult>(`/ai/explain?txid=${txid}`)
      .then((r) => {
        if (alive) setExplain(r);
      })
      .catch(() => {
        // no cached explanation yet
      });
    return () => {
      alive = false;
    };
  }, [txid]);

  async function runExplain(refresh: boolean) {
    setAiBusy(true);
    setAiError(null);
    try {
      setExplain(await apiPost<ExplainResult>("/ai/explain", { txid, refresh }));
    } catch (err) {
      const base = err instanceof Error ? err.message : String(err);
      const detail =
        err instanceof ApiError && err.data && typeof err.data === "object" && "detail" in err.data
          ? String((err.data as { detail: unknown }).detail)
          : "";
      setAiError(detail && detail !== base ? `${base}: ${detail}` : base);
    } finally {
      setAiBusy(false);
    }
  }

  async function showHex() {
    if (hex || hexBusy) {
      setHex(null);
      return;
    }
    setHexBusy(true);
    setHexError(null);
    try {
      setHex(await api<string>(`/tx/${txid}/hex`));
    } catch (err) {
      setHexError(err instanceof Error ? err.message : String(err));
    } finally {
      setHexBusy(false);
    }
  }

  const vsize = tx ? Math.ceil(tx.weight / 4) : null;
  const outTotal = tx ? tx.vout.reduce((s, v) => s + v.value, 0) : null;
  const confirmations =
    tx?.status.confirmed && tx.status.block_height && tip.height ? tip.height - tx.status.block_height + 1 : 0;
  const rbf = tx?.vin.some((v) => v.sequence < 0xfffffffe) ?? false;

  return (
    <>
      <Crumb items={[{ label: "Transactions", to: "/txs" }, { label: shortHash(txid, 10, 8) }]} />
      <StateView
        loading={loading && !tx}
        error={
          error === "Not Found"
            ? "transaction not found: it may have been replaced (RBF), expired, or been dropped from the mempool"
            : error
        }
      >
        {tx ? (
          <>
            <div className="page-head">
              <div>
                <h1 style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  Transaction{" "}
                  {tx.status.confirmed ? <Badge tone="green">confirmed</Badge> : <Badge tone="amber">mempool</Badge>}
                  {rbf ? <Badge tone="purple">RBF</Badge> : null}
                </h1>
                <p className="mono" style={{ color: "var(--muted)", wordBreak: "break-all" }}>
                  {tx.txid}
                </p>
              </div>
            </div>

            <Panel title="Summary">
              <Kv
                rows={[
                  ["Transaction ID", <span className="hash">{tx.txid}</span>],
                  [
                    "Status",
                    tx.status.confirmed ? (
                      <>
                        Confirmed in{" "}
                        <Link to={`/block/${tx.status.block_height}`}>block #{fmtNum(tx.status.block_height)}</Link> ·{" "}
                        {fmtDate(tx.status.block_time)}
                      </>
                    ) : (
                      "Unconfirmed (mempool)"
                    ),
                  ],
                  ["Fee", `${fmtNum(tx.fee)} sats (${fmtBtc(tx.fee)})`],
                  ["Fee rate", satVb(tx.fee, vsize)],
                  ["Confirmations", tx.status.confirmed ? fmtNum(confirmations) : "0 (unconfirmed)"],
                  ["Replaceable (BIP125)", rbf ? "yes: an input sequence signals RBF" : "no"],
                  ["Size", fmtBytes(tx.size)],
                  ["Virtual size", fmtVsize(vsize)],
                  ["Weight", `${fmtNum(tx.weight)} WU`],
                  ["Total output", fmtBtc(outTotal)],
                  ["Version", fmtNum(tx.version)],
                  ["Locktime", fmtNum(tx.locktime)],
                ]}
              />
            </Panel>

            <div style={{ height: 12 }} />

            <Panel title={`Inputs (${tx.vin.length})`}>
              <div className="io-block" style={{ margin: "14px 16px" }}>
                <div className="io-head">
                  <span>Address / prevout</span>
                  <span>Value</span>
                </div>
                {tx.vin.map((vin, i) => (
                  <div className="io-row" key={i}>
                    <div className="io-addr">
                      {vin.is_coinbase ? (
                        <span>Coinbase (newly mined coins)</span>
                      ) : vin.prevout?.scriptpubkey_address ? (
                        <Link to={`/address/${vin.prevout.scriptpubkey_address}`}>{vin.prevout.scriptpubkey_address}</Link>
                      ) : (
                        <span style={{ color: "var(--muted)" }}>Unknown address</span>
                      )}
                    </div>
                    <div className="io-value">{vin.prevout ? fmtBtc(vin.prevout.value) : "new"}</div>
                    {!vin.is_coinbase ? (
                      <div className="io-note">
                        from{" "}
                        <Link to={`/tx/${vin.txid}`}>
                          {shortHash(vin.txid, 10, 8)}:{vin.vout}
                        </Link>{" "}
                        · sequence {fmtNum(vin.sequence)}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </Panel>

            <div style={{ height: 12 }} />

            <Panel title={`Outputs (${tx.vout.length})`}>
              <div className="io-block" style={{ margin: "14px 16px" }}>
                <div className="io-head">
                  <span>Address / script</span>
                  <span>Value</span>
                </div>
                {tx.vout.map((vout, i) => {
                  const opRet = vout.scriptpubkey_type === "nulldata" ? decodeOpReturn(vout.scriptpubkey) : null;
                  return (
                    <div className="io-row" key={i}>
                      <div className="io-addr">
                        {vout.scriptpubkey_address ? (
                          <Link to={`/address/${vout.scriptpubkey_address}`}>{vout.scriptpubkey_address}</Link>
                        ) : (
                          <span style={{ color: "var(--muted)" }}>
                            {vout.scriptpubkey_type === "nulldata" ? "OP_RETURN" : `(no address · ${vout.scriptpubkey_type})`}
                          </span>
                        )}
                        {opRet !== null ? (
                          <div className="io-note" style={{ whiteSpace: "normal" }}>
                            data: {opRet || "(empty)"}
                          </div>
                        ) : null}
                      </div>
                      <div className="io-value">{fmtBtc(vout.value)}</div>
                      <div className="io-note">
                        #{i} · {vout.scriptpubkey_type}
                        {outspends?.[i]?.spent && outspends[i].txid ? (
                          <>
                            {" "}· spent by{" "}
                            <Link to={`/tx/${outspends[i].txid}`}>{shortHash(outspends[i].txid, 8, 6)}</Link>
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>

            <div style={{ height: 12 }} />

            <Panel
              title={
                <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                  PQSB analysis{" "}
                  {pqsb?.known?.verified ? (
                    <Badge tone="green">verified spend</Badge>
                  ) : pqsb?.detection?.isPqsb ? (
                    <Badge tone="amber">candidate</Badge>
                  ) : (
                    <Badge>no PQSB fingerprint</Badge>
                  )}
                </span>
              }
            >
              {pqsb ? (
                <>
                  {pqsb.known ? (
                    <div className="notice green" style={{ margin: "14px 16px" }}>
                      <strong>Registry entry</strong> · {pqsb.known.verified ? "verified from the PQSB paper" : "heuristic candidate"} ·{" "}
                      {pqsb.known.kind} lock{ pqsb.known.level_hint ? ` · ${pqsb.known.level_hint}` : ""}
                      {pqsb.known.block_height ? (
                        <>
                          {" "}
                          · block <Link to={`/block/${pqsb.known.block_height}`}>#{fmtNum(pqsb.known.block_height)}</Link>
                        </>
                      ) : null}
                      {pqsb.known.note ? <div style={{ marginTop: 4 }}>{pqsb.known.note}</div> : null}
                    </div>
                  ) : null}

                  {pqsb.detection.isPqsb ? (
                    <>
                      <div className="opgrid" style={{ paddingTop: 14 }}>
                        <div className="opstat">
                          <b>{fmtNum(pqsb.detection.scriptBytes)}</b>
                          <span>script bytes</span>
                        </div>
                        <div className="opstat">
                          <b>{pqsb.detection.kind}</b>
                          <span>lock kind</span>
                        </div>
                        <div className="opstat">
                          <b>{pqsb.detection.witnessItems || "—"}</b>
                          <span>witness items</span>
                        </div>
                        <div className="opstat">
                          <b>{pqsb.detection.ops.ops}</b>
                          <span>opcodes</span>
                        </div>
                        <div className="opstat">
                          <b>{pqsb.detection.ops.checksig}</b>
                          <span>OP_CHECKSIG</span>
                        </div>
                        <div className="opstat">
                          <b>{pqsb.detection.ops.checkmultisig}</b>
                          <span>OP_CHECKMULTISIG</span>
                        </div>
                        <div className="opstat">
                          <b>{pqsb.detection.ops.ripemd160}</b>
                          <span>OP_RIPEMD160</span>
                        </div>
                        <div className="opstat">
                          <b>{pqsb.detection.ops.twodrop}</b>
                          <span>OP_2DROP</span>
                        </div>
                      </div>
                      <div className="panel-pad" style={{ paddingTop: 0 }}>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                          <Badge tone={pqsb.detection.confidence === "strong" ? "green" : "amber"}>
                            {pqsb.detection.confidence} fingerprint
                          </Badge>
                          {pqsb.detection.hasNonceOutput ? <Badge tone="blue">32-byte OP_RETURN nonce</Badge> : null}
                          {pqsb.detection.ops.codeseparator ? (
                            <Badge>{pqsb.detection.ops.codeseparator} OP_CODESEPARATOR</Badge>
                          ) : null}
                        </div>
                        <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text-dim)", fontSize: 12.5 }}>
                          {pqsb.detection.evidence.map((e, i) => (
                            <li key={i}>{e}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="notice amber" style={{ marginTop: 0 }}>
                        A fingerprint is a shape match, not a proof. Only the official PQSB verifier, which checks the
                        script against Bitcoin Core's consensus rules, can confirm a quantum-safe spend.
                      </div>
                    </>
                  ) : (
                    <div className="panel-pad" style={{ color: "var(--muted)", fontSize: 12.5 }}>
                      This transaction has no script shape that matches a PQSB lock: no oversized witness script with
                      repeated ECDSA blocks, and no bare PQSB-sized output script.
                    </div>
                  )}
                </>
              ) : (
                <div className="state">Analyzing script shapes…</div>
              )}
            </Panel>

            <div style={{ height: 12 }} />

            <Panel
              title={
                <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                  Explain with Savant <Badge tone="blue">long context</Badge>
                </span>
              }
              action={
                <div style={{ display: "flex", gap: 8 }}>
                  {explain ? (
                    <button className="btn" onClick={() => runExplain(true)} disabled={aiBusy}>
                      Regenerate
                    </button>
                  ) : null}
                  <button className="btn primary" onClick={() => runExplain(false)} disabled={aiBusy}>
                    {aiBusy ? "Reading the scripts…" : explain ? "Explain again" : "Explain this transaction"}
                  </button>
                </div>
              }
            >
              {aiError ? (
                <div className="notice amber" style={{ marginTop: 14 }}>
                  {aiError}
                </div>
              ) : null}
              {aiBusy ? (
                <div className="state">
                  <Spinner /> <span style={{ marginLeft: 8 }}>Savant is reading the full transaction and its scripts…</span>
                </div>
              ) : null}
              {explain && !aiBusy ? (
                <>
                  <div className="prose" style={{ padding: 16, whiteSpace: "pre-wrap" }}>
                    {explain.explanation}
                  </div>
                  <div className="panel-pad" style={{ paddingTop: 0, color: "var(--muted)", fontSize: 11.5 }}>
                    {explain.model} ·{" "}
                    {explain.promptChars
                      ? `${explain.promptChars.toLocaleString("en-US")} chars of context`
                      : "context cached"}{" "}
                    · {explain.cached ? "cached" : "fresh"}
                  </div>
                </>
              ) : null}
              {!explain && !aiBusy && !aiError ? (
                <div className="panel-pad" style={{ color: "var(--muted)", fontSize: 12.5 }}>
                  Savant receives the whole transaction: every script hex, the opcode counts and the PQSB
                  fingerprint, then explains it in plain English. Explanations are cached per transaction.
                </div>
              ) : null}
            </Panel>

            <div style={{ height: 12 }} />

            <Panel
              title="Raw transaction"
              action={
                <button className="btn" onClick={showHex} disabled={hexBusy}>
                  {hexBusy ? "Loading…" : hex ? "Hide hex" : "Show hex"}
                </button>
              }
            >
              {hexError ? <div className="state error">{hexError}</div> : null}
              {hex ? <div className="hexbox">{hex}</div> : null}
              {!hex && !hexError ? (
                <div className="panel-pad" style={{ color: "var(--muted)", fontSize: 12.5 }}>
                  The serialized transaction, fetched on demand from the Esplora provider.
                </div>
              ) : null}
            </Panel>
          </>
        ) : null}
      </StateView>
    </>
  );
}
