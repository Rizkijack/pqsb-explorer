import { useState } from "react";
import { PqsbStateBadges } from "../components/PqsbStateBadges";
import { Badge, Panel, Spinner } from "../components/ui";
import { fmtDate, fmtNum, shortHash } from "../lib/format";
import { Link } from "../lib/router";
import type {
  PqsbRegistryRow,
  PqsbReviewConfig,
  PqsbReviewDetail,
  PqsbReviewQueue,
  PqsbReviewStatus,
  PqsbVerification,
} from "../lib/types";
import { useApi } from "../lib/useApi";

const ADMIN_HEADER = "x-pqsb-admin-token";
const FILTERS: { id: string; label: string }[] = [
  { id: "active", label: "Active queue" },
  { id: "candidate", label: "Candidates" },
  { id: "under_review", label: "Under review" },
  { id: "false_positive", label: "False positives" },
  { id: "paper_verified", label: "Paper verified" },
  { id: "externally_verified", label: "Externally verified" },
  { id: "all", label: "All rows (audit)" },
];

async function adminPost<T>(path: string, token: string, body: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      [ADMIN_HEADER]: token,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const record = data && typeof data === "object" ? (data as { error?: unknown; detail?: unknown }) : null;
    const error = record?.error ? String(record.error) : res.statusText || `HTTP ${res.status}`;
    const detail = record?.detail ? ` — ${String(record.detail)}` : "";
    throw new Error(`${error}${detail}`);
  }
  return data as T;
}

function nonceLabel(value: number | null | undefined): string {
  if (value === 1) return "observed";
  if (value === 0) return "not observed";
  return "not recorded";
}

