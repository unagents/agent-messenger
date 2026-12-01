/**
 * Channel meta builder (design channel-push 3.4). The client's own implementation of the protocol package's
 * `channelMeta` (the client imports only types from protocol, see `./constants.js`);
 * `test/protocol-constants.test.ts` checks both give the same output.
 */
import { CHANNEL_META_KEY_PATTERN } from "./constants.js";

/** Longest sender-chosen string put into a channel event (design 3.4). */
export const META_TEXT_MAX = 256;

/**
 * Tidy a sender-chosen string (from_name, protocol, peer_name, ping subject, protocol_warning) before it goes
 * into a channel event: each run of line breaks / control characters becomes one space, then cut to
 * META_TEXT_MAX characters. Quotes and < > are kept. Kept outside `channelMeta` so `channelMeta` stays equal
 * to the protocol package's.
 */
export function cleanMetaText(v: string | undefined | null): string | undefined {
  if (v === undefined || v === null) return undefined;
  // eslint-disable-next-line no-control-regex
  const s = String(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");
  return Array.from(s).slice(0, META_TEXT_MAX).join("");
}

/** Known peer_down reasons; anything else becomes "unknown". */
export const PEER_DOWN_REASON_VALUES = ["timeout", "unregistered", "disconnected"] as const;

export function peerDownReason(v: unknown): string {
  return typeof v === "string" && (PEER_DOWN_REASON_VALUES as readonly string[]).includes(v) ? v : "unknown";
}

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
