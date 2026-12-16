import type { ReactNode } from "react";
import { Link } from "../lib/router";

export function Spinner() {
  return <span className="spinner" aria-label="Loading" />;
}

export function StateView({
  loading,
  error,
  empty,
  emptyText = "Nothing here yet.",
  children,
}: {
  loading: boolean;
  error?: string | null;
  empty?: boolean;
  emptyText?: string;
  children: ReactNode;
}) {
  if (loading && !children) {
    return (
      <div className="state">
        <Spinner /> <span style={{ marginLeft: 8 }}>Loading…</span>
      </div>
    );
  }
  if (error) return <div className="state error">Could not load: {error}</div>;
  if (empty) return <div className="state">{emptyText}</div>;
  return <>{children}</>;
}

export function Panel({
  title,
  action,
  children,
  style,
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  style?: React.CSSProperties;
}) {
  return (
    <section className="panel" style={style}>
      <div className="panel-head">
        <h2>{title}</h2>
        {action}
      </div>
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function StatTile({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat">
      <label>{label}</label>
      <div className="value">{value}</div>
      {sub ? <div className="sub">{sub}</div> : null}
    </div>
  );
}

export function Badge({
  tone = "default",
  children,
  title,
}: {
  tone?: "default" | "green" | "amber" | "blue" | "purple" | "red";
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className={`badge${tone === "default" ? "" : ` ${tone}`}`} title={title}>
      {children}
    </span>
  );
}

export function Kv({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v], i) => (
        <div key={i} style={{ display: "contents" }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LoadMore({ onClick, loading, label = "Load more" }: { onClick: () => void; loading?: boolean; label?: string }) {
  return (
    <button className="load-more" onClick={onClick} disabled={loading}>
      {loading ? "Loading…" : label}
    </button>
  );
}

export function Crumb({ items }: { items: { label: string; to?: string }[] }) {
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, color: "var(--muted)", marginBottom: 10 }}>
      {items.map((it, i) => (
        <span key={i} style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {i > 0 ? <span>/</span> : null}
          {it.to ? <Link to={it.to}>{it.label}</Link> : <span>{it.label}</span>}
        </span>
      ))}
    </div>
  );
}
