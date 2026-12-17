import type { Env, EsploraTx, PqsbRow } from "./types";
import { detectPqsb, type PqsbHit } from "./pqsb";
import { esplora, upstreamJson, HttpError } from "./upstream";

const DEFAULT_MODEL = "subq-savant-1.4";
const DEFAULT_BASE = "https://api.subq.ai/v1";
const MAX_CONTEXT_CHARS = 120_000;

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

const SYSTEM_PROMPT = [
  "You are a Bitcoin analyst embedded in a block explorer. You explain transactions and their scripts precisely, using only the data supplied.",
  "Rules:",
  "- Never invent values, addresses, opcodes or history that are not in the data.",
  "- A heuristic PQSB fingerprint is not a verifier: call a spend a candidate unless the registry marks it verified.",
  "- A PQSB level is a per-try classical forgery bound in the random-oracle model that applies only while a spend is in flight. Unspent PQSB coins have about 150-bit security. A quantum attacker faces Grover's search (about 2^(level/2) evaluations). The scripts are unaudited research code from Espresso Systems.",
  "- If the transaction is ordinary Bitcoin, skip PQSB talk and explain the standard semantics (addresses, change, fee, OP_RETURN, script types).",
  "- Be concrete and readable. No marketing language, no disclaimers beyond the ones above.",
].join("\n");

export function buildExplanationPrompt(
  tx: EsploraTx,
  hit: PqsbHit,
  known: PqsbRow | null,
): { system: string; user: string; promptChars: number } {
  let used = 0;
  const budget = (text: string, label: string): string => {
    const room = MAX_CONTEXT_CHARS - used;
    if (room <= 0) return `[${label} omitted: context budget reached]`;
    if (text.length <= room) {
      used += text.length;
      return text;
    }
    const slice = text.slice(0, Math.max(0, room - 40));
    used = MAX_CONTEXT_CHARS;
    return `${slice}…[${label} truncated]`;
  };

  const vsize = Math.ceil(tx.weight / 4);
  const lines: string[] = [];
  lines.push(`TXID: ${tx.txid}`);
  lines.push(
    tx.status.confirmed
      ? `STATUS: confirmed in block ${tx.status.block_height} at ${new Date((tx.status.block_time ?? 0) * 1000).toISOString()}`
      : "STATUS: unconfirmed (mempool)",
  );
  lines.push(`SIZE: ${tx.size} bytes, ${tx.weight} WU, ${vsize} vB`);
  lines.push(`FEE: ${tx.fee} sats (${(tx.fee / vsize).toFixed(2)} sat/vB)`);
  lines.push(`VERSION: ${tx.version}  LOCKTIME: ${tx.locktime}`);
  lines.push("");

  lines.push(`INPUTS (${tx.vin.length}):`);
  tx.vin.forEach((vin, i) => {
    if (vin.is_coinbase) {
      lines.push(`  ${i + 1}. coinbase (newly mined coins)`);
      return;
    }
    const p = vin.prevout;
    lines.push(
      `  ${i + 1}. ${p?.scriptpubkey_address ?? "(no address)"} [${p?.scriptpubkey_type ?? "unknown"}] ${p ? `${p.value} sats` : ""} from ${vin.txid}:${vin.vout}`,
    );
    if (p) {
      lines.push(`     prevout script (${Math.floor(p.scriptpubkey.length / 2)} bytes): ${budget(p.scriptpubkey, "prevout script")}`);
    }
    lines.push(
      `     scriptSig (${Math.floor(vin.scriptsig.length / 2)} bytes): ${vin.scriptsig ? budget(vin.scriptsig, "scriptSig") : "(empty)"}`,
    );
    const witness = vin.witness ?? [];
    if (witness.length) {
      lines.push(`     witness (${witness.length} items):`);
      witness.forEach((item, j) => {
        lines.push(`       [${j}] ${Math.floor(item.length / 2)} bytes: ${budget(item, `witness item ${j}`)}`);
      });
    }
  });
  lines.push("");

  lines.push(`OUTPUTS (${tx.vout.length}):`);
  tx.vout.forEach((vout, i) => {
    lines.push(
      `  ${i + 1}. ${vout.scriptpubkey_address ?? "(no address)"} [${vout.scriptpubkey_type}] ${vout.value} sats`,
    );
    lines.push(`     script (${Math.floor(vout.scriptpubkey.length / 2)} bytes): ${budget(vout.scriptpubkey, "output script")}`);
  });
  lines.push("");

  const ops = hit.ops;
  lines.push("PQSB FINGERPRINT (heuristic, not a verifier):");
  if (hit.isPqsb) {
    lines.push(`  match: ${hit.confidence} ${hit.kind}`);
    lines.push(`  script bytes: ${hit.scriptBytes}; witness items: ${hit.witnessItems}; 32-byte OP_RETURN nonce output: ${hit.hasNonceOutput}`);
    lines.push(
      `  opcodes in that script: ${ops.ops} total, ${ops.checksig} OP_CHECKSIG, ${ops.checkmultisig} OP_CHECKMULTISIG, ${ops.ripemd160} OP_RIPEMD160, ${ops.twodrop} OP_2DROP, ${ops.codeseparator} OP_CODESEPARATOR, ${ops.roll} OP_ROLL, ${ops.pick} OP_PICK`,
    );
    lines.push(`  evidence: ${hit.evidence.join("; ")}`);
  } else {
    lines.push("  none: no PQSB-shaped lock was found in the witness scripts, outputs or prevouts.");
  }
  if (known) {
    lines.push(
      `REGISTRY: ${known.verified ? "verified (published in the PQSB paper)" : "heuristic candidate"}; kind ${known.kind}; level hint ${known.level_hint ?? "unknown"}; note: ${known.note ?? "-"}`,
    );
  } else {
    lines.push("REGISTRY: no row for this txid.");
  }
  lines.push("");

  lines.push("BACKGROUND FACTS (use only if relevant):");
  lines.push(
    "- PQSB is a hash-based one-time signature scheme spent under Bitcoin's existing rules. The signer commits to secret scalars; the witness opens a few and supplies short ECDSA signatures that tie the transaction digests to them. The signer grinds a nonce until the digests land near the opened scalars (a distance test).",
  );
  lines.push(
    "- PQSB-segwit is a standard P2WSH relay; PQSB-legacy is nonstandard and goes to a miner directly. Legacy locks are bare scripts around 10 kB; the SegWit witness script is around 2.7 kB.",
  );
  lines.push(
    "- The security level only bounds a forger who already holds the openings of one spend, per try, against a classical attacker.",
  );

  const user = `DATA:\n${lines.join("\n")}\n\nExplain this transaction: what it pays and where the value goes, what the scripts do at a high level, whether it carries a PQSB lock (and if so which parts of the data support that), and what its security level means and does not mean. 150-350 words, plain English, with a short list of concrete facts.`;

  return { system: SYSTEM_PROMPT, user, promptChars: user.length + SYSTEM_PROMPT.length };
}

