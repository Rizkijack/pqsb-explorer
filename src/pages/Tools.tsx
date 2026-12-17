import { useState, type FormEvent } from "react";
import { Badge, Panel } from "../components/ui";
import { fmtBtc, fmtNum, fmtUsd, fmtVsize, satVb, shortHash, timeAgo } from "../lib/format";
import { Link } from "../lib/router";
import type { Fees, Price, Tx } from "../lib/types";
import { useApi } from "../lib/useApi";
import { verifyBitcoinMessage, type VerifyResult } from "../lib/verifyMessage";

export function ToolsIndex() {
  const tools = [
    {
      title: "PSBT studio",
      text: "Inspect, combine, finalize and sign PSBTs with a Ledger, then hand the raw transaction to Broadcast.",
      to: "/tools/psbt",
    },
    {
      title: "Broadcast & preview",
      text: "Decode a signed raw transaction locally, inspect outputs and fee, then push it to the network.",
      to: "/tools/broadcast",
    },
    {
      title: "Fee calculator",
      text: "Turn a vsize and a fee rate into the fee in sats, BTC and USD, or estimate the vsize of a simple spend.",
      to: "/tools/fee",
    },
    {
      title: "Verify message",
      text: "Check a Bitcoin signed message against an address: recover the public key and compare addresses.",
      to: "/tools/verify",
    },
    {
      title: "CPFP & RBF helper",
      text: "For a stuck transaction: what a child spend must pay, or what a replacement must beat.",
      to: "/tools/boost",
    },
  ];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Tools</h1>
          <p>Small, local-first utilities for inspecting and moving Bitcoin transactions.</p>
        </div>
      </div>
      <div className="cards">
        {tools.map((t) => (
          <div className="card" key={t.to}>
            <h3>{t.title}</h3>
            <p>{t.text}</p>
            <Link to={t.to}>Open tool →</Link>
          </div>
        ))}
      </div>
    </>
  );
}

export function FeeCalculator() {
  const { data: fees } = useApi<Fees>("/mempool/fees");
  const { data: price } = useApi<Price>("/price");
  const [vsize, setVsize] = useState("140");
  const [rate, setRate] = useState("2");
  const [inputs, setInputs] = useState("1");
  const [outputs, setOutputs] = useState("2");

  const v = Number(vsize) || 0;
  const r = Number(rate) || 0;
  const feeSats = Math.ceil(v * r);
  const usd = price && price.USD > 0 ? (feeSats / 1e8) * price.USD : null;
  const estimate = 11 + (Number(inputs) || 0) * 68 + (Number(outputs) || 0) * 31;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Fee calculator</h1>
          <p>Fee = virtual size × fee rate. The USD value uses the current BTC price of the selected network.</p>
        </div>
      </div>
      <div className="split">
        <Panel title="Inputs">
          <div className="panel-pad" style={{ display: "grid", gap: 12 }}>
            <Field label="Virtual size (vB)" value={vsize} onChange={setVsize} type="number" />
            <Field label="Fee rate (sat/vB)" value={rate} onChange={setRate} type="number" />
            {fees ? (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button className="btn" onClick={() => setRate(String(fees.fastestFee))}>Fastest {fees.fastestFee}</button>
                <button className="btn" onClick={() => setRate(String(fees.halfHourFee))}>30 min {fees.halfHourFee}</button>
                <button className="btn" onClick={() => setRate(String(fees.hourFee))}>1 h {fees.hourFee}</button>
                <button className="btn" onClick={() => setRate(String(fees.economyFee))}>Economy {fees.economyFee}</button>
              </div>
            ) : null}
            <div style={{ borderTop: "1px solid var(--border-soft)", paddingTop: 12 }}>
              <div className="sub" style={{ marginBottom: 8 }}>
                Estimate a vsize for a simple P2WPKH spend (~68 vB per input, ~31 vB per output).
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <Field label="Inputs" value={inputs} onChange={setInputs} type="number" />
                <Field label="Outputs" value={outputs} onChange={setOutputs} type="number" />
              </div>
              <button className="btn" style={{ marginTop: 10 }} onClick={() => setVsize(String(estimate))}>
                Use {estimate} vB
              </button>
            </div>
          </div>
        </Panel>
        <Panel title="Result">
          <div className="panel-pad">
            <div className="kpi" style={{ marginBottom: 12 }}>
              <label>Fee</label>
              <div className="value">{fmtNum(feeSats)} sats</div>
              <div className="sub">
                {fmtBtc(feeSats)} {usd !== null ? `· ${fmtUsd(usd)}` : ""}
              </div>
            </div>
            <div className="kv" style={{ padding: 0 }}>
              <dt>Fee rate</dt>
              <dd>{r} sat/vB</dd>
              <dt>Virtual size</dt>
              <dd>{fmtVsize(v)}</dd>
              <dt>Fee rate for a 1,000 vB tx</dt>
              <dd>{fmtNum(Math.ceil(1000 * r))} sats</dd>
            </div>
          </div>
        </Panel>
      </div>
    </>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
}) {
  return (
    <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--muted)", flex: 1 }}>
      {label}
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        style={{
          height: 34,
          background: "var(--surface-2)",
          border: "1px solid var(--border)",
          borderRadius: 8,
          color: "var(--text)",
          padding: "0 10px",
          fontSize: 13,
          outline: "none",
          width: "100%",
        }}
      />
    </label>
  );
}

