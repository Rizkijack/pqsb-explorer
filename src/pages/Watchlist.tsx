import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Badge, Panel } from "../components/ui";
import { api } from "../lib/api";
import { fmtBtc } from "../lib/format";
import { networkLabel, useNetwork } from "../lib/network";
import { Link } from "../lib/router";
import type { AddressStats } from "../lib/types";
import {
  WATCHLIST_LIMITS,
  getWatchlist,
  removeWatchEntry,
  saveWatchlist,
  updateWatchEntry,
  useWatchlist,
  watchAddressPath,
  watchKey,
  type Watched,
  type WatchNetwork,
} from "../lib/watchlist";
import { downloadWatchlistJson } from "../lib/download";
import {
  SHARE_PRIVACY_WARNING,
  WATCHLIST_JSON_MAX_BYTES,
  buildWatchlistShareUrl,
  decodeWatchlistFragment,
  importWatchlistJson,
  serializeWatchlist,
  type WatchlistImportResult,
  type WatchlistImportSummary,
} from "../lib/watchlistExport";

type NetworkFilter = "all" | "legacy" | WatchNetwork;
type EditDraft = { label: string; note: string; group: string };
type BalanceRow =
  | { status: "loading" }
  | { status: "loaded"; confirmed: number; pending: number }
  | { status: "error"; error: string };

const BALANCE_BATCH = 20;
const BALANCE_MAX = 100;

const inputStyle: CSSProperties = {
  width: "100%",
  minWidth: 0,
  height: 32,
  padding: "0 10px",
  borderRadius: 6,
  border: "1px solid var(--border)",
  background: "var(--surface-2)",
  color: "var(--text)",
  fontSize: 12.5,
};

function summaryText(summary: WatchlistImportSummary): string {
  const parts = [`${summary.added} added`, `${summary.updated} updated`, `${summary.unchanged} unchanged`];
  if (summary.skipped) parts.push(`${summary.skipped} skipped`);
  return parts.join(", ");
}

function clearFragment(): void {
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
}

