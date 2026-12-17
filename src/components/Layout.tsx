import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../lib/api";
import { fmtUsd } from "../lib/format";
import { NETWORKS, setNetwork, useNetwork, type Network } from "../lib/network";
import { Link, navigate, usePath } from "../lib/router";
import { dismissReorg, useTip } from "../lib/tip";
import type { Network as NetworkData, SearchResult } from "../lib/types";
import { useApi } from "../lib/useApi";

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/blocks", label: "Blocks" },
  { href: "/txs", label: "Transactions" },
  { href: "/mempool", label: "Mempool" },
  { href: "/mining", label: "Mining" },
  { href: "/lightning", label: "Lightning" },
  { href: "/tools", label: "Tools" },
  { href: "/watchlist", label: "Watchlist" },
  { href: "/watch-wallet", label: "Watch-only" },
  { href: "/alerts", label: "Alerts" },
  { href: "/pqsb", label: "PQSB" },
  { href: "/api-docs", label: "API" },
];

export function Layout({ children }: { children: ReactNode }) {
  const path = usePath();
  const network = useNetwork();
  const tip = useTip();
  const { data: net } = useApi<NetworkData>("/network", tip.height ?? 0);
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);

  useEffect(() => {
    const query = q.trim();
    if (!/^((bc1|tb1)[a-z0-9]{4,}|[123mn2][a-km-zA-HJ-NP-Z1-9]{4,})$/.test(query)) {
      setSuggestions([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const rows = await api<string[]>(`/address/prefix/${encodeURIComponent(query)}`);
        if (alive) setSuggestions(Array.isArray(rows) ? rows.slice(0, 8) : []);
      } catch {
        if (alive) setSuggestions([]);
      }
    }, 350);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [q]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const query = q.trim();
    if (!query) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<SearchResult>(`/search?q=${encodeURIComponent(query)}`);
      if (r.type === "block" && r.id) navigate(`/block/${r.id}`);
      else if (r.type === "tx" && r.id) navigate(`/tx/${r.id}`);
      else if (r.type === "address" && r.id) navigate(`/address/${r.id}`);
      else setMsg("No block, transaction or address matches that query.");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const active = (href: string) =>
    href === "/" ? path === "/" || path.startsWith("/?") : path === href || path.startsWith(`${href}/`) || path.startsWith(`${href}?`);

  return (
    <div className="shell">
      <div className="topstrip">
        <div className="topstrip-inner">
          <label className="chip" style={{ gap: 6 }}>
            <span className="dot pulse" />
            <select
              className="net-select"
              value={network}
              onChange={(e) => setNetwork(e.target.value as Network)}
              aria-label="Bitcoin network"
            >
              {NETWORKS.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
          </label>
          <div className="ticker" aria-hidden="true">
            <div className="ticker-track">
              {[0, 1].map((copy) => (
                <span className="ticker-group" key={copy}>
                  <span className="tick">
                    <i>BTC</i>
                    <b>{net?.price && net.price.USD > 0 ? fmtUsd(net.price.USD) : "—"}</b>
                  </span>
                  <span className="tick">
                    <i>FEE</i>
                    <b>{net?.fees ? `${net.fees.fastestFee} sat/vB` : "…"}</b>
                  </span>
                  <span className="tick">
                    <i>TIP</i>
                    <b>{net?.tip ? `#${net.tip.height.toLocaleString("en-US")}` : "…"}</b>
                  </span>
                  <span className="tick">
                    <i>MEMPOOL</i>
                    <b>{net?.mempool ? net.mempool.count.toLocaleString("en-US") : "…"}</b>
                  </span>
                  <span className="tick">
                    <i>NEXT DIFF</i>
                    <b>
                      {net?.difficulty
                        ? `${net.difficulty.difficultyChange > 0 ? "+" : ""}${net.difficulty.difficultyChange.toFixed(2)}%`
                        : "…"}
                    </b>
                  </span>
                </span>
              ))}
            </div>
          </div>
          <span className="pill accent">
            <span className="dot" /> PQSB lens
          </span>
        </div>
      </div>

      <header className="header">
        <div className="header-inner">
          <div className="header-row">
            <Link to="/" className="brand">
              <span className="brand-mark">PQ</span>
              <span>
                PQSB Explorer
                <small>Bitcoin block explorer</small>
              </span>
            </Link>
            <form className="search" onSubmit={submit}>
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search address / txid / block / hash"
                aria-label="Search"
              />
              <button type="submit" aria-label="Search" disabled={busy}>
                {busy ? (
                  <span className="spinner" style={{ width: 14, height: 14 }} />
                ) : (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" />
                  </svg>
                )}
              </button>
              {msg ? <div className="search-msg">{msg}</div> : null}
              {!msg && suggestions.length ? (
                <div className="search-suggest">
                  {suggestions.map((s) => (
                    <button
                      type="button"
                      key={s}
                      onClick={() => {
                        navigate(`/address/${s}`);
                        setQ("");
                        setSuggestions([]);
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              ) : null}
            </form>
            <div className="header-side">
              <span className="pill accent" title="Practical Quantum Safe Bitcoin">
                <span className="dot" /> Practical Quantum Safe Bitcoin
              </span>
            </div>
          </div>
          <nav className="mainnav">
            {NAV.map((item) => (
              <Link key={item.href} to={item.href} className={active(item.href) ? "active" : ""}>
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>

      {tip.reorg ? (
        <div className="reorg-banner">
          <span>Chain reorganization detected: the previous tip is no longer in the best chain. Cached views may be stale.</span>
          <button className="btn" onClick={dismissReorg}>
            Dismiss
          </button>
        </div>
      ) : null}

      <main className="main">{children}</main>

      <footer className="footer">
        <div className="footer-inner">
          <div>
            <div className="brand" style={{ marginBottom: 10 }}>
              <span className="brand-mark">PQ</span>
              <span>PQSB Explorer</span>
            </div>
            <p className="about">
              A Bitcoin block explorer with a PQSB lens. Data comes from public Esplora providers and mempool.space.
              PQSB detections are heuristic fingerprints unless marked as verified from the paper.
            </p>
          </div>
          <div>
            <h4>Explorer</h4>
            <Link to="/blocks">Blocks</Link>
            <Link to="/txs">Transactions</Link>
            <Link to="/mempool">Mempool</Link>
            <Link to="/mining">Mining</Link>
            <Link to="/lightning">Lightning</Link>
            <Link to="/tools">Tools</Link>
            <Link to="/watchlist">Watchlist</Link>
            <Link to="/watch-wallet">Watch-only wallet</Link>
            <Link to="/alerts">Alerts</Link>
          </div>
          <div>
            <h4>PQSB</h4>
            <Link to="/pqsb">What is PQSB</Link>
            <Link to="/pqsb#levels">Security levels</Link>
            <Link to="/pqsb#known">Known spends</Link>
            <a href="https://github.com/EspressoSystems/PQSB" target="_blank" rel="noreferrer">
              Paper and code
            </a>
          </div>
          <div>
            <h4>Developers</h4>
            <Link to="/api-docs">API documentation</Link>
            <a href="https://subq.ai" target="_blank" rel="noreferrer">
              Subquadratic
            </a>
          </div>
          <div>
            <h4>About</h4>
            <a href="https://bitcoin.org/bitcoin.pdf" target="_blank" rel="noreferrer">
              Bitcoin whitepaper
            </a>
            <a href="https://github.com/EspressoSystems/PQSB" target="_blank" rel="noreferrer">
              PQSB repository
            </a>
            <a href="https://quantum.espressosys.com/bitcoin/pqsb/how-it-works" target="_blank" rel="noreferrer">
              PQSB walkthrough
            </a>
          </div>
        </div>
        <div className="mega-mark" aria-hidden="true">
          PQSB
        </div>
        <div className="footer-bottom">
          <div>
            <span>PQSB Explorer · built for the Contextmaxxing Competition</span>
            <span>Not affiliated with Espresso Systems or Subquadratic. PQSB marks are research, unaudited.</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
