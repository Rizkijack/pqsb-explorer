// Compatibility surface for the original transaction Savant API. The
// scope-aware implementation lives in worker/savant.ts + worker/savantContext.ts.
import type { Env } from "./types";
import { explainSavantScope, getCachedSavantExplanation } from "./savant";
import type { Network } from "./upstream";

export * from "./savantContext";

export interface CachedExplanation {
  explanation: string;
  model: string;
  createdAt: number;
}

export interface ExplainResult {
  txid: string;
  explanation: string;
  model: string;
  cached: boolean;
  promptChars: number;
}

export async function getCachedExplanation(env: Env, txid: string): Promise<CachedExplanation | null> {
  const cached = await getCachedSavantExplanation(env, "tx", txid, "mainnet");
  if (!cached) return null;
  return {
    explanation: cached.explanation,
    model: cached.model,
    createdAt: cached.createdAt ?? 0,
  };
}

export async function explainTransaction(
  env: Env,
  txid: string,
  refresh: boolean,
  network: Network = "mainnet",
): Promise<ExplainResult> {
  const result = await explainSavantScope(env, "tx", txid, network, refresh);
  return {
    txid,
    explanation: result.explanation,
    model: result.model,
    cached: result.cached,
    promptChars: result.promptChars,
  };
}