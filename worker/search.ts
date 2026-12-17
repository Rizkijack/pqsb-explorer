export type QueryKind = "block-height" | "hex" | "address" | "unknown";

export interface ClassifiedQuery {
  kind: QueryKind;
  value: string;
}

/** Classify a search box query the way an explorer's omnibox does. */
export function classifyQuery(raw: string): ClassifiedQuery {
  const q = raw.trim();
  if (/^\d{1,9}$/.test(q)) return { kind: "block-height", value: q };
  if (/^[0-9a-fA-F]{64}$/.test(q)) return { kind: "hex", value: q.toLowerCase() };
  if (/^((bc1|tb1)[a-zA-HJ-NP-Z0-9]{11,87}|[123mn2][a-km-zA-HJ-NP-Z1-9]{25,34})$/.test(q))
    return { kind: "address", value: q };
  return { kind: "unknown", value: q };
}
