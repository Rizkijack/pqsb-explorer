import { useState, type ReactNode } from "react";
import { PqsbStateBadges } from "../components/PqsbStateBadges";
import { SavantPanel } from "../components/SavantPanel";
import { Badge, Crumb, Kv, Panel, StateView } from "../components/ui";
import { api, apiPost, ApiError } from "../lib/api";
import { decodeOpReturn, fmtBtc, fmtBytes, fmtDate, fmtNum, fmtVsize, satVb, shortHash, timeAgo } from "../lib/format";
import { Link } from "../lib/router";
import type { PqsbTxLookup, Tx, TxOutspend } from "../lib/types";
import { useApi } from "../lib/useApi";
import { useTip } from "../lib/tip";

type TxLifecycleState = "mempool" | "confirmed" | "dropped_candidate" | "replaced" | "unknown";

interface TxLifecycleEvent {
  id: number;
  network: string;
  txid: string;
  ts: number;
  state: TxLifecycleState;
  detail: Record<string, unknown>;
}

interface TxLifecycleView {
  network: string;
  txid: string;
  inputOutpoints: { txid: string; vout: number }[];
  state: TxLifecycleState;
  firstSeen: number;
  lastSeen: number;
  confirmedHeight: number | null;
  replacementTxid: string | null;
  lastError: string | null;
  updatedAt: number;
  events: TxLifecycleEvent[];
}

type LifecycleResponse =
  | TxLifecycleView
  | {
      tracked: boolean;
      network: string;
      txid: string;
      lifecycle: TxLifecycleView | null;
    };

type TrackLifecycleResponse = Exclude<LifecycleResponse, TxLifecycleView>;

function unwrapLifecycle(data: LifecycleResponse | null): TxLifecycleView | null {
  if (!data) return null;
  if ("lifecycle" in data) return data.lifecycle;
  return data;
}

function lifecycleErrorText(err: unknown): string {
  const base = err instanceof Error ? err.message : String(err);
  const detail =
    err instanceof ApiError && err.data && typeof err.data === "object" && "detail" in err.data
      ? String((err.data as { detail: unknown }).detail)
      : "";
  return detail && detail !== base ? `${base}: ${detail}` : base;
}

type LifecycleTone = "default" | "green" | "amber" | "blue" | "purple" | "red";

const LIFECYCLE_META: Record<
  TxLifecycleState,
  { label: string; tone: LifecycleTone; note: string }
> = {
  mempool: {
    label: "mempool",
    tone: "amber",
    note: "The transaction was observed in the mempool by the latest lifecycle check.",
  },
  confirmed: {
    label: "confirmed",
    tone: "green",
    note: "The transaction was observed confirmed in a block.",
  },
  dropped_candidate: {
    label: "dropped candidate",
    tone: "amber",
    note: "This is a dropped candidate, not proof of replacement or eviction: the transaction was absent during a bounded check and may reappear or confirm.",
  },
  replaced: {
    label: "replaced",
    tone: "purple",
    note: "A different transaction spending at least one identical input was found. The replacement link below comes from that conflicting-input evidence.",
  },
  unknown: {
    label: "unknown",
    tone: "default",
    note: "The transaction was not found or the available evidence is incomplete. This is not proof of replacement.",
  },
};

function lifecycleMeta(state: TxLifecycleState) {
  return LIFECYCLE_META[state] ?? LIFECYCLE_META.unknown;
}

function eventDetailText(event: TxLifecycleEvent): string {
  const detail = event.detail ?? {};
  const parts: string[] = [];
  if (typeof detail.reason === "string") parts.push(detail.reason.replace(/_/g, " "));
  if (typeof detail.blockHeight === "number") parts.push(`block #${fmtNum(detail.blockHeight)}`);
  if (typeof detail.status === "number") parts.push(`HTTP ${detail.status}`);
  if (Array.isArray(detail.matchedInputs) && detail.matchedInputs.length > 0) {
    parts.push(
      `${detail.matchedInputs.length} conflicting input${detail.matchedInputs.length === 1 ? "" : "s"}`,
    );
  }
  if (detail.candidateSearchComplete === true) parts.push("bounded candidate search complete");
  if (detail.candidateSearchComplete === false) parts.push("bounded candidate search incomplete");
  return parts.join(" · ") || "State recorded";
}

function seenText(ts: number): string {
  return ts > 0 ? `${fmtDate(ts)} (${timeAgo(ts)})` : "—";
}

