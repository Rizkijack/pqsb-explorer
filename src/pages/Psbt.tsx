import { useEffect, useMemo, useState } from "react";
import { Badge, Panel } from "../components/ui";
import { fmtBtc, fmtNum } from "../lib/format";
import {
  buildKnownAddressDerivations,
  connectLedger,
  isLedgerPrepared,
  isLedgerWebHidAvailable,
  ledgerErrorMessage,
  preflightLedger,
  type LedgerAddressFormat,
  type LedgerProgressEvent,
  type LedgerSession,
  type LedgerStreamingProgress,
} from "../lib/ledger";
import { useNetwork } from "../lib/network";
import {
  combinePsbts,
  extractRawTransaction,
  finalizePsbt,
  parsePsbt,
  parsePsbtText,
  PSBT_BROADCAST_HANDOFF_KEY,
  storeRawTxForBroadcast,
  type DecodedPsbt,
  type PsbtSigningStatus,
} from "../lib/psbt";
import { Link } from "../lib/router";
import {
  deriveWatchLedgerDerivations,
  deriveWatchLedgerEntry,
  loadWatchDescriptors,
  WATCH_SCRIPT_LABELS,
  type WatchDescriptor,
  type WatchNetwork,
} from "../lib/watchWallet";

function sats(value: bigint | null): string {
  return value === null ? "—" : `${fmtNum(Number(value))} sats`;
}

function btc(value: bigint | null): string {
  return value === null ? "—" : fmtBtc(Number(value));
}

function statusTone(status: PsbtSigningStatus): "default" | "green" | "amber" | "blue" {
  if (status === "finalized") return "green";
  if (status === "signed") return "blue";
  if (status === "partially-signed") return "amber";
  return "default";
}

function statusLabel(status: PsbtSigningStatus): string {
  if (status === "finalized") return "finalized";
  if (status === "signed") return "signed, not finalized";
  if (status === "partially-signed") return "partially signed";
  if (status === "empty") return "no inputs";
  return "unsigned";
}

const inputStyle: React.CSSProperties = {
  height: 34,
  background: "var(--surface-2)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  color: "var(--text)",
  padding: "0 10px",
  fontSize: 13,
  outline: "none",
  width: "100%",
};

const textareaStyle: React.CSSProperties = {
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
};

const labelStyle: React.CSSProperties = { display: "grid", gap: 4, fontSize: 12, color: "var(--muted)" };

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(area);
  if (!ok) throw new Error("Copy command was rejected");
}