export function Watchlist() {
  const list = useWatchlist();
  const network = useNetwork();
  const [rows, setRows] = useState<Record<string, BalanceRow>>({});
  const [balanceLimit, setBalanceLimit] = useState(BALANCE_BATCH);
  const [balanceTick, setBalanceTick] = useState(0);
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [networkFilter, setNetworkFilter] = useState<NetworkFilter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<EditDraft>({ label: "", note: "", group: "" });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [paste, setPaste] = useState("");
  // Keep the raw fragment: it is re-decoded against current storage at
  // confirmation time so stale snapshots cannot resurrect removed entries.
  const [pendingShare, setPendingShare] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<WatchlistImportResult | null>(null);

  const groups = useMemo(
    () => [...new Set(list.map((entry) => entry.group).filter((value): value is string => !!value))].sort(),
    [list],
  );
  const networks = useMemo(() => new Set(list.map((entry) => entry.network ?? "legacy")), [list]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter((entry) => {
      if (groupFilter && entry.group !== groupFilter) return false;
      if (networkFilter === "legacy" && entry.network !== undefined) return false;
      if (networkFilter !== "all" && networkFilter !== "legacy" && entry.network !== networkFilter) return false;
      if (!q) return true;
      return [entry.address, entry.label, entry.note, entry.group, entry.network]
        .filter((value): value is string => !!value)
        .some((value) => value.toLowerCase().includes(q));
    });
  }, [list, query, groupFilter, networkFilter]);

  const selectedEntries = useMemo(
    () => list.filter((entry) => selected.has(watchKey(entry))),
    [list, selected],
  );

  const balanceTargets = useMemo(
    () => filtered.filter((entry) => entry.network === undefined || entry.network === network),
    [filtered, network],
  );
  const balanceIndex = useMemo(
    () => new Map(balanceTargets.map((entry, index) => [watchKey(entry), index])),
    [balanceTargets],
  );

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const targets = balanceTargets.slice(0, balanceLimit);
    setRows(() => {
      const next: Record<string, BalanceRow> = {};
      for (const entry of targets) next[watchKey(entry)] = { status: "loading" };
      return next;
    });
    Promise.all(
      targets.map(async (entry) => {
        const key = watchKey(entry);
        const path = watchAddressPath(entry.address);
        if (!path) {
          return [
            key,
            { status: "error" as const, error: "This address cannot be loaded safely." },
          ] as const;
        }
        try {
          const stats = await api<AddressStats>(path, controller.signal);
          return [
            key,
            {
              status: "loaded" as const,
              confirmed: stats.chain_stats.funded_txo_sum - stats.chain_stats.spent_txo_sum,
              pending: stats.mempool_stats.funded_txo_sum - stats.mempool_stats.spent_txo_sum,
            },
          ] as const;
        } catch (error) {
          if (controller.signal.aborted) return null;
          return [
            key,
            {
              status: "error" as const,
              error: error instanceof Error ? error.message : String(error),
            },
          ] as const;
        }
      }),
    ).then((entries) => {
      if (!alive) return;
      setRows((prev) => {
        const next = { ...prev };
        for (const entry of entries) {
          if (entry) next[entry[0]] = entry[1];
        }
        return next;
      });
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [balanceTargets, balanceLimit, balanceTick]);

  useEffect(() => {
    const hash = window.location.hash;
    if (!hash || !hash.includes("watchlist=")) return;
    try {
      const result = decodeWatchlistFragment(hash, getWatchlist());
      setPendingShare(hash);
      setPendingImport(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the shared watchlist.");
    }
  }, []);

  // Keep the preview honest when this tab or another tab changes the watchlist
  // while the confirmation is open. Confirmation re-reads storage again.
  useEffect(() => {
    if (!pendingShare) return;
    try {
      setPendingImport(decodeWatchlistFragment(pendingShare, getWatchlist()));
    } catch (err) {
      setPendingShare(null);
      setPendingImport(null);
      setError(err instanceof Error ? err.message : "Could not read the shared watchlist.");
    }
  }, [pendingShare, list]);

  function toggleSelected(entry: Watched): void {
    setSelected((prev) => {
      const next = new Set(prev);
      const key = watchKey(entry);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSelectAll(): void {
    const allSelected = filtered.length > 0 && filtered.every((entry) => selected.has(watchKey(entry)));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const entry of filtered) {
        if (allSelected) next.delete(watchKey(entry));
        else next.add(watchKey(entry));
      }
      return next;
    });
  }

  function removeSelected(): void {
    if (selectedEntries.length === 0) return;
    const keys = new Set(selectedEntries.map(watchKey));
    try {
      saveWatchlist(list.filter((entry) => !keys.has(watchKey(entry))));
      setSelected(new Set());
      setNotice(`Removed ${selectedEntries.length} watched address${selectedEntries.length === 1 ? "" : "es"}.`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the selected addresses.");
      setNotice(null);
    }
  }

  function removeOne(entry: Watched): void {
    try {
      removeWatchEntry(entry.address, entry.network);
      setNotice("Watched address removed.");
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the watched address.");
      setNotice(null);
    }
  }

  function startEdit(entry: Watched): void {
    setEditing(watchKey(entry));
    setDraft({ label: entry.label ?? "", note: entry.note ?? "", group: entry.group ?? "" });
    setError(null);
  }

  function saveEdit(entry: Watched): void {
    try {
      updateWatchEntry(entry.address, entry.network, draft);
      setEditing(null);
      setNotice("Watch details saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save watch details.");
      setNotice(null);
    }
  }

  function exportJson(): void {
    try {
      const json = serializeWatchlist(list);
      downloadWatchlistJson(json);
      setNotice(`Exported ${list.length} watched address${list.length === 1 ? "" : "es"}.`);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export the watchlist.");
      setNotice(null);
    }
  }

  function importText(text: string): void {
    try {
      const result = importWatchlistJson(text, getWatchlist());
      const saved = saveWatchlist(result.entries);
      setNotice(`Import complete: ${summaryText(result.summary)} (${saved.length} stored).`);
      setError(result.summary.errors.length ? result.summary.errors.join(" ") : null);
      setPaste("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import the watchlist.");
      setNotice(null);
    }
  }

  async function importFile(file: File | undefined): Promise<void> {
    if (!file) return;
    if (file.size > WATCHLIST_JSON_MAX_BYTES) {
      setError("The selected file is too large to import.");
      return;
    }
    try {
      importText(await file.text());
    } catch {
      setError("Could not read the selected file.");
    }
  }

  async function share(): Promise<void> {
    setError(null);
    try {
      const result = buildWatchlistShareUrl(list, window.location.href);
      if (!result.ok) {
        downloadWatchlistJson(result.json);
        setShareUrl(null);
        setNotice(result.reason);
        return;
      }
      setShareUrl(result.url);
      try {
        await navigator.clipboard.writeText(result.url ?? "");
        setNotice("Share link copied. Labels, notes and groups are included in the link.");
      } catch {
        setNotice("Share link ready. Copy it below; labels, notes and groups are included.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create a share link.");
      setNotice(null);
    }
  }

  function confirmFragmentImport(): void {
    if (!pendingShare) return;
    try {
      // Re-decode and re-merge against current storage. Using the preview
      // snapshot here would resurrect entries removed after opening the link,
      // and would overwrite additions made in another tab.
      const result = decodeWatchlistFragment(pendingShare, getWatchlist());
      const saved = saveWatchlist(result.entries);
      setNotice(`Shared watchlist merged: ${summaryText(result.summary)} (${saved.length} stored).`);
      setPendingShare(null);
      setPendingImport(null);
      setError(null);
      clearFragment();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the shared watchlist.");
      setNotice(null);
    }
  }

  function cancelFragmentImport(): void {
    setPendingShare(null);
    setPendingImport(null);
    clearFragment();
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            Watchlist <Badge tone="blue">{list.length}</Badge>
          </h1>
          <p>
            Addresses you saved in this browser. Balances are fetched when you open this page.
            {list.length > 0 ? (
              <>
                {" "}
                {filtered.length} of {list.length} shown · {groups.length} group{groups.length === 1 ? "" : "s"} ·{" "}
                {networks.size} network{networks.size === 1 ? "" : "s"}.
              </>
            ) : null}
          </p>
        </div>
        <Link className="btn" to="/watch-wallet">
          Watch-only wallet →
        </Link>
      </div>

      {pendingImport ? (
        <Panel title="Import shared watchlist?">
          <div style={{ padding: 16 }}>
            <p style={{ marginTop: 0 }}>
              This link contains {pendingImport.summary.received} watched address
              {pendingImport.summary.received === 1 ? "" : "es"} ({summaryText(pendingImport.summary)}). Merging
              keeps your existing entries and adds any new ones.
            </p>
            <p style={{ color: "var(--amber)" }}>{SHARE_PRIVACY_WARNING}</p>
            <div className="btn-row" style={{ padding: 0 }}>
              <button className="btn primary" onClick={confirmFragmentImport}>
                Merge into my watchlist
              </button>
              <button className="btn" onClick={cancelFragmentImport}>
                Cancel
              </button>
            </div>
          </div>
        </Panel>
      ) : null}

      {notice ? <div className="state">{notice}</div> : null}
      {error ? <div className="state error">{error}</div> : null}

      <Panel
        title="Watched addresses"
        action={
          list.length > 0 ? (
            <span style={{ fontSize: 12, color: "var(--muted)" }}>
              {selectedEntries.length > 0 ? `${selectedEntries.length} selected` : `${filtered.length} shown`}
            </span>
          ) : null
        }
      >
        {list.length > 0 ? (
          <div
            style={{
              display: "flex",
              gap: 8,
              flexWrap: "wrap",
              alignItems: "center",
              padding: "12px 16px",
              borderBottom: "1px solid var(--border-soft)",
            }}
          >
            <input
              style={{ ...inputStyle, flex: "1 1 220px", width: "auto" }}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search address, label, note or group"
              aria-label="Search watchlist"
            />
            <select
              style={{ ...inputStyle, width: "auto" }}
              value={groupFilter}
              onChange={(event) => setGroupFilter(event.target.value)}
              aria-label="Filter by group"
            >
              <option value="">All groups</option>
              {groups.map((group) => (
                <option key={group} value={group}>
                  {group}
                </option>
              ))}
            </select>
            <select
              style={{ ...inputStyle, width: "auto" }}
              value={networkFilter}
              onChange={(event) => setNetworkFilter(event.target.value as NetworkFilter)}
              aria-label="Filter by network"
            >
              <option value="all">All networks</option>
              <option value="mainnet">Mainnet</option>
              <option value="testnet">Testnet</option>
              <option value="testnet4">Testnet4</option>
              <option value="signet">Signet</option>
              <option value="legacy">Legacy (no network)</option>
            </select>
            <button className="btn" onClick={toggleSelectAll}>
              {filtered.length > 0 && filtered.every((entry) => selected.has(watchKey(entry)))
                ? "Clear visible"
                : "Select visible"}
            </button>
            <button className="btn" onClick={removeSelected} disabled={selectedEntries.length === 0}>
              Remove selected
            </button>
          </div>
        ) : null}

        {list.length === 0 ? <div className="state">Nothing yet. Open an address and press ☆ Watch.</div> : null}
        {list.length > 0 && filtered.length === 0 ? (
          <div className="state">
            No watched addresses match these filters.{" "}
            <button
              className="btn"
              onClick={() => {
                setQuery("");
                setGroupFilter("");
                setNetworkFilter("all");
              }}
            >
              Clear filters
            </button>
          </div>
        ) : null}

        {filtered.map((entry) => {
          const key = watchKey(entry);
          const balance = rows[key];
          const isEditing = editing === key;
          const addressPath = watchAddressPath(entry.address);
          return (
            <div key={key}>
              <div className="row watchlist-row">
                <input
                  type="checkbox"
                  className="watchlist-select"
                  checked={selected.has(key)}
                  onChange={() => toggleSelected(entry)}
                  aria-label={`Select ${entry.address}`}
                  style={{ flex: "none" }}
                />
                <div className="row-icon">ADDR</div>
                <div className="row-main watchlist-row-main">
                  <div className="row-title watchlist-row-title">
                    {entry.label ? <span className="watchlist-label">{entry.label}</span> : null}
                    {addressPath ? (
                      <Link className="hash watchlist-address" to={addressPath}>
                        {entry.address}
                      </Link>
                    ) : (
                      <span className="hash watchlist-address">{entry.address}</span>
                    )}
                    {entry.group ? <Badge>{entry.group}</Badge> : null}
                    <Badge tone={entry.network ? "blue" : "default"}>
                      {entry.network ? networkLabel(entry.network) : "legacy"}
                    </Badge>
                  </div>
                  <div className="row-sub watchlist-row-sub">
                    {entry.note ? `${entry.note} · ` : ""}
                    added {new Date(entry.added).toISOString().slice(0, 10)}
                  </div>
                </div>
                <div className="watchlist-row-footer">
                  <div className="row-meta watchlist-row-meta">
                    {entry.network && entry.network !== network ? (
                      <div>—</div>
                    ) : (balanceIndex.get(key) ?? 0) >= balanceLimit ? (
                      <div style={{ color: "var(--muted)" }}>Not loaded (cap)</div>
                    ) : balance?.status === "loaded" ? (
                      <>
                        <div>{fmtBtc(balance.confirmed)}</div>
                        {balance.pending ? (
                          <div style={{ color: "var(--amber)" }}>{fmtBtc(balance.pending)} pending</div>
                        ) : null}
                      </>
                    ) : balance?.status === "error" ? (
                      <>
                        <div style={{ color: "var(--amber)" }}>Unavailable</div>
                        <button className="row-action" onClick={() => setBalanceTick((tick) => tick + 1)}>
                          Retry
                        </button>
                      </>
                    ) : (
                      <div style={{ color: "var(--muted)" }}>Loading…</div>
                    )}
                  </div>
                  <div className="watchlist-row-actions">
                    <button className="row-action" onClick={() => (isEditing ? setEditing(null) : startEdit(entry))}>
                      {isEditing ? "Close" : "Edit"}
                    </button>
                    <button className="row-action" onClick={() => removeOne(entry)}>
                      Remove
                    </button>
                  </div>
                </div>
              </div>
              {isEditing ? (
                <div
                  style={{
                    display: "grid",
                    gap: 8,
                    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                    padding: "12px 16px",
                    borderBottom: "1px solid var(--border-soft)",
                    background: "var(--surface-2)",
                  }}
                >
                  <input
                    style={inputStyle}
                    value={draft.label}
                    maxLength={WATCHLIST_LIMITS.label}
                    onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                    placeholder="Label"
                    aria-label="Label"
                  />
                  <input
                    style={inputStyle}
                    value={draft.group}
                    maxLength={WATCHLIST_LIMITS.group}
                    onChange={(event) => setDraft({ ...draft, group: event.target.value })}
                    placeholder="Group"
                    aria-label="Group"
                  />
                  <textarea
                    style={{ ...inputStyle, height: "auto", minHeight: 58, padding: "7px 10px", resize: "vertical" }}
                    value={draft.note}
                    maxLength={WATCHLIST_LIMITS.note}
                    onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                    placeholder="Private note"
                    aria-label="Note"
                  />
                  <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                    <button className="btn primary" onClick={() => saveEdit(entry)}>
                      Save
                    </button>
                    <button className="btn" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
        {balanceTargets.length > balanceLimit ? (
          <div className="state">
            Balances are loaded for the first {Math.min(balanceLimit, balanceTargets.length)} of {balanceTargets.length}{" "}
            eligible addresses to avoid a request burst.
            <div className="btn-row" style={{ padding: "8px 0 0" }}>
              <button
                className="btn"
                onClick={() => setBalanceLimit((limit) => Math.min(BALANCE_MAX, limit + BALANCE_BATCH))}
                disabled={balanceLimit >= BALANCE_MAX}
              >
                Load {Math.min(BALANCE_BATCH, BALANCE_MAX - balanceLimit)} more
              </button>
              <button
                className="btn"
                onClick={() => setBalanceLimit(BALANCE_MAX)}
                disabled={balanceLimit >= BALANCE_MAX}
              >
                Load all (max {BALANCE_MAX})
              </button>
              {Object.values(rows).some((row) => row.status === "error") ? (
                <button className="btn" onClick={() => setBalanceTick((tick) => tick + 1)}>
                  Retry failed
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
        {balanceTargets.length > BALANCE_MAX ? (
          <div className="state">
            This page caps balance requests at {BALANCE_MAX} addresses. Narrow the filters or use the address pages for
            the remaining {balanceTargets.length - BALANCE_MAX} rows.
          </div>
        ) : null}
      </Panel>

      <div style={{ height: 12 }} />

      <Panel title="Backup, import & sharing">
        <div style={{ padding: 16 }}>
          <p style={{ marginTop: 0, color: "var(--muted)" }}>
            Exports are versioned JSON files stored on your device. Imports merge by network + address, so duplicates
            are not created.
          </p>
          <div className="btn-row" style={{ padding: 0 }}>
            <button className="btn" onClick={exportJson} disabled={list.length === 0}>
              Export JSON
            </button>
            <button className="btn" onClick={share} disabled={list.length === 0}>
              Share link
            </button>
            <label className="btn" style={{ cursor: "pointer" }}>
              Import JSON file
              <input
                type="file"
                accept=".json,application/json"
                style={{ display: "none" }}
                onChange={(event) => {
                  void importFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </label>
          </div>
          <p style={{ color: "var(--amber)", fontSize: 12.5 }}>{SHARE_PRIVACY_WARNING}</p>
          {shareUrl ? (
            <input
              style={{ ...inputStyle, marginBottom: 10 }}
              readOnly
              value={shareUrl}
              onFocus={(event) => event.target.select()}
              aria-label="Share URL"
            />
          ) : null}
          <textarea
            style={{ ...inputStyle, height: "auto", minHeight: 64, padding: "8px 10px", resize: "vertical" }}
            value={paste}
            onChange={(event) => setPaste(event.target.value)}
            placeholder="Or paste watchlist JSON here"
            aria-label="Paste watchlist JSON"
          />
          <div className="btn-row" style={{ padding: "8px 0 0" }}>
            <button className="btn" onClick={() => paste.trim() && importText(paste)} disabled={!paste.trim()}>
              Import pasted JSON
            </button>
          </div>
        </div>
      </Panel>
    </>
  );
}
