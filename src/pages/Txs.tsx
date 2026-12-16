import { RecentTxRow } from "../components/lists";
import { Panel, StateView } from "../components/ui";
import { fmtNum } from "../lib/format";
import { Link } from "../lib/router";
import type { Fees, MempoolInfo, RecentTx } from "../lib/types";
import { useApi } from "../lib/useApi";

export function Txs() {
  const { data: recent, loading, error } = useApi<RecentTx[]>("/recent");
  const { data: mem } = useApi<MempoolInfo>("/mempool");
  const { data: fees } = useApi<Fees>("/mempool/fees");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Transactions</h1>
          <p>
            The newest transactions seen by the node behind our Esplora provider. Open one for its inputs, outputs,
            fee, raw hex and PQSB fingerprint.
          </p>
        </div>
      </div>

      <div className="stat-strip" style={{ gridTemplateColumns: "repeat(3, minmax(0,1fr))" }}>
        <div className="stat">
          <label>Mempool transactions</label>
          <div className="value">{mem ? fmtNum(mem.count) : "…"}</div>
          <div className="sub">{mem ? `${(mem.vsize / 1e6).toFixed(1)} MvB` : " "}</div>
        </div>
        <div className="stat">
          <label>Fastest fee</label>
          <div className="value">{fees ? `${fees.fastestFee} sat/vB` : "…"}</div>
          <div className="sub">{fees ? `half hour ${fees.halfHourFee} sat/vB` : " "}</div>
        </div>
        <div className="stat">
          <label>Mempool fees</label>
          <div className="value">{mem ? `${(mem.total_fee / 1e8).toFixed(3)} BTC` : "…"}</div>
          <div className="sub">waiting to be mined</div>
        </div>
      </div>

      <StateView loading={loading && !recent} error={error}>
        <Panel title="Latest transactions" action={<Link to="/mempool">Mempool view →</Link>}>
          {(recent ?? []).map((tx) => (
            <RecentTxRow key={tx.txid} tx={tx} />
          ))}
          {recent && recent.length === 0 ? <div className="state">No recent transactions.</div> : null}
        </Panel>
      </StateView>
    </>
  );
}
