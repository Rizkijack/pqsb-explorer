import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Badge, Panel } from "../components/ui";
import { apiWithNetwork } from "../lib/api";
import { fmtBtc, fmtNum } from "../lib/format";
import { Link } from "../lib/router";
import type { AddressStats } from "../lib/types";
import { addWatchAddresses, useWatchlist } from "../lib/watchlist";
import {
  WATCH_GAP_LIMIT,
  WATCH_MAX_ADDRESSES_PER_CHAIN,
  WATCH_SCRIPT_LABELS,
  aggregateWatchBalances,
  createWatchDescriptor,
  exportWatchDescriptor,
  loadWatchDescriptors,
  parseWatchKey,
  refreshWatchDescriptor,
  saveWatchDescriptors,
  scanWatchDescriptor,
  usedWatchAddresses,
  watchAddressApiPath,
  type WatchDescriptor,
  type WatchRefreshProgress,
  type WatchScanProgress,
  type WatchScriptType,
} from "../lib/watchWallet";

const inputStyle: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  background: "var(--surface-2)",
  color: "var(--text)",
  padding: "9px 10px",
  font: "inherit",
};

function shortKey(key: string): string {
  return `${key.slice(0, 4)}…${key.slice(-8)}`;
}

function chainLabel(chain: 0 | 1): string {
  return chain === 0 ? "Receive" : "Change";
}

