/**
 * Channel meta builder (design channel-push 3.4). The client's own implementation of the protocol package's
 * `channelMeta` (the client imports only types from protocol, see `./constants.js`);
 * `test/protocol-constants.test.ts` checks both give the same output.
 */
import { CHANNEL_META_KEY_PATTERN } from "./constants.js";

/** Build channel meta: keeps only valid keys and non-empty values, stringifies numbers / booleans. */
export function channelMeta(entries: Record<string, string | number | boolean | undefined | null>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(entries)) {
    if (!CHANNEL_META_KEY_PATTERN.test(k)) continue;
    if (v === undefined || v === null) continue;
    const s = String(v);
    if (s === "") continue;
    out[k] = s;
  }
  return out;
}
