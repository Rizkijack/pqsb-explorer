import { useEffect, useState } from "react";
import { api } from "./api";
import { useNetwork } from "./network";

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

/** Small data-fetching hook: re-runs when the path, the network or the caller's tick changes. */
export function useApi<T>(path: string | null, tick = 0): ApiState<T> {
  const [state, setState] = useState<ApiState<T>>({ data: null, error: null, loading: !!path });
  const network = useNetwork();

  useEffect(() => {
    if (!path) {
      setState({ data: null, error: null, loading: false });
      return;
    }
    const controller = new AbortController();
    let alive = true;
    setState((prev) => ({ data: prev.data, error: null, loading: true }));
    api<T>(path, controller.signal)
      .then((data) => {
        if (alive) setState({ data, error: null, loading: false });
      })
      .catch((err: unknown) => {
        if (!alive) return;
        const name = err instanceof Error ? err.name : "";
        if (name === "AbortError") return;
        setState({ data: null, error: err instanceof Error ? err.message : String(err), loading: false });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [path, network, tick]);

  return state;
}
