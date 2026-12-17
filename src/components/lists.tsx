import { fmtBtcShort, fmtBytes, fmtNum, fmtVsize, satVb, shortHash, timeAgo } from "../lib/format";
import { Link } from "../lib/router";
import type { Block, RecentTx, Tx } from "../lib/types";
import { Badge } from "./ui";

export function BlockRow({ block }: { block: Block }) {
  return (
    <div className="row">
      <div className="row-icon">BLK</div>
      <div className="row-main">
        <div className="row-title">
          <Link to={`/block/${block.height}`}>#{fmtNum(block.height)}</Link>
          <Badge>{fmtNum(block.tx_count)} txs</Badge>
        </div>
        <div className="row-sub">
          {timeAgo(block.timestamp)} · {fmtBytes(block.size)} · {fmtNum(block.weight)} WU
        </div>
      </div>
      <div className="row-meta">
        <Link className="hash dim" to={`/block/${block.id}`} title={block.id}>
          {shortHash(block.id, 6, 5)}
        </Link>
      </div>
    </div>
  );
}

export function TxRow({ tx, showBlock = false }: { tx: Tx; showBlock?: boolean }) {
  const out = tx.vout.reduce((s, v) => s + v.value, 0);
  return (
    <div className="row">
      <div className="row-icon">TX</div>
      <div className="row-main">
        <div className="row-title">
          <Link className="hash" to={`/tx/${tx.txid}`} title={tx.txid}>
            {shortHash(tx.txid, 10, 8)}
          </Link>
          {!tx.status.confirmed ? <Badge tone="amber">mempool</Badge> : null}
          {showBlock && tx.status.block_height ? (
            <Badge tone="blue">#{fmtNum(tx.status.block_height)}</Badge>
          ) : null}
        </div>
        <div className="row-sub">
          {timeAgo(tx.status.block_time)} · {fmtNum(tx.vin.length)} in / {fmtNum(tx.vout.length)} out ·{" "}
          {tx.fee !== undefined ? `${fmtNum(tx.fee)} sat fee` : ""}
        </div>
      </div>
      <div className="row-meta">
        <div>{fmtBtcShort(out)}</div>
        <div>{satVb(tx.fee, Math.ceil(tx.weight / 4))}</div>
      </div>
    </div>
  );
}

export function RecentTxRow({ tx, onExplain }: { tx: RecentTx; onExplain?: (txid: string) => void }) {
  return (
    <div className="row">
      <div className="row-icon">TX</div>
      <div className="row-main">
        <div className="row-title">
          <Link className="hash" to={`/tx/${tx.txid}`} title={tx.txid}>
            {shortHash(tx.txid, 10, 8)}
          </Link>
          <Badge tone="amber">mempool</Badge>
        </div>
        <div className="row-sub">
          {fmtVsize(tx.vsize)} · {fmtNum(tx.fee)} sat fee
        </div>
      </div>
      <div className="row-meta">
        <div>{fmtBtcShort(tx.value)}</div>
        <div>{satVb(tx.fee, tx.vsize)}</div>
      </div>
      {onExplain ? (
        <button className="row-action" onClick={() => onExplain(tx.txid)} title="Explain with Savant">
          Explain
        </button>
      ) : null}
    </div>
  );
}
