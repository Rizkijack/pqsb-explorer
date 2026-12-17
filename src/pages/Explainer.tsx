import { useState } from "react";
import { Badge, Crumb, Panel } from "../components/ui";
import { fmtNum } from "../lib/format";
import {
  adversaryTryProbability,
  expectedAdversaryTries,
  expectedOwnerTries,
  ownerTryProbability,
  runAdversary,
  runOwner,
  selectionFactor,
  type ToyParams,
  type ToyRun,
} from "../lib/pqsbToy";
import { Link } from "../lib/router";

const GATE_OPTIONS = [1, 2, 3, 4];
const POOL_OPTIONS = [12, 24, 36, 48];
const DOORWAY_OPTIONS = [
  { value: 4, label: "4 (a signature fits 1 in 16)" },
  { value: 6, label: "6 (1 in 64)" },
  { value: 8, label: "8 (1 in 256)" },
];

const sameParams = (a: ToyParams, b: ToyParams) =>
  a.gates === b.gates && a.pool === b.pool && a.doorway === b.doorway;

export function Explainer() {
  return (
    <>
      <Crumb items={[{ label: "PQSB", to: "/pqsb" }, { label: "How a lock holds" }]} />
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            How a PQSB lock holds <Badge tone="purple">interactive</Badge>
          </h1>
          <p>
            A rebuilt, hands-on model of the mechanism behind Practical Quantum Safe Bitcoin: a pool of secrets, a row
            of gates, and the asymmetry between the owner's search and an adversary's. The design and wording here are
            ours; the real numbers come from the PQSB paper and repository.
          </p>
        </div>
      </div>

      <div className="prose" style={{ maxWidth: 820 }}>
        <h2 className="chapter">
          <span className="chapter-num">01</span> The pool
        </h2>
        <p>
          A PQSB lock begins as a list. Each entry is a secret number; its hash goes into the locking script before any
          coin arrives. The chain only ever sees commitments. The owner keeps the secrets, and one spend will open a
          few of them, never more.
        </p>
        <div className="tray" aria-label="pool of commitments">
          {Array.from({ length: 36 }, (_, i) => (
            <span key={i} className={`secret${i < 4 ? " seen" : ""}`} title={`commitment ${i + 1}`} />
          ))}
        </div>
        <p className="fine">36 commitments. A spend reveals a handful (highlighted); the rest stay closed.</p>

        <h2 className="chapter">
          <span className="chapter-num">02</span> The gates
        </h2>
        <p>
          A spend has to pass <em>h</em> gates. At each gate the transaction itself produces two digests, X and Y. The
          spender supplies one secret, one short signature and two public keys. Script checks that the secret matches
          its commitment, that the signature is short enough for the gate's doorway, and that it verifies under key A
          for X and key B for Y. The secret fixes the only key pair that can do this, so each secret gives exactly one
          candidate signature per gate. When none of the pool's secrets fits the doorway, the owner changes the nonce,
          the digests change, and every candidate signature is new.
        </p>
        <div className="gate-strip">
          {[0, 1, 2].map((g) => (
            <div className="gate" key={g}>
              <div className="gate-title">Gate {g + 1}</div>
              <div className="gate-hashes mono">
                X{g + 1} · Y{g + 1}
              </div>
              <div className="doorway" style={{ width: `${100 - g * 18}%` }} title="the doorway: a length limit" />
              <div className="fine">doorway {g === 0 ? "narrow" : g === 1 ? "medium" : "wide"}</div>
              <div>
                <span className="lamp on" />
                <span className="lamp" />
                <span className="lamp" />
              </div>
            </div>
          ))}
        </div>
        <p className="fine">
          Three gates. Each doorway admits only signatures below a byte length; the lamps show which gates a candidate
          passed.
        </p>

        <h2 className="chapter">
          <span className="chapter-num">03</span> The race
        </h2>
        <p>
          A spend reveals one secret per gate and nothing else. That asymmetry is the whole argument: the owner
          searches with the full pool, the adversary searches with the few it has seen. Change the controls and watch
          the two searches pull apart.
        </p>
      </div>

      <Lab />

      <div className="prose" style={{ maxWidth: 820, marginTop: 22 }}>
        <h2 className="chapter">
          <span className="chapter-num">04</span> From this toy to the real lock
        </h2>
        <p>
          The toy keeps the shape of the problem and throws away the cryptography. Here is what a real SegWit PQSB lock
          (the 113-commitment tags lock of the PQSB repository) puts in the same slots:
        </p>
      </div>

      <Panel title="Toy vs real">
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Slot</th>
                <th>This toy</th>
                <th>A real SegWit PQSB lock</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Pool</td>
                <td>12 to 48 secrets</td>
                <td>113 commitments, 88 secrets in the interactive example</td>
              </tr>
              <tr>
                <td>Gates</td>
                <td>1 to 4</td>
                <td>8 positions, bound by 3 tags</td>
              </tr>
              <tr>
                <td>Transaction hashes</td>
                <td>one pair per gate</td>
                <td>11 digests for 8 positions</td>
              </tr>
              <tr>
                <td>Chance a signature fits</td>
                <td>1/16, 1/64, 1/256</td>
                <td>≈1/128 at a 59-byte limit, ≈1/32,768 at 58</td>
              </tr>
              <tr>
                <td>Owner's expected tries</td>
                <td>tens</td>
                <td>2^27.46 at the 80-bit level</td>
              </tr>
              <tr>
                <td>Adversary's try bound</td>
                <td>thousands</td>
                <td>2^-80.00 per try at the 80-bit level</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="panel-pad fine">
          Real figures: PQSB repository (docs/tags.md, docs/security.md) and the paper, December 2026. A level is a
          per-try classical bound for an adversary that already holds the openings of one spend, in flight only; unspent
          coins have about 150-bit security; a quantum attacker faces Grover's search; the scripts are unaudited
          research. <Link to="/pqsb">The PQSB hub</Link> has the level tables and the caveats.
        </div>
      </Panel>
    </>
  );
}

