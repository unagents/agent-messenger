/**
 * Peer watch (client side): helpers over the `/watch` / `/unwatch` routes and the `peer_down`
 * message mode. Route names and types come from `@unagents/messenger-protocol`;
 * the `peer_down` mode value is a copy kept in `./constants.js` (the client imports only types from protocol).
 */
import type {
  PeerDownNotice,
  UnwatchRequest,
  UnwatchResponse,
  WatchRequest,
  WatchResponse,
  WatchRoute,
} from "@unagents/messenger-protocol";
import type { BrokerClient } from "./broker.js";
import { PEER_DOWN_MODE } from "./constants.js";

export const WATCH_ROUTE: WatchRoute = "/watch";
export const UNWATCH_ROUTE: WatchRoute = "/unwatch";

/** A `peer_down` body as read here; fields are left out when the body is malformed. */
type ParsedPeerDown = { reason: PeerDownNotice["reason"] | string } & Partial<Omit<PeerDownNotice, "reason">>;

type Poster = Pick<BrokerClient, "post">;

/** A broker without the route answers `404 {"error":"not found"}` (see broker http.ts). */
export function isMissingRoute(e: unknown, route: string): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.indexOf(`Broker error (${route}): 404`) === 0;
}

export function unsupportedMessage(route: string): string {
  return `This broker does not support ${route} (it is older than peer watch). Update the broker to use watch_peer / unwatch_peer / await_reply.`;
}

export async function postWatch(broker: Poster, body: WatchRequest): Promise<WatchResponse> {
  return broker.post("/watch", body);
}

export async function postUnwatch(broker: Poster, body: UnwatchRequest): Promise<UnwatchResponse> {
  return broker.post("/unwatch", body);
}

export function isPeerDown(mode: unknown): boolean {
  return mode === PEER_DOWN_MODE;
}

export function parsePeerDown(text: string): ParsedPeerDown {
  try {
    const v = JSON.parse(text) as unknown;
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      return {
        reason: typeof o.reason === "string" ? o.reason : "unknown",
        target_id: typeof o.target_id === "string" ? o.target_id : undefined,
        target_name: typeof o.target_name === "string" ? o.target_name : undefined,
        last_seen: typeof o.last_seen === "string" ? o.last_seen : undefined,
      };
    }
  } catch {
    // not JSON: fall through
  }
  return { reason: "unknown" };
}

export function describeReason(reason: string): string {
  if (reason === "timeout") return "heartbeat が途絶えた（timeout）";
  if (reason === "unregistered") return "相手が登録を解除した（unregistered）";
  return `理由不明（${reason}）`;
}

/** `[agent-messenger] peer down（from <name>@<host>）: <reason>` */
export function peerDownNotice(who: string, text: string): string {
  return `[agent-messenger] peer down（from ${who}）: ${describeReason(parsePeerDown(text).reason)}`;
}