export function VerifyMessage() {
  const [address, setAddress] = useState("");
  const [message, setMessage] = useState("");
  const [signature, setSignature] = useState("");
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await verifyBitcoinMessage(address, message, signature));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Verify message</h1>
          <p>
            Checks a Bitcoin signed message ("Bitcoin Signed Message:\n" magic, BIP-137 header). Everything runs in
            your browser; nothing is sent anywhere.
          </p>
        </div>
      </div>
      <Panel title="Signed message">
        <form className="panel-pad" onSubmit={verify} style={{ display: "grid", gap: 12 }}>
          <Field label="Address (bc1…, 1…, 3…, tb1…, m/n…)" value={address} onChange={setAddress} placeholder="bc1q…" />
          <label style={{ display: "grid", gap: 4, fontSize: 12, color: "var(--muted)" }}>
            Message
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={4}
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                color: "var(--text)",
                padding: 10,
                fontSize: 13,
                outline: "none",
                resize: "vertical",
              }}
            />
          </label>
          <Field label="Signature (base64)" value={signature} onChange={setSignature} placeholder="H/…=" />
          <div>
            <button className="btn primary" type="submit" disabled={busy || !address || !message || !signature}>
              {busy ? "Checking…" : "Verify"}
            </button>
          </div>
        </form>
      </Panel>

      {error ? <div className="notice amber" style={{ marginTop: 12 }}>{error}</div> : null}
      {result ? (
        <Panel title="Result" style={{ marginTop: 12 }}>
          <div className="panel-pad">
            <div style={{ marginBottom: 10 }}>
              {result.addressMatches ? <Badge tone="green">valid signature for this address</Badge> : <Badge tone="red">does not match the address</Badge>}
            </div>
            <dl className="kv" style={{ padding: 0 }}>
              <dt>Recovered public key</dt>
              <dd className="hash">{result.pubkey}</dd>
              <dt>Key format</dt>
              <dd>{result.compressed ? "compressed" : "uncompressed"}</dd>
              <dt>Candidate addresses</dt>
              <dd>
                {result.addresses.map((a) => (
                  <div key={a} className="mono" style={{ color: a === result.matchedAddress ? "var(--green)" : "var(--text-dim)" }}>
                    {a}
                    {a === result.matchedAddress ? "  ← match" : ""}
                  </div>
                ))}
              </dd>
            </dl>
          </div>
        </Panel>
      ) : null}
    </>
  );
}

