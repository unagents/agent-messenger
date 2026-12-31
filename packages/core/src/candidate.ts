import type { HealthResponse } from "@unagents/messenger-protocol";
import type { BrokerClient, HealthProbe } from "./broker.js";
import { FEATURE_EVENTS } from "./constants.js";

/**
 * What one `GET /health` says about a broker candidate (Issue #33). The one place that judges a candidate: the
 * discovery pick uses it, and so should any other candidate check (do not copy the rules).
 *
 * - `ok`           a broker answered (`status: "ok"`); `events` = it serves `/events` (`features` has `"events"`).
 *                  `events: false` is an old broker (BROKER_TOO_OLD contract).
 * - `unreachable`  no answer: connection error or timeout. A UDP discovery reply alone does not make a broker alive.
 * - `unauthorized` it answered 401 / 403: alive, but it refuses us. Never a success, and never "down".
 * - `invalid`      it answered something else (another status, or a 2xx body that is not a broker's health).
 *
 * No token is sent (`/health` needs none), so a candidate that is not yet verified never sees the secret.
 * Never throws; takes at most `timeoutMs`.
 */
export type CandidateCheck =
  | { kind: "ok"; health: HealthResponse; events: boolean }
  | { kind: "unreachable" }
  | { kind: "unauthorized"; status: number }
  | { kind: "invalid"; status: number };

export async function checkCandidate(broker: BrokerClient, url: string, timeoutMs: number): Promise<CandidateCheck> {
  let p: HealthProbe;
  try {
    if (broker.probe) {
      p = await broker.probe(url, timeoutMs);
    } else {
      // a client without probe (an embedding program's own, a test fake): health() alone, null = no answer
      const h = await broker.health(url, timeoutMs);
      p = h ? { kind: "ok", health: h } : { kind: "unreachable" };
    }
  } catch {
    return { kind: "unreachable" };
  }
  if (p.kind !== "ok") return p;
  const f = p.health.features;
  return { kind: "ok", health: p.health, events: Array.isArray(f) && f.includes(FEATURE_EVENTS) };
}