function jsonText(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text: string;
  try {
    text = JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  return text.length > 8_000 ? `${text.slice(0, 8_000)}\n… truncated` : text;
}

function VerificationHistory({ items }: { items: PqsbVerification[] }) {
  if (!items.length) {
    return <div className="review-empty-inline">No external verification attempts recorded for this transaction.</div>;
  }
  return (
    <div className="review-history">
      {items.map((item) => (
        <div className="review-history-item" key={item.id}>
          <div className="review-history-head">
            <Badge tone={item.status === "verified" ? "green" : item.status === "not_verified" ? "amber" : "red"}>
              {item.status.replace("_", " ")}
            </Badge>
            <span>{item.method}</span>
            {item.verifier_version ? <span className="mono">v{item.verifier_version}</span> : null}
            <span>{fmtDate(item.created_at)}</span>
          </div>
          {item.evidence !== null ? <pre className="review-json">{jsonText(item.evidence)}</pre> : null}
          {item.error !== null ? <pre className="review-json error">{jsonText(item.error)}</pre> : null}
        </div>
      ))}
    </div>
  );
}

function ReviewRow({
  row,
  expanded,
  detail,
  detailError,
  busy,
  verifierConfigured,
  onToggle,
  onReview,
  onVerify,
}: {
  row: PqsbRegistryRow;
  expanded: boolean;
  detail: PqsbReviewDetail | null;
  detailError: string | null;
  busy: string | null;
  verifierConfigured: boolean;
  onToggle: () => void;
  onReview: (status: PqsbReviewStatus) => void;
  onVerify: () => void;
}) {
  const rowBusy = busy?.startsWith(`${row.txid}:`) ?? false;
  const activeDetail = detail?.item.txid === row.txid ? detail : null;

  return (
    <article className="review-card">
      <div className="review-card-head">
        <div className="review-card-main">
          <div className="review-card-title">
            <Link className="hash" to={`/tx/${row.txid}`}>
              {shortHash(row.txid, 16, 12)}
            </Link>
            <PqsbStateBadges row={row} />
          </div>
          <div className="review-card-sub">
            {row.kind} · source {row.source}
            {row.block_height ? (
              <>
                {" "}· block <Link to={`/block/${row.block_height}`}>#{fmtNum(row.block_height)}</Link>
              </>
            ) : null}
            {row.level_hint ? ` · ${row.level_hint}` : ""}
            {row.verification_count ? ` · ${row.verification_count} verification attempt(s)` : ""}
          </div>
        </div>
        <div className="review-card-actions">
          <button className="btn" onClick={onToggle} aria-expanded={expanded}>
            {expanded ? "Hide audit" : "Evidence / audit"}
          </button>
        </div>
      </div>

      <div className="review-evidence-grid">
        <div>
          <span>script bytes</span>
          <b>{fmtNum(row.script_bytes)}</b>
        </div>
        <div>
          <span>opcodes</span>
          <b>{fmtNum(row.ops)}</b>
        </div>
        <div>
          <span>witness items</span>
          <b>{fmtNum(row.witness_items)}</b>
        </div>
        <div>
          <span>nonce output</span>
          <b>{nonceLabel(row.has_nonce_output)}</b>
        </div>
        <div>
          <span>registry</span>
          <b>{row.state.replace("_", " ")}</b>
        </div>
      </div>

      {row.note ? <div className="review-note">Registry note: {row.note}</div> : null}
      {row.review_note || row.reviewer || row.reviewed_at ? (
        <div className="review-note">
          Review: {row.review_note ?? "—"}
          {row.reviewer ? ` · ${row.reviewer}` : ""}
          {row.reviewed_at ? ` · ${fmtDate(row.reviewed_at)}` : ""}
        </div>
      ) : null}

      <div className="review-actions">
        {row.review_status !== "under_review" && row.review_status !== "false_positive" ? (
          <button className="btn" disabled={rowBusy} onClick={() => onReview("under_review")}>
            Mark under review
          </button>
        ) : null}
        {row.review_status !== "false_positive" ? (
          <button className="btn danger" disabled={rowBusy} onClick={() => onReview("false_positive")}>
            Mark false positive
          </button>
        ) : null}
        {row.review_status !== "candidate" ? (
          <button className="btn" disabled={rowBusy} onClick={() => onReview("candidate")}>
            Restore candidate
          </button>
        ) : null}
        <button
          className="btn primary"
          disabled={rowBusy || !verifierConfigured}
          onClick={onVerify}
          title={verifierConfigured ? "Ask the configured qsb2 sidecar" : "Set QSB_VERIFIER_URL on the Worker"}
        >
          {verifierConfigured ? "Verify with qsb2" : "qsb2 not configured"}
        </button>
        {rowBusy ? <Spinner /> : null}
      </div>

      {expanded ? (
        <div className="review-audit">
          <h3>Verification history</h3>
          {!activeDetail ? (
            detailError ? (
              <div className="state error">Could not load audit history: {detailError}</div>
            ) : (
              <div className="state">
                <Spinner /> <span style={{ marginLeft: 8 }}>Loading audit history…</span>
              </div>
            )
          ) : (
            <VerificationHistory items={activeDetail.verifications} />
          )}
        </div>
      ) : null}
    </article>
  );
}

export function PqsbReview() {
  const [token, setToken] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [note, setNote] = useState("");
  const [filter, setFilter] = useState("candidate");
  const [tick, setTick] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [detailTick, setDetailTick] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const { data: config } = useApi<PqsbReviewConfig>("/pqsb/review/config");
  const { data: queue, error, loading } = useApi<PqsbReviewQueue>(
    `/pqsb/review?status=${encodeURIComponent(filter)}`,
    tick,
  );
  const { data: detail, error: detailError } = useApi<PqsbReviewDetail>(
    expanded ? `/pqsb/review/${expanded}` : null,
    detailTick,
  );
  const rows = queue?.items ?? [];

  async function mutate(row: PqsbRegistryRow, status: PqsbReviewStatus) {
    if (!token) {
      setActionError("Enter the PQSB admin token first. It is kept in memory only.");
      return;
    }
    setBusy(`${row.txid}:${status}`);
    setActionError(null);
    setActionMessage(null);
    try {
      await adminPost<{ item: PqsbRegistryRow }>("/pqsb/admin/review", token, {
        txid: row.txid,
        status,
        reviewer: reviewer.trim() || null,
        note: note.trim() || null,
      });
      setActionMessage(`Review status updated to ${status.replace("_", " ")} for ${shortHash(row.txid, 10, 8)}.`);
      setTick((value) => value + 1);
      if (expanded === row.txid) setDetailTick((value) => value + 1);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function verify(row: PqsbRegistryRow) {
    if (!token) {
      setActionError("Enter the PQSB admin token first. It is kept in memory only.");
      return;
    }
    setBusy(`${row.txid}:verify`);
    setActionError(null);
    setActionMessage(null);
    try {
      const result = await adminPost<{ externalVerified: boolean }>("/pqsb/admin/verify", token, {
        txid: row.txid,
      });
      setActionMessage(
        result.externalVerified
          ? `qsb2 verified ${shortHash(row.txid, 10, 8)}.`
          : "qsb2 completed but did not mark this transaction externally verified; the heuristic state is unchanged.",
      );
      setTick((value) => value + 1);
      if (expanded === row.txid) setDetailTick((value) => value + 1);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      if (expanded === row.txid) setDetailTick((value) => value + 1);
    } finally {
      setBusy(null);
    }
  }

  function toggleDetails(txid: string) {
    setExpanded((current) => (current === txid ? null : txid));
    setDetailTick((value) => value + 1);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            PQSB review <Badge tone="purple">admin workflow</Badge>
          </h1>
          <p>
            Review heuristic candidates without erasing their audit trail. Paper verification, external qsb2
            verification and manual review are separate states. The registry is Bitcoin mainnet only.
          </p>
        </div>
        <Link className="btn" to="/pqsb">
          PQSB hub
        </Link>
      </div>

      <Panel title="Admin access" style={{ marginBottom: 12 }}>
        <div className="review-access">
          <div className="review-form-grid">
            <label>
              Admin token
              <input
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="PQSB_ADMIN_TOKEN"
                autoComplete="off"
                spellCheck={false}
                data-1p-ignore="true"
                data-lpignore="true"
              />
            </label>
            <label>
              Reviewer label (optional)
              <input
                type="text"
                value={reviewer}
                onChange={(event) => setReviewer(event.target.value)}
                placeholder="alice"
                maxLength={100}
                autoComplete="off"
              />
            </label>
          </div>
          <label className="review-note-field">
            Note for the next review action
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Why is this a false positive, or what should the next reviewer check?"
              maxLength={2000}
              rows={3}
            />
          </label>
          <div className="review-access-note">
            The token is sent only in the <span className="mono">{ADMIN_HEADER}</span> header for admin POSTs. It is
            never stored in localStorage, a cookie, the URL, or the bundle.
          </div>
          {config && !config.adminConfigured ? (
            <div className="notice amber">Server PQSB_ADMIN_TOKEN is not configured; admin mutations will return 503.</div>
          ) : null}
          {config && !config.verifier.configured ? (
            <div className="notice blue">
              Optional qsb2 sidecar is not configured{config.verifier.reason ? `: ${config.verifier.reason}` : ""}.
              Heuristic/paper states remain unchanged; no external verification is claimed.
            </div>
          ) : null}
        </div>
      </Panel>

      <Panel
        title="Candidate queue"
        action={
          <select
            className="review-filter"
            aria-label="Filter review queue"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          >
            {FILTERS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        }
      >
        {actionError ? <div className="notice amber">{actionError}</div> : null}
        {actionMessage ? <div className="notice green">{actionMessage}</div> : null}

        {loading && !queue ? (
          <div className="state">
            <Spinner /> <span style={{ marginLeft: 8 }}>Loading review queue…</span>
          </div>
        ) : error ? (
          <div className="state error">Could not load review queue: {error}</div>
        ) : rows.length === 0 ? (
          <div className="state">No registry rows match this filter.</div>
        ) : (
          <div className="review-list">
            {rows.map((row) => (
              <ReviewRow
                key={row.txid}
                row={row}
                expanded={expanded === row.txid}
                detail={detail}
                detailError={detailError}
                busy={busy}
                verifierConfigured={config?.verifier.configured ?? false}
                onToggle={() => toggleDetails(row.txid)}
                onReview={(status) => void mutate(row, status)}
                onVerify={() => void verify(row)}
              />
            ))}
          </div>
        )}
      </Panel>

      <div className="notice blue" style={{ marginTop: 12 }}>
        qsb2 verification runs in a separate configured sidecar, not inside this Worker. The Worker fetches the raw
        mainnet transaction and sends <span className="mono">{`{txid, network: "mainnet", rawHex}`}</span> to the
        configured endpoint. Only a valid response with <span className="mono">verified: true</span> creates the
        externally verified state.
      </div>
    </>
  );
}