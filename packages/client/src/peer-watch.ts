/**
 * Peer watch (client side): provisional definitions of the `/watch` / `/unwatch` routes and the
 * `peer_down` message mode.
 *
 * TODO(統合): 統合の時に packages/protocol の定義（route の型・MessageMode・定数）へ差し替える。
 * packages/protocol は broker 側の作業（feature/peer-watch-broker）と衝突するため、ここに仮に置いている。
 */
import type { BrokerClient } from "./broker.js";

export const WATCH_ROUTE = "/watch";
export const UNWATCH_ROUTE = "/unwatch";
/** Message mode the broker uses for "the watched peer went away". */
export const PEER_DOWN_MODE = "peer_down";

export interface WatchRequest {
  /** watcher peer id */
  id: string;
  /** target peer id or name */
  target: string;
}
export interface WatchResponse {
  ok: boolean;
  target_id?: string;
  target_name?: string;
  error?: string;
}
export interface UnwatchResponse {
  ok: boolean;
  removed?: number;
  error?: string;
}

export type PeerDownReason = "timeout" | "unregistered";

/** Body (`text`) of a `peer_down` message, a JSON string. */
export interface PeerDownBody {
  reason: PeerDownReason | string;
  target_id?: string;
  target_name?: string;
  last_seen?: string;
}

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
  const post = broker.post as unknown as (path: string, body: unknown) => Promise<WatchResponse>;
  return post(WATCH_ROUTE, body);
}

export async function postUnwatch(broker: Poster, body: WatchRequest): Promise<UnwatchResponse> {
  const post = broker.post as unknown as (path: string, body: unknown) => Promise<UnwatchResponse>;
  return post(UNWATCH_ROUTE, body);
}

export function isPeerDown(mode: unknown): boolean {
  return mode === PEER_DOWN_MODE;
}

export function parsePeerDown(text: string): PeerDownBody {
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