export function WatchWallet() {
  const [descriptors, setDescriptors] = useState<WatchDescriptor[]>(() => loadWatchDescriptors());
  const descriptorsRef = useRef(descriptors);
  const watched = useWatchlist();

  const [keyInput, setKeyInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [scriptChoice, setScriptChoice] = useState<WatchScriptType | "">("");
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeIsError, setNoticeIsError] = useState(false);

  const [scanningId, setScanningId] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<WatchScanProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const detected = useMemo(() => {
    if (!keyInput.trim()) return null;
    try {
      return parseWatchKey(keyInput);
    } catch {
      return null;
    }
  }, [keyInput]);

  const canChooseScript = !detected || detected.format === "xpub" || detected.format === "tpub";
  const selectedScript: WatchScriptType = detected
    ? canChooseScript
      ? scriptChoice || detected.inferredScriptType
      : detected.inferredScriptType
    : scriptChoice || "p2pkh";

  useEffect(() => {
    descriptorsRef.current = descriptors;
  }, [descriptors]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  function persist(next: WatchDescriptor[]): boolean {
    if (!saveWatchDescriptors(next)) {
      setNotice("Browser storage is unavailable or full; the change was not saved.");
      setNoticeIsError(true);
      return false;
    }
    descriptorsRef.current = next;
    setDescriptors(next);
    return true;
  }

  function addDescriptor(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    setNotice(null);
    try {
      const parsed = parseWatchKey(keyInput);
      const scriptType =
        parsed.format === "xpub" || parsed.format === "tpub" ? selectedScript : parsed.inferredScriptType;
      const descriptor = createWatchDescriptor(parsed.key, labelInput, scriptType);
      if (descriptorsRef.current.some((entry) => entry.id === descriptor.id)) {
        setFormError("This extended public key, network, and script type are already in the wallet.");
        return;
      }
      if (!persist([descriptor, ...descriptorsRef.current])) return;
      setKeyInput("");
      setLabelInput("");
      setScriptChoice("");
      setNotice(`Added “${descriptor.label}”. Run a scan to discover addresses.`);
      setNoticeIsError(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    }
  }

  async function runScan(id: string, mode: "resume" | "refresh" | "restart") {
    if (abortRef.current) return;
    const descriptor = descriptorsRef.current.find((entry) => entry.id === id);
    if (!descriptor) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setScanningId(id);
    setScanProgress(null);
    setNotice(null);

    const fetchAddress = (address: string, signal?: AbortSignal) =>
      apiWithNetwork<AddressStats>(watchAddressApiPath(address, descriptor.network), descriptor.network, signal);

    try {
      if (mode === "refresh") {
        const result = await refreshWatchDescriptor(descriptor, {
          signal: controller.signal,
          fetcher: fetchAddress,
          onProgress: (progress: WatchRefreshProgress) =>
            setScanProgress({
              status: "scanning",
              chain: 0,
              index: 0,
              nextIndex: descriptor.scan.receive.nextIndex,
              unusedGap: descriptor.scan.receive.unusedGap,
              discovered: descriptor.addresses.length,
              used: usedWatchAddresses(descriptor).length,
              requests: progress.requests,
              message: progress.message,
            }),
        });
        if (result.status !== "complete") {
          setNotice(
            result.status === "cancelled"
              ? `Refresh cancelled for “${descriptor.label}”. Previous balances were kept.`
              : `Refresh failed for “${descriptor.label}”: ${
                  result.error ?? "request failed"
                }. Previous balances were kept.`,
          );
          setNoticeIsError(result.status !== "cancelled");
          return;
        }
        const next = descriptorsRef.current.map((entry) => (entry.id === id ? result.descriptor : entry));
        if (persist(next)) {
          setNotice(`Balances refreshed for “${result.descriptor.label}”.`);
          setNoticeIsError(false);
        }
        return;
      }

      const result = await scanWatchDescriptor(descriptor, {
        signal: controller.signal,
        restart: mode === "restart",
        fetcher: fetchAddress,
        onProgress: setScanProgress,
      });
      const next = descriptorsRef.current.map((entry) => (entry.id === id ? result.descriptor : entry));
      if (!persist(next)) return;
      setNoticeIsError(result.status === "error");

      if (result.status === "complete") {
        setNotice(`Scan complete for “${result.descriptor.label}”: gap limit reached on both chains.`);
      } else if (result.status === "limit") {
        setNotice(
          `Scan stopped at the hard limit of ${WATCH_MAX_ADDRESSES_PER_CHAIN} addresses per chain for “${result.descriptor.label}”. No further addresses will be queried until you restart.`,
        );
      } else if (result.status === "cancelled") {
        setNotice(`Scan cancelled for “${result.descriptor.label}”. Progress was saved; use Scan / resume to continue.`);
      } else {
        setNotice(
          `Scan stopped for “${result.descriptor.label}”: ${result.error ?? "request failed"}. Progress was saved; retry to resume.`,
        );
      }
    } catch (error) {
      setNotice(`Scan failed: ${error instanceof Error ? error.message : String(error)}`);
      setNoticeIsError(true);
    } finally {
      abortRef.current = null;
      setScanningId(null);
      setScanProgress(null);
    }
  }

  function stopScan() {
    abortRef.current?.abort();
  }

  function removeDescriptor(descriptor: WatchDescriptor) {
    if (!window.confirm(`Delete “${descriptor.label}” from this browser? This does not affect the wallet itself.`)) {
      return;
    }
    const next = descriptorsRef.current.filter((entry) => entry.id !== descriptor.id);
    if (persist(next)) {
      setNotice(`Deleted “${descriptor.label}”.`);
      setNoticeIsError(false);
    }
  }

  function renameDescriptor(descriptor: WatchDescriptor) {
    const nextLabel = window.prompt("New label for this watch-only wallet:", descriptor.label);
    if (nextLabel === null) return;
    const label = nextLabel.trim().slice(0, 120) || descriptor.label;
    const next = descriptorsRef.current.map((entry) =>
      entry.id === descriptor.id ? { ...entry, label, updatedAt: Date.now() } : entry,
    );
    if (persist(next)) {
      setNotice("Watch descriptor renamed.");
      setNoticeIsError(false);
    }
  }

  function downloadDescriptor(descriptor: WatchDescriptor) {
    const json = exportWatchDescriptor(descriptor.id);
    if (!json) {
      setNotice("Could not export this descriptor. Reload the page and try again.");
      return;
    }
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `watch-descriptor-${descriptor.id}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setNotice("Exported the public descriptor. It contains the extended public key, never a private key.");
  }

  function addUsedToWatchlist(descriptor: WatchDescriptor) {
    try {
      const used = usedWatchAddresses(descriptor);
      const result = addWatchAddresses(used, descriptor.network);
      const parts: string[] = [];
      if (result.added > 0) {
        parts.push(
          `Added ${result.added} used address${result.added === 1 ? "" : "es"} to the ${descriptor.network} watchlist.`,
        );
      } else {
        parts.push(
          `All used addresses from this descriptor are already watched on ${descriptor.network}.`,
        );
      }
      if (result.truncated > 0) {
        parts.push(
          `${result.truncated} could not be added because the watchlist limit is 1,000 entries. Export or remove entries first.`,
        );
      }
      if (result.invalid > 0) parts.push(`${result.invalid} invalid address${result.invalid === 1 ? " was" : "es were"} skipped.`);
      setNotice(parts.join(" "));
      setNoticeIsError(result.truncated > 0 || result.invalid > 0);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not update the watchlist.");
      setNoticeIsError(true);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Watch-only wallet</h1>
          <p>
            Derive receive and change addresses locally from an account-level extended public key, then
            discover balances with a {WATCH_GAP_LIMIT}-address gap limit. No private key or signing is
            involved.
          </p>
        </div>
        <Badge tone="blue">local derivation</Badge>
      </div>

      <div className="notice blue" role="note">
        <strong>Privacy:</strong> the extended public key stays in this browser's localStorage. Scans send
        only derived addresses to the existing explorer API, but this server and its upstream Esplora
        provider can observe that those addresses belong to one wallet. Treat the extended public key as
        sensitive even though it cannot spend funds.
      </div>

      {notice ? (
        <div className={`notice ${noticeIsError ? "amber" : "green"}`} role="status" aria-live="polite">
          {notice}
        </div>
      ) : null}

      <Panel title="Add extended public key">
        <form onSubmit={addDescriptor}>
          <div className="panel-pad">
            <div className="notice blue" style={{ margin: "0 0 14px" }}>
              Accepted: xpub, ypub, zpub (mainnet) and tpub, upub, vpub (testnet), at account depth 3.
              Private keys (xprv/yprv/zprv/tprv/uprv/vprv) are rejected. xpub/tpub default to P2PKH;
              choose P2SH-P2WPKH or P2WPKH if that is how the account was used.
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
                gap: 12,
              }}
            >
              <div>
                <label htmlFor="watch-label" style={{ display: "block", marginBottom: 6, fontSize: 12 }}>
                  Label
                </label>
                <input
                  id="watch-label"
                  style={inputStyle}
                  value={labelInput}
                  maxLength={120}
                  onChange={(event) => setLabelInput(event.target.value)}
                  placeholder="e.g. Cold storage account 0"
                />
              </div>
              <div>
                <label htmlFor="watch-script" style={{ display: "block", marginBottom: 6, fontSize: 12 }}>
                  Script type
                </label>
                <select
                  id="watch-script"
                  style={inputStyle}
                  value={selectedScript}
                  disabled={!canChooseScript}
                  onChange={(event) => setScriptChoice(event.target.value as WatchScriptType)}
                  aria-describedby="watch-script-help"
                >
                  <option value="p2pkh">{WATCH_SCRIPT_LABELS.p2pkh}</option>
                  <option value="p2sh-p2wpkh">{WATCH_SCRIPT_LABELS["p2sh-p2wpkh"]}</option>
                  <option value="p2wpkh">{WATCH_SCRIPT_LABELS.p2wpkh}</option>
                </select>
                <div id="watch-script-help" style={{ color: "var(--muted)", fontSize: 11, marginTop: 5 }}>
                  {canChooseScript ? "Selectable for xpub/tpub." : "Fixed by the y/z/u/v version byte."}
                </div>
              </div>
              <div style={{ gridColumn: "1 / -1" }}>
                <label htmlFor="watch-key" style={{ display: "block", marginBottom: 6, fontSize: 12 }}>
                  Account-level extended public key
                </label>
                <textarea
                  id="watch-key"
                  style={{ ...inputStyle, minHeight: 68, resize: "vertical", fontFamily: "var(--mono)", fontSize: 12 }}
                  value={keyInput}
                  onChange={(event) => setKeyInput(event.target.value)}
                  placeholder="zpub… / xpub… / tpub…"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  aria-describedby="watch-key-help"
                />
                <div id="watch-key-help" style={{ color: "var(--muted)", fontSize: 11, marginTop: 5 }}>
                  {detected ? (
                    <span role="status">
                      Detected {detected.format} · {detected.network} · {WATCH_SCRIPT_LABELS[detected.inferredScriptType]}
                    </span>
                  ) : (
                    "The key is parsed and used only in this browser. It is never added to a URL or request."
                  )}
                </div>
              </div>
            </div>
            {formError ? (
              <div className="state error" role="alert" style={{ padding: "12px 0 0", textAlign: "left" }}>
                {formError}
              </div>
            ) : null}
            <div className="btn-row" style={{ marginTop: 14 }}>
              <button className="btn primary" type="submit">
                Add watch-only wallet
              </button>
            </div>
          </div>
        </form>
      </Panel>

      <div style={{ height: 14 }} />

      {descriptors.length === 0 ? (
        <Panel title="Saved watch descriptors">
          <div className="state">No watch-only wallets yet. Add an account-level public key above.</div>
        </Panel>
      ) : null}

      {descriptors.map((descriptor) => {
        const totals = aggregateWatchBalances(descriptor);
        const allComplete =
          (descriptor.scan.receive.complete || descriptor.scan.receive.limitReached) &&
          (descriptor.scan.change.complete || descriptor.scan.change.limitReached);
        const scanning = scanningId === descriptor.id;
        const usedAddresses = usedWatchAddresses(descriptor);
        const watchedForNetwork = new Set(
          watched
            .filter((entry) => entry.network === undefined || entry.network === descriptor.network)
            .map((entry) => entry.address),
        );
        const watchedCount = usedAddresses.filter((address) => watchedForNetwork.has(address)).length;
        const addresses = [...descriptor.addresses].sort((a, b) => a.chain - b.chain || a.index - b.index);

        return (
          <section className="panel" key={descriptor.id} style={{ marginBottom: 14 }}>
            <div className="panel-head" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
              <div style={{ minWidth: 0 }}>
                <h2>
                  {descriptor.label} <Badge tone="blue">{descriptor.network}</Badge>
                  <span style={{ marginLeft: 6 }}>
                    <Badge>{WATCH_SCRIPT_LABELS[descriptor.scriptType]}</Badge>
                  </span>
                </h2>
                <div className="row-sub mono" style={{ marginTop: 5 }}>
                  {shortKey(descriptor.extendedPublicKey)} · receive {descriptor.scan.receive.nextIndex}/ 
                  {WATCH_MAX_ADDRESSES_PER_CHAIN} · change {descriptor.scan.change.nextIndex}/ 
                  {WATCH_MAX_ADDRESSES_PER_CHAIN}
                </div>
              </div>
              <div className="btn-row" style={{ flexWrap: "wrap", justifyContent: "flex-end" }}>
                {scanning ? (
                  <button className="btn" type="button" onClick={stopScan}>
                    Cancel scan
                  </button>
                ) : (
                  <>
                    <button
                      className="btn primary"
                      type="button"
                      disabled={scanningId !== null}
                      onClick={() => void runScan(descriptor.id, allComplete ? "refresh" : "resume")}
                    >
                      {allComplete ? "Refresh balances" : "Scan / resume"}
                    </button>
                    {!allComplete && descriptor.addresses.length > 0 ? (
                      <button
                        className="btn"
                        type="button"
                        disabled={scanningId !== null}
                        onClick={() => void runScan(descriptor.id, "restart")}
                        title="Restart both chains from index 0"
                      >
                        Restart
                      </button>
                    ) : null}
                  </>
                )}
                <button
                  className="btn"
                  type="button"
                  disabled={scanning || scanningId !== null}
                  onClick={() => addUsedToWatchlist(descriptor)}
                >
                  Add used to watchlist{usedAddresses.length ? ` (${usedAddresses.length})` : ""}
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={scanning}
                  onClick={() => renameDescriptor(descriptor)}
                >
                  Rename
                </button>
                <button className="btn" type="button" disabled={scanning} onClick={() => downloadDescriptor(descriptor)}>
                  Export
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={scanning}
                  onClick={() => removeDescriptor(descriptor)}
                >
                  Delete
                </button>
              </div>
            </div>

            {scanning && scanProgress ? (
              <div className="notice blue" role="status" aria-live="polite" style={{ marginBottom: 0 }}>
                <div>{scanProgress.message}</div>
                <progress aria-label="Address scan in progress" style={{ width: "100%", marginTop: 8 }} />
                <div style={{ marginTop: 5, fontSize: 11 }}>
                  {fmtNum(scanProgress.discovered)} addresses stored · {fmtNum(scanProgress.used)} used ·{" "}
                  {fmtNum(scanProgress.requests)} requests · resume index receive {descriptor.scan.receive.nextIndex}, change{" "}
                  {descriptor.scan.change.nextIndex}
                </div>
              </div>
            ) : null}

            <div className="panel-pad">
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                  gap: 12,
                  marginBottom: 14,
                }}
              >
                <div className="kpi">
                  <label>Total balance</label>
                  <div className="value">{fmtBtc(totals.confirmed + totals.pending)}</div>
                  <div className="sub">confirmed + pending</div>
                </div>
                <div className="kpi">
                  <label>Confirmed</label>
                  <div className="value">{fmtBtc(totals.confirmed)}</div>
                  <div className="sub">{fmtNum(totals.used)} used addresses</div>
                </div>
                <div className="kpi">
                  <label>Pending</label>
                  <div className="value" style={{ color: totals.pending ? "var(--amber)" : undefined }}>
                    {fmtBtc(totals.pending)}
                  </div>
                  <div className="sub">mempool balance</div>
                </div>
                <div className="kpi">
                  <label>Discovered</label>
                  <div className="value">{fmtNum(totals.addresses)}</div>
                  <div className="sub">
                    {fmtNum(totals.used)} used · {fmtNum(watchedCount)} on watchlist
                  </div>
                </div>
              </div>
              <div style={{ color: "var(--muted)", fontSize: 12 }}>
                {descriptor.scan.receive.complete ? "Receive gap complete" : "Receive in progress"} ·{" "}
                {descriptor.scan.change.complete ? "change gap complete" : "change in progress"}
                {descriptor.scan.receive.limitReached || descriptor.scan.change.limitReached
                  ? ` · hard limit ${WATCH_MAX_ADDRESSES_PER_CHAIN}/chain reached`
                  : ""}
              </div>
            </div>

            {addresses.length === 0 ? (
              <div className="state">No addresses scanned yet. Start a scan to discover this account.</div>
            ) : (
              <div className="table-wrap" style={{ maxHeight: 520, overflow: "auto" }}>
                <table className="data">
                  <caption style={{ textAlign: "left", padding: "10px 12px", color: "var(--muted)", fontSize: 12 }}>
                    Locally derived addresses for {descriptor.label}. Used means chain_stats.tx_count +
                    mempool_stats.tx_count is greater than zero.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Chain</th>
                      <th scope="col">Index</th>
                      <th scope="col">Address</th>
                      <th scope="col">Status</th>
                      <th scope="col">Confirmed</th>
                      <th scope="col">Pending</th>
                      <th scope="col">Transactions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {addresses.map((entry) => (
                      <tr key={`${entry.chain}:${entry.index}`}>
                        <td>{chainLabel(entry.chain)}</td>
                        <td className="mono">{entry.index}</td>
                        <td>
                          <Link className="hash" to={`/address/${encodeURIComponent(entry.address)}`}>
                            {entry.address}
                          </Link>
                        </td>
                        <td>
                          {entry.used ? <Badge tone="amber">used</Badge> : <Badge tone="green">unused</Badge>}
                        </td>
                        <td className="mono">{fmtBtc(entry.confirmed)}</td>
                        <td className="mono" style={{ color: entry.pending ? "var(--amber)" : undefined }}>
                          {fmtBtc(entry.pending)}
                        </td>
                        <td>
                          {fmtNum(entry.confirmedTxCount)} confirmed
                          {entry.pendingTxCount ? ` + ${fmtNum(entry.pendingTxCount)} pending` : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}

      <div style={{ color: "var(--muted)", fontSize: 12, lineHeight: 1.6 }}>
        Derivation paths are account/0/i (receive) and account/1/i (change), using the key's depth-3
        account node. Scans stop after {WATCH_GAP_LIMIT} consecutive unused addresses per chain, never query
        more than {WATCH_MAX_ADDRESSES_PER_CHAIN} addresses per chain, and save a resume point after each
        successful address. Export files contain public metadata only.
      </div>
    </>
  );
}