export function Boost() {
  const { data: fees } = useApi<Fees>("/mempool/fees");
  const [input, setInput] = useState("");
  const [lookup, setLookup] = useState<string | null>(null);
  const { data: tx, loading, error } = useApi<Tx>(lookup ? `/tx/${lookup}` : null);
  const [target, setTarget] = useState("2");
  const [childVsize, setChildVsize] = useState("110");

  const vsize = tx ? Math.ceil(tx.weight / 4) : 0;
  const rate = target ? Number(target) || 0 : 0;
  const childV = Number(childVsize) || 0;
  const packageTarget = rate * (vsize + childV);
  const childFee = tx ? Math.max(0, Math.ceil(packageTarget - tx.fee)) : 0;
  const rbfSignals = tx ? tx.vin.some((v) => v.sequence < 0xfffffffe) : false;
  const replacementMin = tx ? Math.max(tx.fee + 1, Math.ceil(rate * vsize)) : 0;
  const extraFee = tx ? replacementMin - tx.fee : 0;

  function load(e: FormEvent) {
    e.preventDefault();
    setLookup(input.trim().toLowerCase());
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>CPFP &amp; RBF helper</h1>
          <p>
            For a transaction stuck in the mempool: what a child-pays-for-parent spend must pay, or what a
            replace-by-fee replacement must beat.
          </p>
        </div>
      </div>

      <Panel title="Load a transaction">
        <form className="explain-form" onSubmit={load} style={{ padding: 16 }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Transaction hash…" spellCheck={false} />
          <button className="btn primary" type="submit" disabled={!input.trim()}>
            {loading ? "Loading…" : "Load"}
          </button>
        </form>
        {error ? <div className="explain-error" style={{ padding: "0 16px 16px" }}>{error}</div> : null}
      </Panel>

      {tx ? (
        <>
          <div style={{ height: 12 }} />
          <div className="grid-3">
            <div className="kpi">
              <label>Transaction</label>
              <div className="value mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
                <Link to={`/tx/${tx.txid}`}>{shortHash(tx.txid, 12, 8)}</Link>
              </div>
              <div className="sub">{tx.status.confirmed ? `confirmed in #${fmtNum(tx.status.block_height)}` : `unconfirmed · ${timeAgo(Date.now() / 1000)}`}</div>
            </div>
            <div className="kpi">
              <label>Fee / rate</label>
              <div className="value">{fmtNum(tx.fee)} sats</div>
              <div className="sub">{satVb(tx.fee, vsize)} · {fmtVsize(vsize)}</div>
            </div>
            <div className="kpi">
              <label>Replaceable (BIP125)</label>
              <div className="value">{rbfSignals ? "signals RBF" : "no RBF signal"}</div>
              <div className="sub">{rbfSignals ? "at least one input with sequence < 0xfffffffe" : "a replacement needs the owner's cooperation"}</div>
            </div>
          </div>

          <div style={{ height: 12 }} />
          <div className="split">
            <Panel title="CPFP: child pays for parent">
              <div className="panel-pad" style={{ display: "grid", gap: 12 }}>
                <div className="sub">
                  The child spends an output of this transaction. Its fee plus the parent's fee must reach the target
                  rate over both virtual sizes.
                </div>
                <div style={{ display: "flex", gap: 10 }}>
                  <Field label="Target rate (sat/vB)" value={target} onChange={setTarget} type="number" />
                  <Field label="Child vsize (vB)" value={childVsize} onChange={setChildVsize} type="number" />
                </div>
                <div className="kpi">
                  <label>Child must pay at least</label>
                  <div className="value">{fmtNum(childFee)} sats</div>
                  <div className="sub">
                    package {fmtVsize(vsize + childV)} at {rate} sat/vB → {fmtNum(Math.ceil(packageTarget))} sats total;
                    parent already pays {fmtNum(tx.fee)}
                  </div>
                </div>
                <div className="sub">
                  Spendable outputs of the parent:
                  {tx.vout.map((v, i) => (
                    <div key={i} className="mono" style={{ fontSize: 12, marginTop: 4 }}>
                      #{i} {fmtBtc(v.value)} {v.scriptpubkey_address ? <Link to={`/address/${v.scriptpubkey_address}`}>{shortHash(v.scriptpubkey_address, 10, 6)}</Link> : `(${v.scriptpubkey_type})`}
                    </div>
                  ))}
                </div>
                {fees ? <button className="btn" onClick={() => setTarget(String(fees.fastestFee))}>Use fastest fee ({fees.fastestFee})</button> : null}
              </div>
            </Panel>

            <Panel title="RBF: replace by fee">
              <div className="panel-pad" style={{ display: "grid", gap: 12 }}>
                <div className="sub">
                  A replacement must pay a higher absolute fee and a higher rate than the original (BIP125). This
                  estimate keeps the same virtual size.
                </div>
                <div className="kpi">
                  <label>Replacement fee must be at least</label>
                  <div className="value">{fmtNum(replacementMin)} sats</div>
                  <div className="sub">
                    {rbfSignals ? "" : "note: no RBF signal, so this needs the signer anyway · "}
                    +{fmtNum(extraFee)} sats over the original {fmtNum(tx.fee)}
                  </div>
                </div>
                <div className="kv" style={{ padding: 0 }}>
                  <dt>Original rate</dt>
                  <dd>{satVb(tx.fee, vsize)}</dd>
                  <dt>New rate at that fee</dt>
                  <dd>{satVb(replacementMin, vsize)}</dd>
                  <dt>Target rate</dt>
                  <dd>{rate} sat/vB</dd>
                </div>
              </div>
            </Panel>
          </div>
        </>
      ) : null}
    </>
  );
}