export function TxDetail({ txid }: { txid: string }) {
  const { data: tx, loading, error } = useApi<Tx>(`/tx/${txid}`);
  const { data: pqsb } = useApi<PqsbTxLookup>(`/pqsb/tx/${txid}`);
  const tip = useTip();
  const { data: outspends } = useApi<TxOutspend[]>(tx ? `/tx/${txid}/outspends` : null);
  const [hex, setHex] = useState<string | null>(null);
  const [hexBusy, setHexBusy] = useState(false);
  const [hexError, setHexError] = useState<string | null>(null);
  const [lifecycle, setLifecycle] = useState<TxLifecycleView | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);

  async function trackLifecycle() {
    if (lifecycleBusy) return;
    setLifecycleBusy(true);
    setLifecycleError(null);
    try {
      // Tracking is an explicit write. A GET must never create/refresh the
      // stored lifecycle record or consume the per-client tracking quota.
      const tracked = await apiPost<TrackLifecycleResponse>(`/tx/${txid}/track`, {});
      const initial = unwrapLifecycle(tracked);
      if (!initial) {
        setLifecycleError("The tracking API returned no lifecycle record.");
        return;
      }
      setLifecycle(initial);

      // Follow the write with a read-only refresh so the timeline includes
      // the event recorded by POST.
      try {
        const refreshed = unwrapLifecycle(
          await api<LifecycleResponse>(`/tx/${txid}/lifecycle`),
        );
        if (refreshed) setLifecycle(refreshed);
      } catch (refreshError) {
        setLifecycleError(`Tracked, but the lifecycle refresh failed: ${lifecycleErrorText(refreshError)}`);
      }
    } catch (err) {
      setLifecycleError(lifecycleErrorText(err));
    } finally {
      setLifecycleBusy(false);
    }
  }

  async function refreshLifecycle() {
    if (lifecycleBusy) return;
    setLifecycleBusy(true);
    setLifecycleError(null);
    try {
      // Refresh is deliberately GET-only; it cannot start tracking.
      const refreshed = unwrapLifecycle(
        await api<LifecycleResponse>(`/tx/${txid}/lifecycle`),
      );
      if (!refreshed) {
        setLifecycle(null);
        setLifecycleError("No lifecycle record is stored yet. Click Track lifecycle to start one.");
        return;
      }
      setLifecycle(refreshed);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setLifecycle(null);
        setLifecycleError("No lifecycle record is stored yet. Click Track lifecycle to start one.");
      } else {
        setLifecycleError(lifecycleErrorText(err));
      }
    } finally {
      setLifecycleBusy(false);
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

  const lifecycleConfirmations =
    lifecycle?.state === "confirmed" &&
    lifecycle.confirmedHeight !== null &&
    tip.height !== null
      ? Math.max(0, tip.height - lifecycle.confirmedHeight + 1)
      : null;
  const lifecycleEvents =
    lifecycle && Array.isArray(lifecycle.events) ? lifecycle.events : [];

  const lifecycleRows: [ReactNode, ReactNode][] = [];
  if (lifecycle) {
    const meta = lifecycleMeta(lifecycle.state);
    lifecycleRows.push(
      ["State", <Badge tone={meta.tone}>{meta.label}</Badge>],
      ["Network", lifecycle.network],
      ["First seen", seenText(lifecycle.firstSeen)],
      ["Last seen", seenText(lifecycle.lastSeen)],
      [
        "Confirmations",
        lifecycle.state === "confirmed"
          ? lifecycleConfirmations !== null
            ? fmtNum(lifecycleConfirmations)
            : "confirmed (tip unavailable)"
          : "0 (not confirmed)",
      ],
      ["Tracked txid", <span className="hash">{lifecycle.txid}</span>],
    );
    if (lifecycle.confirmedHeight !== null) {
      lifecycleRows.push([
        "Confirmed height",
        <Link to={`/block/${lifecycle.confirmedHeight}`}>
          block #{fmtNum(lifecycle.confirmedHeight)}
        </Link>,
      ]);
    }
    if (lifecycle.state === "replaced" && lifecycle.replacementTxid) {
      lifecycleRows.push([
        "Replacement",
        <Link to={`/tx/${lifecycle.replacementTxid}`}>
          <span className="hash">{lifecycle.replacementTxid}</span>
        </Link>,
      ]);
    }
    lifecycleRows.push(["Lifecycle updated", seenText(lifecycle.updatedAt)]);
  }

  const txStatusText = tx
    ? tx.status.confirmed
      ? `confirmed${tx.status.block_height ? ` in block #${fmtNum(tx.status.block_height)}` : ""}`
      : "unconfirmed (mempool)"
    : error === "Not Found"
      ? "not currently available from the transaction API"
      : "unavailable from the transaction API";

  const lifecyclePanel = (
    <Panel
      title={
        <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          Transaction lifecycle
          {lifecycle ? (
            <Badge tone={lifecycleMeta(lifecycle.state).tone}>
              {lifecycleMeta(lifecycle.state).label}
            </Badge>
          ) : null}
        </span>
      }
      action={
        <button
          className="btn primary"
          onClick={() => void (lifecycle ? refreshLifecycle() : trackLifecycle())}
          disabled={lifecycleBusy}
        >
          {lifecycleBusy
            ? lifecycle
              ? "Refreshing…"
              : "Tracking…"
            : lifecycle
              ? "Refresh lifecycle"
              : "Track lifecycle"}
        </button>
      }
    >
      {lifecycleError ? (
        <div className="state error" style={{ padding: "14px 16px", textAlign: "left" }}>
          Could not load lifecycle: {lifecycleError}
        </div>
      ) : null}

      {lifecycle ? (
        <>
          <Kv rows={lifecycleRows} />
          {lifecycle.state === "dropped_candidate" || lifecycle.state === "unknown" ? (
            <div className="notice amber">{lifecycleMeta(lifecycle.state).note}</div>
          ) : (
            <div className="panel-pad" style={{ paddingTop: 0, color: "var(--muted)", fontSize: 12.5 }}>
              {lifecycleMeta(lifecycle.state).note}
            </div>
          )}
          {lifecycle.lastError ? (
            <div className="panel-pad" style={{ paddingTop: 0, fontSize: 12.5 }}>
              <span style={{ color: "var(--muted)" }}>Last lookup note: </span>
              {lifecycle.lastError}
            </div>
          ) : null}

          <div style={{ borderTop: "1px solid var(--border-soft)" }}>
            <div className="panel-pad" style={{ paddingBottom: 8, fontWeight: 600, fontSize: 12.5 }}>
              Event timeline
            </div>
            {lifecycleEvents.length > 0 ? (
              lifecycleEvents.map((event) => {
                const meta = lifecycleMeta(event.state);
                return (
                  <div className="row" key={event.id}>
                    <div className="row-main">
                      <div className="row-title">
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        <span className="fine">{fmtDate(event.ts)}</span>
                      </div>
                      <div className="row-sub">{eventDetailText(event)}</div>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="state">No lifecycle events recorded yet.</div>
            )}
          </div>
        </>
      ) : (
        <div className="panel-pad" style={{ color: "var(--muted)", fontSize: 12.5 }}>
          Read-only status from the transaction lookup: {txStatusText}. No lifecycle request has been
          made.
          <div style={{ marginTop: 6 }}>
            Click <strong>Track lifecycle</strong> to explicitly POST a tracking request, then
            read the stored record. Use <strong>Refresh lifecycle</strong> for read-only GET
            updates. Tracking stores only the txid and spent outpoints; it does not send wallet
            keys or address history.
          </div>
        </div>
      )}
    </Panel>
  );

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

            {lifecyclePanel}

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
                <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  PQSB analysis{" "}
                  {pqsb?.known ? (
                    <PqsbStateBadges row={pqsb.known} />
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
                    <div className={`notice ${pqsb.known.review_status === "false_positive" ? "amber" : "green"}`} style={{ margin: "14px 16px" }}>
                      <strong>Registry entry</strong> · {pqsb.known.kind} lock
                      {pqsb.known.level_hint ? ` · ${pqsb.known.level_hint}` : ""}
                      {pqsb.known.block_height ? (
                        <>
                          {" "}
                          · block <Link to={`/block/${pqsb.known.block_height}`}>#{fmtNum(pqsb.known.block_height)}</Link>
                        </>
                      ) : null}
                      <div style={{ marginTop: 4 }}>
                        Paper provenance: {pqsb.known.paper_verified ? "published in the PQSB paper" : "not paper-seeded"}
                        {" · "}External qsb2: {pqsb.known.external_verified ? "verified" : "not verified"}
                        {" · "}Review: {pqsb.known.review_status.replace("_", " ")}
                      </div>
                      {pqsb.known.review_note ? (
                        <div style={{ marginTop: 4 }}>
                          {pqsb.known.review_note}
                          {pqsb.known.reviewer ? ` — ${pqsb.known.reviewer}` : ""}
                        </div>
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
                        A fingerprint is a shape match, not a proof. The Worker cannot run Bitcoin Core consensus verification
                        itself; only a configured qsb2 sidecar can add the separate externally verified state.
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

            <SavantPanel scope="tx" subject={txid} title="Savant: transaction" />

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
      {!tx && !loading ? <div style={{ marginTop: 12 }}>{lifecyclePanel}</div> : null}
    </>
  );
}
