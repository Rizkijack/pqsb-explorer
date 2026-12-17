import { withExplicitNetwork, withNetwork, type Network } from "./network";

export class ApiError extends Error {
  status: number;
  data?: unknown;
  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : res.statusText || `HTTP ${res.status}`;
    throw new ApiError(msg, res.status, data);
  }
  return data as T;
}

export async function api<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api${withNetwork(path)}`, { signal, headers: { accept: "application/json" } });
  return parse<T>(res);
}

/**
 * Fetch an endpoint for an exact network. Unlike api(), this never inherits the
 * currently selected site network, so descriptor-driven scans cannot issue a
 * query with two conflicting network parameters.
 */
export async function apiWithNetwork<T>(path: string, network: Network, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api${withExplicitNetwork(path, network)}`, {
    signal,
    headers: { accept: "application/json" },
  });
  return parse<T>(res);
}

export async function apiPost<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api${withNetwork(path)}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  return parse<T>(res);
}