export function Psbt() {
  const network = useNetwork();
  const [input, setInput] = useState("");
  const [current, setCurrent] = useState<DecodedPsbt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [combineInput, setCombineInput] = useState("");
  const [extractedHex, setExtractedHex] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);

  const [session, setSession] = useState<LedgerSession | null>(null);
  const [ledgerState, setLedgerState] = useState<"disconnected" | "connecting" | "connected" | "signing" | "error">(
    "disconnected",
  );
  const [ledgerMessage, setLedgerMessage] = useState<string | null>(null);
  const [accountPath, setAccountPath] = useState("m/84'/0'/0'");
  const [addressFormat, setAddressFormat] = useState<LedgerAddressFormat>("bech32");
  const [finalizeOnDevice, setFinalizeOnDevice] = useState(true);
  const [ledgerSetup, setLedgerSetup] = useState<"preparing" | "ready" | "unavailable">(
    isLedgerPrepared() ? "ready" : "preparing",
  );
  const [ledgerSetupError, setLedgerSetupError] = useState<string | null>(null);

  const [watchDescriptors] = useState<WatchDescriptor[]>(() => loadWatchDescriptors());
  const [watchDescriptorId, setWatchDescriptorId] = useState("");
  const watchNetwork: WatchNetwork = network === "mainnet" ? "mainnet" : "testnet";
  const matchingWatchDescriptors = watchDescriptors.filter(
    (descriptor) => descriptor.network === watchNetwork,
  );
  const selectedWatchDescriptor =
    matchingWatchDescriptors.find((descriptor) => descriptor.id === watchDescriptorId) ?? null;
  const watchDerivations = useMemo(() => {
    if (!selectedWatchDescriptor) return null;
    try {
      return {
        set: deriveWatchLedgerDerivations(selectedWatchDescriptor),
        error: null as string | null,
      };
    } catch (error) {
      return {
        set: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [selectedWatchDescriptor]);

  useEffect(() => {
    let alive = true;
    if (isLedgerPrepared()) return;
    void preflightLedger().then((result) => {
      if (!alive) return;
      setLedgerSetup(result.ready ? "ready" : "unavailable");
      setLedgerSetupError(result.error);
    });
    return () => {
      alive = false;
    };
  }, []);

  async function retryLedgerSetup() {
    setLedgerSetup("preparing");
    setLedgerSetupError(null);
    const result = await preflightLedger(true);
    setLedgerSetup(result.ready ? "ready" : "unavailable");
    setLedgerSetupError(result.error);
  }

  function applyBytes(bytes: Uint8Array, note?: string): DecodedPsbt {
    const parsed = parsePsbt(bytes, { network });
    setCurrent(parsed);
    setInput(parsed.base64);
    setExtractedHex(parsed.rawTxHex);
    setError(null);
    setMessage(note ?? null);
    return parsed;
  }

  function inspect() {
    try {
      applyBytes(parsePsbtText(input, { network }));
    } catch (err) {
      setCurrent(null);
      setExtractedHex(null);
      setMessage(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function clearAll() {
    setInput("");
    setCurrent(null);
    setCombineInput("");
    setExtractedHex(null);
    setError(null);
    setMessage(null);
    setCopyNote(null);
  }

  function combine() {
    if (!current) return;
    try {
      const other = parsePsbtText(combineInput, { network });
      applyBytes(combinePsbts([current.bytes, other], { network }), "PSBTs combined.");
      setCombineInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setMessage(null);
    }
  }

  function finalize() {
    if (!current) return;
    try {
      applyBytes(finalizePsbt(current.bytes, { network }), "PSBT finalized. Extract the raw transaction to broadcast it.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setMessage(null);
    }
  }

  function extract() {
    if (!current) return;
    try {
      const result = extractRawTransaction(current.bytes, { network });
      setExtractedHex(result.hex);
      setMessage(`Raw transaction extracted (txid ${result.txid}).`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setMessage(null);
    }
  }

  function handoff() {
    if (!extractedHex) return;
    try {
      storeRawTxForBroadcast(extractedHex);
      setMessage(`Raw transaction saved in sessionStorage under "${PSBT_BROADCAST_HANDOFF_KEY}".`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function copy(label: string, value: string) {
    try {
      await copyText(value);
      setCopyNote(`${label} copied to clipboard.`);
    } catch {
      setCopyNote(`Could not access the clipboard. Select the ${label} text and copy it manually.`);
    }
  }

  function onLedgerProgress(event: LedgerProgressEvent) {
    setLedgerMessage(event.message);
  }

  function chooseWatchDescriptor(id: string) {
    setWatchDescriptorId(id);
    const descriptor = matchingWatchDescriptors.find((entry) => entry.id === id);
    if (!descriptor) return;
    try {
      const entry = deriveWatchLedgerEntry(descriptor, 0, 0);
      setAccountPath(entry.accountPath);
      setAddressFormat(entry.addressFormat);
      setLedgerState((state) => (state === "error" ? "disconnected" : state));
      setLedgerMessage(
        `Selected “${descriptor.label}”. Ledger account path and address format were filled from the watch descriptor; you can still edit them.`,
      );
    } catch (err) {
      setLedgerState("error");
      setLedgerMessage(ledgerErrorMessage(err));
    }
  }

  async function connect() {
    if (!isLedgerWebHidAvailable()) {
      setLedgerState("error");
      setLedgerMessage("WebHID is not available in this browser. Use Chrome or Edge with the Ledger connected by USB.");
      return;
    }
    if (!isLedgerPrepared()) {
      setLedgerState("error");
      setLedgerMessage("Ledger is still preparing WebHID support. Wait a moment, then try Connect again.");
      return;
    }
    setLedgerState("connecting");
    setLedgerMessage(null);
    try {
      const next = await connectLedger({
        accountPath,
        addressFormat,
        onProgress: onLedgerProgress,
      });
      setSession(next);
      setLedgerState("connected");
      setLedgerMessage(next.address ? `Ledger ready: ${next.address}` : "Ledger connected.");
    } catch (err) {
      setSession(null);
      setLedgerState("error");
      setLedgerMessage(ledgerErrorMessage(err));
    }
  }

  async function disconnect() {
    await session?.disconnect();
    setSession(null);
    setLedgerState("disconnected");
    setLedgerMessage("Ledger disconnected.");
  }

  async function signWithLedger() {
    if (!session || !current) return;
    setLedgerState("signing");
    setLedgerMessage("Preparing the PSBT for the Ledger…");
    try {
      if (selectedWatchDescriptor && !watchDerivations?.set) {
        throw new Error(watchDerivations?.error ?? "Could not derive Ledger known addresses.");
      }
      const knownAddressDerivations = selectedWatchDescriptor
        ? buildKnownAddressDerivations(watchDerivations?.set?.entries ?? [])
        : undefined;
      const result = await session.signPsbt({
        psbt: current.bytes,
        accountPath,
        addressFormat,
        finalizePsbt: finalizeOnDevice,
        knownAddressDerivations,
        onDeviceSignatureRequested: () => setLedgerMessage("Confirm the transaction on your Ledger…"),
        onDeviceSignatureGranted: () => setLedgerMessage("Signature approved on the Ledger."),
        onDeviceStreaming: ({ progress, total, index }: LedgerStreamingProgress) =>
          setLedgerMessage(`Signing: step ${Math.min(index + 1, total)}/${total} (${Math.round(progress * 100)}%)`),
        onProgress: onLedgerProgress,
      });
      const parsed = applyBytes(
        result.psbt,
        finalizeOnDevice ? "Ledger signed and finalized the PSBT." : "Ledger added its signature to the PSBT.",
      );
      setExtractedHex(parsed.rawTxHex ?? result.tx ?? null);
      setLedgerState("connected");
      setLedgerMessage(
        finalizeOnDevice
          ? "Signed and finalized on Ledger. The raw transaction is ready below."
          : "Signed on Ledger. Finalize locally to extract the raw transaction.",
      );
    } catch (err) {
      setLedgerState("error");
      setLedgerMessage(ledgerErrorMessage(err));
    }
  }

  const webHidAvailable = isLedgerWebHidAvailable();
  const busyLedger = ledgerState === "connecting" || ledgerState === "signing";

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            PSBT studio <Badge tone="blue">Ledger + offline</Badge>
          </h1>
          <p>
            Inspect, combine, finalize and export Partially Signed Bitcoin Transactions. Parsing happens locally; a
            Ledger can sign over WebHID without exposing key material to this page.
          </p>
        </div>
      </div>

      <Panel title="PSBT input">
        <div className="panel-pad" style={{ display: "grid", gap: 10 }}>
          <label style={labelStyle}>
            PSBT (base64 or hex)
            <textarea
              aria-label="PSBT base64 or hex input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="cHNidP8BAH… or 70736274ff…"
              spellCheck={false}
              rows={6}
              style={textareaStyle}
            />
          </label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <button className="btn primary" onClick={inspect} disabled={!input.trim()}>
              Decode / inspect
            </button>
            <button className="btn" onClick={clearAll} disabled={!input && !current}>
              Clear
            </button>
            <span className="sub">Display network: {network}</span>
          </div>
          {error ? <div className="explain-error">{error}</div> : null}
          {message ? <div className="notice green" style={{ margin: 0 }}>{message}</div> : null}
        </div>
      </Panel>

      {current ? (
        <>
          <div style={{ height: 12 }} />
          <Panel
            title="Transaction"
            action={
              <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <Badge tone={statusTone(current.status)}>{statusLabel(current.status)}</Badge>
                <Badge>PSBT v{current.psbtVersion}</Badge>
                <Badge>{current.network}</Badge>
              </span>
            }
          >
            <div className="grid-3" style={{ padding: 16 }}>
              <div className="kpi">
                <label>Inputs / outputs</label>
                <div className="value">
                  {current.inputs.length} / {current.outputs.length}
                </div>
                <div className="sub">locktime {fmtNum(current.lockTime)} · tx v{current.txVersion}</div>
              </div>
              <div className="kpi">
                <label>Input / output value</label>
                <div className="value">{btc(current.fee.outputTotalSats)}</div>
                <div className="sub">
                  in {sats(current.fee.inputTotalSats)} · out {sats(current.fee.outputTotalSats)}
                </div>
              </div>
              <div className="kpi">
                <label>Fee</label>
                <div className="value">{btc(current.fee.feeSats)}</div>
                <div className="sub">
                  {current.fee.feeSats !== null ? sats(current.fee.feeSats) : current.fee.reason ?? "not derivable"}
                </div>
              </div>
            </div>

            {current.fee.warnings.length > 0 ? (
              <div className="notice amber" style={{ margin: "0 16px 16px" }} role="alert">
                <strong>Fee verification warning:</strong> {current.fee.warnings.join(" ")}
              </div>
            ) : null}

            <div className="io-block">
              <div className="io-head">
                <span>Inputs ({current.inputs.length})</span>
                <span>Amount</span>
              </div>
              {current.inputs.map((item) => (
                <div className="io-row" key={item.index}>
                  <div className="io-addr">
                    {item.txid ? (
                      <Link to={`/tx/${item.txid}`}>
                        {item.txid.slice(0, 12)}…{item.txid.slice(-8)}:{item.vout}
                      </Link>
                    ) : (
                      <span>(missing outpoint)</span>
                    )}
                    <div className="io-note">
                      {item.scriptType ?? "unknown script"} · sequence {fmtNum(item.sequence)}
                    </div>
                    {item.derivations.length ? (
                      <div className="io-note">
                        {item.derivations.map((d, i) => (
                          <div key={`${d.kind}-${d.pubkey}-${i}`} className="mono">
                            {d.kind} {d.fingerprint} {d.path}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div className="io-value">{sats(item.amountSats)}</div>
                  <div className="io-note">
                    <Badge tone={item.status === "finalized" ? "green" : item.status === "signed" ? "blue" : "default"}>
                      {item.status}
                    </Badge>
                    {item.hasBip32Derivation ? " · derivation data present" : " · no derivation data"}
                    <div>
                      amount source: {item.amountSource ?? "none"} · {item.verified ? "verified" : "unverified"}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="io-block">
              <div className="io-head">
                <span>Outputs ({current.outputs.length})</span>
                <span>Amount</span>
              </div>
              {current.outputs.map((output) => (
                <div className="io-row" key={output.index}>
                  <div className="io-addr">
                    {output.address ? (
                      <Link to={`/address/${encodeURIComponent(output.address)}`}>{output.address}</Link>
                    ) : (
                      <span style={{ color: "var(--muted)" }}>(no address · {output.scriptType})</span>
                    )}
                    {output.data !== undefined ? (
                      <div className="io-note" style={{ whiteSpace: "normal" }}>
                        data: {output.data || "(empty)"}
                      </div>
                    ) : null}
                  </div>
                  <div className="io-value">{btc(output.amountSats)}</div>
                  <div className="io-note">
                    #{output.index} · {output.scriptType} · script {Math.floor(output.scriptHex.length / 2)} B
                  </div>
                </div>
              ))}
            </div>
          </Panel>

          <div style={{ height: 12 }} />
          <Panel title="Finalize & extract">
            <div className="panel-pad" style={{ display: "grid", gap: 12 }}>
              <div className="sub">
                Finalizing combines the available signatures into final scriptSig/witness data. Extraction only works
                once every input is finalized and the fee is non-negative.
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="btn" onClick={finalize} disabled={current.status === "finalized" || current.status === "empty"}>
                  Finalize PSBT
                </button>
                <button className="btn primary" onClick={extract} disabled={!current.finalized}>
                  Extract raw transaction
                </button>
              </div>
              {current.extractionError ? <div className="explain-error">{current.extractionError}</div> : null}
              {extractedHex ? (
                <>
                  <label style={labelStyle}>
                    Raw transaction hex
                    <textarea aria-label="Extracted raw transaction hex" readOnly value={extractedHex} rows={4} style={textareaStyle} />
                  </label>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <button className="btn" onClick={() => copy("Raw transaction", extractedHex)}>
                      Copy raw transaction
                    </button>
                    <button className="btn" onClick={handoff}>
                      Save for Broadcast
                    </button>
                    <Link to="/tools/broadcast">Open Broadcast →</Link>
                  </div>
                  <div className="sub">
                    Handoff stores the hex in this tab's sessionStorage under <code>{PSBT_BROADCAST_HANDOFF_KEY}</code>.
                  </div>
                </>
              ) : null}
            </div>
          </Panel>

          <div style={{ height: 12 }} />
          <Panel title="Combine with another PSBT">
            <div className="panel-pad" style={{ display: "grid", gap: 10 }}>
              <div className="sub">
                Paste a PSBT for the same unsigned transaction (for example another signer's partial signature).
              </div>
              <textarea
                aria-label="Second PSBT to combine"
                value={combineInput}
                onChange={(e) => setCombineInput(e.target.value)}
                placeholder="Second PSBT, base64 or hex…"
                spellCheck={false}
                rows={4}
                style={textareaStyle}
              />
              <div>
                <button className="btn" onClick={combine} disabled={!combineInput.trim()}>
                  Combine into current PSBT
                </button>
              </div>
            </div>
          </Panel>

          <div style={{ height: 12 }} />
          <Panel title="Export current PSBT">
            <div className="panel-pad" style={{ display: "grid", gap: 12 }}>
              <label style={labelStyle}>
                Base64
                <textarea aria-label="PSBT base64 export" readOnly value={current.base64} rows={5} style={textareaStyle} />
              </label>
              <div>
                <button className="btn" onClick={() => copy("Base64 PSBT", current.base64)}>
                  Copy base64
                </button>
              </div>
              <label style={labelStyle}>
                Hex
                <textarea aria-label="PSBT hex export" readOnly value={current.hex} rows={5} style={textareaStyle} />
              </label>
              <div>
                <button className="btn" onClick={() => copy("Hex PSBT", current.hex)}>
                  Copy hex
                </button>
              </div>
              {copyNote ? <div className="sub" aria-live="polite">{copyNote}</div> : null}
            </div>
          </Panel>
        </>
      ) : null}

      <div style={{ height: 12 }} />
      <Panel
        title="Ledger (WebHID)"
        action={
          <Badge tone={ledgerState === "connected" ? "green" : ledgerState === "error" ? "red" : "default"}>
            {ledgerState === "connected" ? "connected" : ledgerState === "signing" ? "signing" : ledgerState}
          </Badge>
        }
      >
        <div className="panel-pad" style={{ display: "grid", gap: 12 }}>
          {!webHidAvailable ? (
            <div className="notice amber" style={{ margin: 0 }}>
              WebHID is unavailable in this browser. Use Chrome or Edge over HTTPS/localhost with the Ledger connected by
              USB. Parsing and offline finalization still work.
            </div>
          ) : null}
          {webHidAvailable && ledgerSetup === "preparing" ? (
            <div className="notice blue" style={{ margin: 0 }} role="status">
              Preparing Ledger WebHID support. The Connect button will be ready once the browser libraries finish
              loading.
            </div>
          ) : null}
          {webHidAvailable && ledgerSetup === "unavailable" ? (
            <div className="notice amber" style={{ margin: 0 }}>
              {ledgerSetupError ?? "Ledger support could not be prepared."}
              <div className="btn-row" style={{ padding: "8px 0 0" }}>
                <button className="btn" onClick={() => void retryLedgerSetup()}>
                  Retry Ledger setup
                </button>
              </div>
            </div>
          ) : null}
          <label style={labelStyle}>
            Watch-only wallet (optional)
            <select
              aria-label="Watch-only wallet for Ledger"
              value={watchDescriptorId}
              onChange={(e) => chooseWatchDescriptor(e.target.value)}
              style={inputStyle}
            >
              <option value="">None — enter account path manually</option>
              {matchingWatchDescriptors.map((descriptor) => (
                <option key={descriptor.id} value={descriptor.id}>
                  {descriptor.label} · {descriptor.network} · {WATCH_SCRIPT_LABELS[descriptor.scriptType]} · {descriptor.addresses.length} addresses
                </option>
              ))}
            </select>
          </label>
          {matchingWatchDescriptors.length === 0 ? (
            <div className="sub">
              No saved watch-only wallet matches the selected network.{" "}
              <Link to="/watch-wallet">Add a watch-only wallet</Link>.
            </div>
          ) : null}
          {selectedWatchDescriptor ? (
            <div className="sub" aria-live="polite">
              {watchDerivations?.set
                ? `${watchDerivations.set.entries.length} known receive/change derivation${
                    watchDerivations.set.entries.length === 1 ? "" : "s"
                  } will be supplied to Ledger from “${selectedWatchDescriptor.label}” (${
                    watchDerivations.set.accountPath
                  }, ${watchDerivations.set.addressFormat}).`
                : `Could not derive known addresses: ${watchDerivations?.error ?? "unknown error"}`}{" "}
              The extended public key stays in this browser.
            </div>
          ) : null}
          <div className="split">
            <label style={labelStyle}>
              Account path
              <input
                aria-label="Ledger account path"
                value={accountPath}
                onChange={(e) => setAccountPath(e.target.value)}
                placeholder="m/84'/0'/0'"
                spellCheck={false}
                style={inputStyle}
              />
            </label>
            <label style={labelStyle}>
              Address format
              <select
                aria-label="Ledger address format"
                value={addressFormat}
                onChange={(e) => setAddressFormat(e.target.value as LedgerAddressFormat)}
                style={inputStyle}
              >
                <option value="bech32">bech32 (native SegWit, 84')</option>
                <option value="p2sh">p2sh (wrapped SegWit, 49')</option>
                <option value="legacy">legacy (44')</option>
                <option value="bech32m">bech32m (taproot, 86')</option>
              </select>
            </label>
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5, color: "var(--text-dim)" }}>
            <input
              type="checkbox"
              checked={finalizeOnDevice}
              onChange={(e) => setFinalizeOnDevice(e.target.checked)}
            />
            Finalize on the device and return the raw transaction.
          </label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              className="btn"
              onClick={connect}
              disabled={busyLedger || Boolean(session) || ledgerSetup !== "ready"}
            >
              {ledgerSetup === "preparing"
                ? "Preparing Ledger…"
                : ledgerSetup === "unavailable"
                  ? "Ledger setup required"
                  : ledgerState === "connecting"
                    ? "Connecting…"
                    : "Connect Ledger"}
            </button>
            <button className="btn" onClick={disconnect} disabled={!session || ledgerState === "signing"}>
              Disconnect
            </button>
            <button className="btn primary" onClick={signWithLedger} disabled={!session || !current || busyLedger}>
              {ledgerState === "signing" ? "Signing…" : "Sign current PSBT on Ledger"}
            </button>
          </div>
          {session?.address ? (
            <div className="sub mono" style={{ wordBreak: "break-all" }}>
              device account address: {session.address}
            </div>
          ) : null}
          {ledgerMessage ? (
            <div
              className={ledgerState === "error" ? "notice amber" : "notice blue"}
              style={{ margin: 0 }}
              aria-live="polite"
            >
              {ledgerMessage}
            </div>
          ) : null}
          {current && !current.hasBip32Derivation ? (
            <div className="notice amber" style={{ margin: 0 }}>
              This PSBT has no BIP32 derivation data. The Ledger may still sign it when the account matches, but
              watch-only integrations should supply known address derivations through the Ledger helper.
            </div>
          ) : null}
          <div className="sub">
            The Connect button opens the browser's device picker (a user gesture). The Bitcoin app must be open. PSBTs
            with BIP32 derivation data are signed directly; integrators can also pass known address derivations to the
            Ledger helper for watch-only wallets. Only approve a transaction after checking its outputs on the device.
          </div>
        </div>
      </Panel>
    </>
  );
}

export default Psbt;