function Lab() {
  const [gates, setGates] = useState(2);
  const [pool, setPool] = useState(24);
  const [doorway, setDoorway] = useState(4);
  const params: ToyParams = { gates, pool, doorway };

  const [owner, setOwner] = useState<{ p: ToyParams; run: ToyRun } | null>(null);
  const [adv, setAdv] = useState<{ p: ToyParams; run: ToyRun } | null>(null);

  const ownerRun = owner && sameParams(owner.p, params) ? owner.run : null;
  const advRun = adv && sameParams(adv.p, params) ? adv.run : null;

  const ownerExp = expectedOwnerTries(params);
  const advExp = expectedAdversaryTries(params);
  const factor = selectionFactor(params);

  return (
    <Panel title="The race: owner vs adversary">
      <div className="lab-controls">
        <label>
          Gates
          <select value={gates} onChange={(e) => setGates(Number(e.target.value))}>
            {GATE_OPTIONS.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>
        <label>
          Secrets in the pool
          <select value={pool} onChange={(e) => setPool(Number(e.target.value))}>
            {POOL_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          Doorway
          <select value={doorway} onChange={(e) => setDoorway(Number(e.target.value))}>
            {DOORWAY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="race">
        <div className="race-card">
          <h3>You, the owner</h3>
          <div className="race-sub">You hold all {pool} secrets and may try a different one at every gate.</div>
          <div className="race-num">
            {ownerRun ? (ownerRun.success ? `${fmtNum(ownerRun.tries)} tries` : `gave up after ${fmtNum(ownerRun.tries)}`) : `≈ ${fmtNum(ownerExp, ownerExp < 10 ? 1 : 0)} tries expected`}
          </div>
          <div className="lamps">
            {(ownerRun?.lamps ?? Array(gates).fill(false)).map((on, i) => (
              <span key={i} className={`lamp${on ? " on" : ""}`} />
            ))}
          </div>
          <div className="race-sub">
            one try passes with probability {ownerTryProbability(params).toExponential(2)}
          </div>
          <button className="btn primary" style={{ marginTop: 10 }} onClick={() => setOwner({ p: params, run: runOwner(params, 200_000) })}>
            Run the owner's search
          </button>
        </div>

        <div className="race-card">
          <h3>The adversary</h3>
          <div className="race-sub">
            It saw one spend: {gates} secret{gates === 1 ? "" : "s"}, one per gate, and no more.
          </div>
          <div className="race-num">
            {advRun
              ? advRun.success
                ? `${fmtNum(advRun.tries)} tries`
                : `no luck in ${fmtNum(advRun.tries)}`
              : `≈ 2^${Math.log2(advExp).toFixed(1)} tries expected`}
          </div>
          <div className="lamps">
            {(advRun?.lamps ?? Array(gates).fill(false)).map((on, i) => (
              <span key={i} className={`lamp${on ? " on" : ""}`} />
            ))}
          </div>
          <div className="race-sub">
            one try passes with probability {adversaryTryProbability(params).toExponential(2)}
          </div>
          <button className="btn" style={{ marginTop: 10 }} onClick={() => setAdv({ p: params, run: runAdversary(params, 2_000_000) })}>
            Run the adversary's search
          </button>
        </div>
      </div>

      <div className="verdict">
        Per try, your search is <strong>2^{Math.log2(factor).toFixed(1)}</strong> easier than the adversary's (
        {fmtNum(factor, 0)}×). Tighten the doorway or add a gate and the adversary's number explodes while yours barely
        moves: it multiplies by <span className="mono">p</span> per gate, you multiply by{" "}
        <span className="mono">1-(1-p)^(pool-g)</span>.
      </div>
    </Panel>
  );
}
