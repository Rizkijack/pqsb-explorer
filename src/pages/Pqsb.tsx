import { useState } from "react";
import { PqsbStateBadges } from "../components/PqsbStateBadges";
import { SavantPanel } from "../components/SavantPanel";
import { Badge, Panel, StateView } from "../components/ui";
import { fmtNum, shortHash } from "../lib/format";
import { useNetwork } from "../lib/network";
import { LEGACY_LEVELS, LEVEL_CAVEATS, SEGWIT_LEVELS } from "../lib/pqsbData";
import { Link } from "../lib/router";
import type { PqsbRegistryRow, PqsbStats } from "../lib/types";
import { useApi } from "../lib/useApi";

export function Pqsb() {
  const { data: known } = useApi<{ items: PqsbRegistryRow[] }>("/pqsb/known");
  const { data: stats } = useApi<PqsbStats>("/pqsb/stats");
  const network = useNetwork();
  const [savantTxid, setSavantTxid] = useState<string | null>(null);

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            PQSB <Badge tone="purple">research</Badge>
          </h1>
          <p>
            Practical Quantum Safe Bitcoin: hash-based one-time signatures spent under Bitcoin's existing rules,
            from Espresso Systems (paper, December 2026).
          </p>
        </div>
      </div>

      {network !== "mainnet" ? (
        <div className="notice blue" style={{ margin: "0 0 12px" }}>
          You are browsing {network}. The PQSB registry and its verified spends are Bitcoin mainnet data; block and
          transaction pages on this network still work normally.
        </div>
      ) : null}

      <Panel title="What PQSB is">
        <div className="prose" style={{ padding: 16 }}>
          <p>
            Bitcoin authorizes spends with ECDSA, whose security rests on the hardness of discrete logarithms, the
            assumption Shor's algorithm breaks. PQSB replaces the signature that a quantum computer would break with a
            <em> search problem </em> that Script can check today: the owner commits to a list of secret scalars, and a
            spend reveals a few of them together with short ECDSA signatures that tie the transaction digests to those
            scalars. The signer grinds a nonce until the digests land near the opened scalars; a forger who saw a spend
            can only test the scalars it disclosed, while the signer tests against all of them.
          </p>
          <p>
            The result is a quantum-safe path that needs no soft fork. PQSB-legacy uses legacy Script and is nonstandard
            (it goes to a miner directly). PQSB-segwit fits standard P2WSH relay limits, so any node relays it. Both are
            experimental and unaudited.
          </p>
          <p>
            <Link to="/pqsb/explainer">Try the interactive explainer →</Link>
          </p>
        </div>
      </Panel>

      <h2 className="section-title" id="levels">
        Security levels
      </h2>
      <Panel title="PQSB-segwit · the tags lock (113 commitments, 8 positions, 3 pins)">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Level</th>
                <th>Positions</th>
                <th>Commitments</th>
                <th>Cap of arrangements</th>
                <th>Lengths of T</th>
                <th>Signer's tries</th>
              </tr>
            </thead>
            <tbody>
              {SEGWIT_LEVELS.map((l) => (
                <tr key={l.level}>
                  <td>{l.level}</td>
                  <td>{l.positions}</td>
                  <td>{l.commitments}</td>
                  <td>{l.cap}</td>
                  <td>{l.lengths}</td>
                  <td className="mono">{l.signerTries}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <div style={{ height: 12 }} />

      <Panel title="PQSB-legacy · four components, bare script">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Level</th>
                <th>D (byte limits)</th>
                <th>Signer's tries</th>
                <th>RTX 5090</th>
                <th>MacBook M3 GPU</th>
              </tr>
            </thead>
            <tbody>
              {LEGACY_LEVELS.map((l) => (
                <tr key={l.level}>
                  <td>{l.level}</td>
                  <td className="mono">{l.d}</td>
                  <td className="mono">{l.signerTries}</td>
                  <td>{l.rtx5090}</td>
                  <td>{l.m3Gpu}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <div style={{ height: 12 }} />

      <Panel title="What a level means (and does not)">
        <ul className="prose" style={{ padding: "14px 16px 14px 34px", margin: 0 }}>
          {LEVEL_CAVEATS.map((c, i) => (
            <li key={i} style={{ marginBottom: 8 }}>
              {c}
            </li>
          ))}
        </ul>
      </Panel>

      <h2 className="section-title" id="known">
        Known PQSB spends
      </h2>
      <Panel
        title="Registry"
        action={
          <span style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <Badge tone="green">{fmtNum(stats?.paperVerified ?? stats?.verified ?? 0)} paper verified</Badge>
            <Badge tone="blue">{fmtNum(stats?.externallyVerified ?? 0)} externally verified</Badge>
            <Badge tone="amber">{fmtNum(stats?.candidates ?? 0)} candidates</Badge>
            <Link className="btn" to="/pqsb/review">
              Review queue
            </Link>
            <Link className="btn" to="/pqsb/scanner">
              Scanner
            </Link>
          </span>
        }
      >
        <StateView loading={!known} error={null} empty={(known?.items.length ?? 0) === 0} emptyText="No rows yet.">
          <>
            {(known?.items ?? []).map((row) => (
              <div key={row.txid}>
                <div className="row">
                  <div className="row-icon">{row.kind === "legacy" ? "LGCY" : "SGW"}</div>
                  <div className="row-main">
                    <div className="row-title">
                      <Link className="hash" to={`/tx/${row.txid}`}>
                        {shortHash(row.txid, 14, 10)}
                      </Link>
                      <PqsbStateBadges row={row} />
                      {row.level_hint ? <Badge tone="blue">{row.level_hint}</Badge> : null}
                    </div>
                    <div className="row-sub">
                      {row.block_height ? (
                        <>
                          block{" "}
                          <Link to={`/block/${row.block_height}`}>#{fmtNum(row.block_height)}</Link> ·{" "}
                        </>
                      ) : null}
                      {row.review_status === "false_positive"
                          ? `false positive${row.reviewer ? ` · ${row.reviewer}` : ""}${row.review_note ? ` · ${row.review_note}` : ""}`
                          : row.note ?? `${row.kind} lock · source ${row.source}`}
                    </div>
                  </div>
                  <div className="row-meta">
                    {row.script_bytes ? `${fmtNum(row.script_bytes)} B` : ""}
                    <button
                      className="btn row-savant-btn"
                      onClick={() => setSavantTxid(savantTxid === row.txid ? null : row.txid)}
                      aria-expanded={savantTxid === row.txid}
                    >
                      {savantTxid === row.txid ? "Hide Savant" : "Savant"}
                    </button>
                  </div>
                </div>
                {savantTxid === row.txid ? (
                  <div className="savant-embed">
                    <SavantPanel
                      scope="pqsb"
                      subject={row.txid}
                      title={
                        row.review_status === "false_positive"
                          ? "Savant: false-positive review"
                          : row.external_verified
                            ? "Savant: externally verified spend"
                            : row.verified
                              ? "Savant: paper-verified spend"
                              : "Savant: PQSB candidate"
                      }
                      networkOverride="mainnet"
                    />
                  </div>
                ) : null}
              </div>
            ))}
          </>
        </StateView>
      </Panel>

      <h2 className="section-title">How this explorer detects PQSB</h2>
      <Panel title="Fingerprint, plus an optional verifier sidecar">
        <div className="prose" style={{ padding: 16 }}>
          <p>
            The official scanner (<span className="mono">qsb2 scan</span> in the PQSB repository) needs a Bitcoin Core
            node and the Rust consensus library. On the edge this explorer instead counts opcodes in scripts and
            matches the shapes a PQSB lock leaves: a 2,686-byte P2WSH witness script with dozens of OP_CHECKSIG
            blocks, OP_RIPEMD160 tag checks and OP_2DROP pool clearing for SegWit, or a 9,000+ byte bare script for
            legacy. A 32-byte OP_RETURN nonce output raises confidence. This Worker never executes qsb2.
          </p>
          <ul>
            <li>
              <strong>Paper verified</strong> rows are the transactions Espresso published in the paper; they are
              seeded in the registry, not detected, and this label does not imply an external verification.
            </li>
            <li>
              <strong>Externally verified</strong> rows came from the optional qsb2 sidecar returning a valid response
              with <span className="mono">verified: true</span> for that exact transaction.
            </li>
            <li>
              <strong>Candidate</strong> rows are heuristic hits from on-demand block scans or the cron scan. They can
              be false positives and are never called quantum-safe spends on heuristic evidence alone.
            </li>
            <li>
              <strong>Under review</strong> and <strong>false positive</strong> are manual review states. False
              positives stay auditable but are excluded from active candidate counts.
            </li>
          </ul>
          <p>
            <Link to="/pqsb/review">Open the review queue and verification audit history →</Link>
          </p>
        </div>
      </Panel>

      <div style={{ height: 12 }} />
      <Panel title="Sources">
        <div className="panel-pad" style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          <a href="https://github.com/EspressoSystems/PQSB" target="_blank" rel="noreferrer">
            Paper and code (GitHub)
          </a>
          <a href="https://quantum.espressosys.com/bitcoin/pqsb/how-it-works" target="_blank" rel="noreferrer">
            Interactive walkthrough
          </a>
          <Link to="/api-docs">Explorer API</Link>
        </div>
      </Panel>
    </>
  );
}