export async function getCachedExplanation(env: Env, txid: string): Promise<CachedExplanation | null> {
  const row = await env.DB.prepare(`SELECT explanation, model, created_at FROM ai_explain WHERE txid = ?`)
    .bind(txid)
    .first<{ explanation: string; model: string; created_at: number }>();
  if (!row) return null;
  return { explanation: row.explanation, model: row.model, createdAt: row.created_at };
}

export async function explainTransaction(env: Env, txid: string, refresh: boolean): Promise<ExplainResult> {
  if (!refresh) {
    const cached = await getCachedExplanation(env, txid);
    if (cached) {
      return { txid, explanation: cached.explanation, model: cached.model, cached: true, promptChars: 0 };
    }
  }
  if (!env.SUBQ_API_KEY) {
    throw new HttpError(
      503,
      "AI is not configured. Set the SUBQ_API_KEY secret (`npx wrangler secret put SUBQ_API_KEY`) and redeploy.",
    );
  }

  const tx = await upstreamJson<EsploraTx>(await esplora(`/tx/${txid}`, 60));
  const hit = detectPqsb(tx);
  const known = await env.DB.prepare(`SELECT * FROM pqsb_tx WHERE txid = ?`).bind(txid).first<PqsbRow>();
  const prompt = buildExplanationPrompt(tx, hit, known);

  const model = env.SUBQ_MODEL ?? DEFAULT_MODEL;
  const base = (env.SUBQ_API_BASE ?? DEFAULT_BASE).replace(/\/$/, "");
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.SUBQ_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
      max_tokens: 2000,
      reasoning_effort: "low",
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new HttpError(502, `SubQ API returned ${res.status}: ${detail}`);
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: unknown } }[];
  };
  const raw = data.choices?.[0]?.message?.content;
  const explanation = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((p) => (p as { text?: string }).text ?? "").join("") : "";
  if (!explanation.trim()) throw new HttpError(502, "SubQ API returned no text");

  await env.DB.prepare(
    `INSERT INTO ai_explain (txid, model, explanation, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(txid) DO UPDATE SET model = excluded.model, explanation = excluded.explanation, created_at = excluded.created_at`,
  )
    .bind(txid, model, explanation, Math.floor(Date.now() / 1000))
    .run();

  return { txid, explanation, model, cached: false, promptChars: prompt.promptChars };
}
