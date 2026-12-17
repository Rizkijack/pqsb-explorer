// One-shot PSBT -> Broadcast handoff shared by the PSBT studio and the
// Broadcast page. Kept DOM-free (and React-free) so worker/test tooling can
// import it without resolving the TSX page or a browser environment.
import { clearRawTxForBroadcast, readRawTxForBroadcast } from "./psbt";

export const PSBT_HANDOFF_NOTICE =
  "This raw transaction came from the PSBT studio. It has only been loaded here: nothing has been previewed or broadcast, and this page will not sign it. Review the hex, run Preview / decode, then confirm before broadcasting.";

/**
 * Consume the one-shot PSBT handoff. Storage failures are non-fatal: the page
 * simply starts empty instead of crashing or touching another key.
 */
export function consumePsbtBroadcastHandoff(): string | null {
  let raw: string | null = null;
  try {
    raw = readRawTxForBroadcast();
  } catch {
    raw = null;
  }
  try {
    clearRawTxForBroadcast();
  } catch {
    // sessionStorage can be unavailable (private mode/blocked storage).
  }
  return raw;
}