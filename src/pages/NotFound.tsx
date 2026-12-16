import { Link } from "../lib/router";

export function NotFound({ path }: { path?: string }) {
  return (
    <div style={{ padding: "60px 0", textAlign: "center" }}>
      <div className="brand-mark" style={{ margin: "0 auto 16px", width: 44, height: 44, fontSize: 14 }}>
        404
      </div>
      <h1 style={{ margin: "0 0 8px", fontSize: 22 }}>That page is not on the explorer</h1>
      <p style={{ color: "var(--muted)", margin: "0 0 18px" }}>
        {path ? <span className="mono">{path}</span> : "Nothing matches this route."}
      </p>
      <Link className="btn primary" to="/">
        Back to the overview
      </Link>
    </div>
  );
}
