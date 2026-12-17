import { useEffect, useState } from "react";
import { Badge, Panel } from "../components/ui";
import { api, apiPost } from "../lib/api";
import {
  consumePsbtBroadcastHandoff,
  PSBT_HANDOFF_NOTICE,
} from "../lib/broadcastHandoff";
import { fmtBtc, fmtBytes, fmtNum, fmtVsize, satVb } from "../lib/format";
import { Link } from "../lib/router";
import type { Tx } from "../lib/types";
import { decodeTx, type DecodedTx } from "../lib/txDecode";

// Re-exported for compatibility with existing imports of this page.
export { consumePsbtBroadcastHandoff, PSBT_HANDOFF_NOTICE } from "../lib/broadcastHandoff";

interface BroadcastResponse {
  txid: string;
}

export function Broadcast() {
  const [hex, setHex] = useState("");
  const [decoded, setDecoded] = useState<DecodedTx | null>(null);
  const [prevoutValues, setPrevoutValues] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  const [broadcast, setBroadcast] = useState<BroadcastResponse | null>(null);
  const [broadcastError, setBroadcastError] = useState<string | null>(null);
  const [mode, setMode] = useState<"single" | "package">("single");
  const [packageHexes, setPackageHexes] = useState<string[]>([]);
  const [packageTxs, setPackageTxs] = useState<DecodedTx[] | null>(null);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);

  useEffect(() => {
    const raw = consumePsbtBroadcastHandoff();
    if (!raw) return;
    setMode("single");
    setHex(raw);
    setHandoffNotice(PSBT_HANDOFF_NOTICE);
  }, []);

  async function preview() {
    setBusy(true);
    setError(null);
    setDecoded(null);
    setPrevoutValues(null);
    setPackageTxs(null);
    setBroadcast(null);
    setBroadcastError(null);
    setConfirmed(false);
    try {
      if (mode === "package") {
        const lines = hex
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (!lines.length) throw new Error("Paste one raw transaction hex per line");
        if (lines.length > 25) throw new Error("A package holds at most 25 transactions");
        const txs: DecodedTx[] = [];
        for (const line of lines) txs.push(await decodeTx(line));
        setPackageHexes(lines);
        setPackageTxs(txs);
        return;
      }
      const d = await decodeTx(hex);
      setDecoded(d);
      const spendable = d.inputs.filter((i) => !i.coinbase);
      if (spendable.length > 0 && spendable.length === d.inputs.length && d.inputs.length <= 8) {
        try {
          const values = await Promise.all(
            d.inputs.map(async (input) => {
              const prev = await api<Tx>(`/tx/${input.txid}`);
              const out = prev.vout[input.vout];
              if (!out) throw new Error("prevout missing");
              return out.value;
            }),
          );
          setPrevoutValues(values);
        } catch {
          setPrevoutValues(null);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function broadcastTx() {
    if (!decoded || !confirmed || broadcasting) return;
    setBroadcasting(true);
    setBroadcastError(null);
    try {
      setBroadcast(await apiPost<BroadcastResponse>("/tx/broadcast", { hex }));
    } catch (err) {
      setBroadcastError(err instanceof Error ? err.message : String(err));
    } finally {
      setBroadcasting(false);
    }
  }

  async function broadcastPackage() {
    if (!packageHexes.length || !confirmed || broadcasting) return;
    setBroadcasting(true);
    setBroadcastError(null);
    try {
      setBroadcast(await apiPost<BroadcastResponse>("/tx/package", { hexes: packageHexes }));
    } catch (err) {
      setBroadcastError(err instanceof Error ? err.message : String(err));
    } finally {
      setBroadcasting(false);
    }
  }

  const inputTotal = prevoutValues ? prevoutValues.reduce((s, v) => s + v, 0) : null;
  const fee = inputTotal !== null && decoded ? inputTotal - decoded.totalOut : null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            Broadcast &amp; preview <Badge tone="blue">tools</Badge>
          </h1>
          <p>
            Paste a signed raw transaction. It is decoded locally first (structure, outputs, addresses, fee), and only
            sent to the Bitcoin network when you explicitly confirm.
          </p>
        </div>
      </div>

      {handoffNotice ? (
        <div className="notice blue" role="status" style={{ marginBottom: 12 }}>
          {handoffNotice}
        </div>
      ) : null}

      <Panel title="Raw transaction hex">
        <div style={{ padding: 16 }}>
          <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
            <button
              className={`btn${mode === "single" ? " primary" : ""}`}
              onClick={() => {
                setMode("single");
                setDecoded(null);
                setPackageTxs(null);
              }}
            >
              Single transaction
            </button>
            <button
              className={`btn${mode === "package" ? " primary" : ""}`}
              onClick={() => {
                setMode("package");
                setDecoded(null);
                setPackageTxs(null);
              }}
            >
              Package (CPFP)
            </button>
          </div>
          <textarea
            value={hex}
            onChange={(e) => setHex(e.target.value)}
            placeholder={mode === "package" ? "one raw transaction hex per line…" : "0200000001ab…"}
            spellCheck={false}
            rows={mode === "package" ? 10 : 6}
            style={{
              width: "100%",
              background: "var(--bg-deep)",
              color: "var(--text)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              padding: 10,
              fontFamily: "var(--mono)",
              fontSize: 12,
              lineHeight: 1.5,
              resize: "vertical",
              outline: "none",
            }}
          />
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <button className="btn primary" onClick={preview} disabled={busy || !hex.trim()}>
              {busy ? "Decoding…" : "Preview / decode (no broadcast)"}
            </button>
            <button className="btn" onClick={() => { setHex(""); setDecoded(null); setPrevoutValues(null); setError(null); setBroadcast(null); setBroadcastError(null); setConfirmed(false); setHandoffNotice(null); }}>
              Clear
            </button>
          </div>
          {error ? <div className="explain-error">Decode failed: {error}</div> : null}
        </div>
      </Panel>

      {decoded ? (
        <>
          <div style={{ height: 12 }} />
          <Panel
            title="Preview"
            action={
              <span style={{ display: "flex", gap: 6 }}>
                <Badge tone={decoded.segwit ? "green" : "default"}>{decoded.segwit ? "segwit" : "legacy"}</Badge>
                <Badge>{fmtVsize(decoded.vsize)}</Badge>
              </span>
            }
          >
            <div className="grid-3" style={{ padding: 16 }}>
              <div className="kpi">
                <label>Transaction ID</label>
                <div className="value mono" style={{ fontSize: 12, wordBreak: "break-all" }}>{decoded.txid}</div>
                {decoded.segwit ? <div className="sub mono" style={{ wordBreak: "break-all" }}>wtxid {decoded.wtxid}</div> : null}
              </div>
              <div className="kpi">
                <label>Size</label>
                <div className="value">{fmtBytes(decoded.size)}</div>
                <div className="sub">
                  {fmtNum(decoded.weight)} WU · {fmtVsize(decoded.vsize)}
                </div>
              </div>
              <div className="kpi">
                <label>{fee !== null ? "Fee (from prevouts)" : "Total output"}</label>
                <div className="value">{fee !== null ? fmtBtc(fee) : fmtBtc(decoded.totalOut)}</div>
                <div className="sub">
                  {fee !== null ? `${fmtNum(fee)} sats · ${satVb(fee, decoded.vsize)}` : "prevout values not available"}
                </div>
              </div>
            </div>

            <div className="io-block">
              <div className="io-head">
                <span>Inputs ({decoded.inputs.length})</span>
                <span>Value</span>
              </div>
              {decoded.inputs.map((input, i) => (
                <div className="io-row" key={i}>
                  <div className="io-addr">
                    {input.coinbase ? (
                      <span>Coinbase</span>
                    ) : (
                      <Link to={`/tx/${input.txid}`}>
                        {input.txid.slice(0, 12)}…{input.txid.slice(-8)}:{input.vout}
                      </Link>
                    )}
                  </div>
                  <div className="io-value">{prevoutValues ? fmtBtc(prevoutValues[i]) : "—"}</div>
                  <div className="io-note">
                    scriptSig {fmtBytes(Math.floor(input.scriptSig.length / 2))}
                    {input.witness.length ? ` · ${input.witness.length} witness items` : ""} · sequence {fmtNum(input.sequence)}
                  </div>
                </div>
              ))}
            </div>

            <div className="io-block">
              <div className="io-head">
                <span>Outputs ({decoded.outputs.length})</span>
                <span>Value</span>
              </div>
              {decoded.outputs.map((out, i) => (
                <div className="io-row" key={i}>
                  <div className="io-addr">
                    {out.address ? <Link to={`/address/${out.address}`}>{out.address}</Link> : <span style={{ color: "var(--muted)" }}>(no address · {out.type})</span>}
                    {out.data !== undefined ? <div className="io-note" style={{ whiteSpace: "normal" }}>data: {out.data || "(empty)"}</div> : null}
                  </div>
                  <div className="io-value">{fmtBtc(out.value)}</div>
                  <div className="io-note">
                    #{i} · {out.type} · script {fmtBytes(Math.floor(out.script.length / 2))}
                  </div>
                </div>
              ))}
            </div>

            <div style={{ padding: "0 16px 16px" }}>
              <div className="notice amber" style={{ margin: 0 }}>
                Broadcasting is irreversible. The transaction goes to the Bitcoin network with your fee, and any node or
                miner can include it. Only broadcast a transaction you signed and own.
              </div>
              <label style={{ display: "flex", gap: 8, alignItems: "center", margin: "12px 0", fontSize: 12.5, color: "var(--text-dim)" }}>
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                I checked the preview and want to broadcast this transaction.
              </label>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button className="btn primary" onClick={broadcastTx} disabled={!confirmed || broadcasting}>
                  {broadcasting ? "Broadcasting…" : "Broadcast transaction"}
                </button>
                {broadcast ? (
                  <span style={{ fontSize: 12.5 }}>
                    Accepted as{" "}
                    <Link className="mono" to={`/tx/${broadcast.txid}`}>
                      {broadcast.txid}
                    </Link>
                  </span>
                ) : null}
              </div>
              {broadcastError ? <div className="explain-error">Broadcast failed: {broadcastError}</div> : null}
            </div>
          </Panel>
        </>
      ) : null}

      {packageTxs ? (
        <>
          <div style={{ height: 12 }} />
          <Panel title="Package preview" action={<Badge tone="blue">{packageTxs.length} txs</Badge>}>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Txid</th>
                    <th>vsize</th>
                    <th>Outputs</th>
                  </tr>
                </thead>
                <tbody>
                  {packageTxs.map((t, i) => (
                    <tr key={t.txid}>
                      <td>{i + 1}</td>
                      <td className="mono">{t.txid.slice(0, 20)}…</td>
                      <td>{t.vsize}</td>
                      <td className="mono">{t.totalOut} sats</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: "0 16px 16px" }}>
              <div className="notice amber" style={{ margin: "0 0 10px" }}>
                A package is broadcast together: the parent and its child. Irreversible once accepted by the network.
              </div>
              <label style={{ display: "flex", gap: 8, alignItems: "center", margin: "12px 0", fontSize: 12.5, color: "var(--text-dim)" }}>
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                I checked the package and want to broadcast it.
              </label>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button className="btn primary" onClick={broadcastPackage} disabled={!confirmed || broadcasting}>
                  {broadcasting ? "Broadcasting…" : "Broadcast package"}
                </button>
                {broadcast ? (
                  <span style={{ fontSize: 12.5 }}>
                    Accepted as{" "}
                    <Link className="mono" to={`/tx/${broadcast.txid}`}>
                      {broadcast.txid}
                    </Link>
                  </span>
                ) : null}
              </div>
              {broadcastError ? <div className="explain-error">Broadcast failed: {broadcastError}</div> : null}
            </div>
          </Panel>
        </>
      ) : null}
    </>
  );
}
