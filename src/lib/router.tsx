import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

const NAV_EVENT = "pqsb:navigate";

export function usePath(): string {
  const [path, setPath] = useState(() => window.location.pathname + window.location.search);
  useEffect(() => {
    const update = () => setPath(window.location.pathname + window.location.search);
    window.addEventListener("popstate", update);
    window.addEventListener(NAV_EVENT, update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(NAV_EVENT, update);
    };
  }, []);
  return path;
}

export function navigate(to: string): void {
  const current = window.location.pathname + window.location.search;
  if (to === current) return;
  window.history.pushState(null, "", to);
  window.dispatchEvent(new Event(NAV_EVENT));
  window.scrollTo({ top: 0 });
}

export function Link({
  to,
  children,
  className,
  title,
}: {
  to: string;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} className={className} title={title} onClick={onClick}>
      {children}
    </a>
  );
}

/** Decode a path segment without letting malformed escapes crash the app. */
export function safeDecodeURIComponent(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Split "/block/123?x=1" into decoded path segments, dropping dot segments. */
export function segments(path: string): string[] {
  const pathname = path.split("?")[0];
  return pathname
    .split("/")
    .filter(Boolean)
    .map(safeDecodeURIComponent)
    .filter((segment) => segment !== "." && segment !== "..");
}

export function queryParam(path: string, name: string): string | null {
  const qs = path.split("?")[1];
  if (!qs) return null;
  return new URLSearchParams(qs).get(name);
}
