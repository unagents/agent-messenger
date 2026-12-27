import type { Message, RelayedMessage, RelayItemStatus, RelayMessagesResponse, SendMessageResponse } from "@unagents/messenger-protocol";
import { RELAY_ROUTE } from "@unagents/messenger-protocol";
import { log } from "./log.js";
import { newRelayId, type BrokerState, type PendingRelay } from "./state.js";

const TIMEOUT_MS = 5000;

type TrackKind = "msg" | "held" | "pending";

interface Track {
  id: number;
  kind: TrackKind;
  item: RelayedMessage;
  /** Original pending row. Confirmed drops use this id or reference, never the text. */
  pending?: PendingRelay;
}

async function post(url: string, path: string, token: string, body: unknown): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
}

/**
 * Refuse handover when the discovered broker is not actually usable.
 * Throws (caller retries, does not exit) on health failure or 401/403.
 * An older or open broker that answers 200 is accepted; token mismatch is only visible as 401/403.
 */
export async function assertHandoverTarget(url: string, token: string): Promise<void> {
  const health = await fetch(`${url}/health`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!health.ok) throw new Error(`handover target health failed: ${health.status}`);
  const body = (await health.json().catch(() => null)) as { status?: string } | null;
  if (!body || body.status !== "ok") throw new Error("handover target health is not ok");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const auth = await fetch(`${url}/list-peers`, {
    method: "POST",
    headers,
    body: "{}",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (auth.status === 401 || auth.status === 403) throw new Error(`handover target auth failed: ${auth.status}`);
  if (!auth.ok) throw new Error(`handover target list-peers failed: ${auth.status}`);
}

/** Named undelivered messages that still need a confirmed relay. Held is not relayed (tasks 2.6). */
export function hasRelayable(state: BrokerState): boolean {
  for (const m of state.messages) {
    if (m.delivered !== 0) continue;
    if (state.peers.get(m.to_id)?.name) return true;
  }
  return state.pending.some((p) => !!p.to_name);
}

function toItem(m: Message, toName: string, toHostname: string | undefined, brokerId: string): RelayedMessage {
  // Keep an identity another broker already used. A fresh `<local broker>:<local id>` would look new and be delivered again.
  const mesh_key = m.mesh_key || (brokerId ? `${brokerId}:${m.id}` : undefined);
  return {
    from_id: m.from_id,
    from_name: m.from_name,
    to_name: toName,
    ...(toHostname ? { to_hostname: toHostname } : {}),
    text: m.text,
    mode: m.mode ?? "pull",
    sent_at: m.sent_at,
    ...(m.meta ? { meta: m.meta } : {}),
    ...(m.envelope ? { envelope: m.envelope } : {}),
    ...(mesh_key ? { mesh_key } : {}),
  };
}

/**
 * Snapshot what can be addressed right now. Nameless undelivered messages cannot be addressed on
 * another broker and are dropped locally (same as before). Messages accepted while the POST is in
 * flight are not in this snapshot and are left in place.
 */
/** Assign a stable pending id once, and persist it before a handover can retry. */
function ensurePendingIds(state: BrokerState): void {
  let minted = false;
  for (const p of state.pending) {
    if (typeof p.relay_id === "string" && p.relay_id.length > 0) continue;
    p.relay_id = newRelayId();
    minted = true;
  }
  if (minted) state.saveNow();
}

function collect(state: BrokerState, brokerId: string): { tracks: Track[]; localDropped: number } {
  const tracks: Track[] = [];
  const nameless: number[] = [];
  for (const m of state.messages) {
    if (m.delivered !== 0) continue;
    const peer = state.peers.get(m.to_id);
    if (!peer?.name) {
      nameless.push(m.id);
      continue;
    }
    tracks.push({ id: m.id, kind: "msg", item: toItem(m, peer.name, peer.hostname, brokerId) });
  }
  if (nameless.length) {
    const gone = new Set(nameless);
    state.messages = state.messages.filter((m) => !gone.has(m.id));
  }
  // Held is intentionally not in the snapshot (tasks 2.6 / held.test.ts). A handover does not move it.
  ensurePendingIds(state);
  for (const p of state.pending) {
    if (!p.to_name) continue;
    // Identity is the persisted row id, never the text. Same text to another recipient stays a different row.
    const mesh_key = p.mesh_key || (brokerId && p.relay_id ? `${brokerId}:p:${p.relay_id}` : undefined);
    const { relay_id: _relayId, ...wire } = p;
    tracks.push({ id: -1, kind: "pending", pending: p, item: { ...wire, ...(mesh_key ? { mesh_key } : {}) } });
  }
  return { tracks, localDropped: nameless.length };
}

function dropConfirmed(state: BrokerState, tracks: Track[], ok: (index: number) => boolean): number {
  const msg = new Set<number>();
  const held = new Set<number>();
  const pendingIds = new Set<string>();
  const pendingRefs = new Set<PendingRelay>();
  tracks.forEach((t, i) => {
    if (!ok(i)) return;
    if (t.kind === "msg") msg.add(t.id);
    else if (t.kind === "held") held.add(t.id);
    else if (t.pending) {
      if (t.pending.relay_id) pendingIds.add(t.pending.relay_id);
      pendingRefs.add(t.pending);
    }
  });
  if (msg.size) state.messages = state.messages.filter((m) => !msg.has(m.id));
  if (held.size) state.held = state.held.filter((h) => !held.has(h.message.id));
  const pendingBefore = state.pending.length;
  if (pendingIds.size || pendingRefs.size) {
    state.pending = state.pending.filter((p) => !pendingRefs.has(p) && !(p.relay_id && pendingIds.has(p.relay_id)));
  }
  return msg.size + held.size + (pendingBefore - state.pending.length);
}

function confirmedStatus(s: RelayItemStatus | undefined): boolean {
  return s === "delivered" || s === "queued" || s === "duplicate";
}

/**
 * Hand one snapshot of undelivered messages (not held; tasks 2.6) to `url`.
 * Deletes only items whose acceptance was confirmed. A message that arrives during the POST stays.
 *
 * Compatibility: a broker that omits `items` (or answers 404 and is reached via `/send-message`)
 * cannot say which item failed. If `dropped > 0` and there is no per-item result, nothing from the
 * snapshot is deleted and the caller must not exit. A lost HTTP response is the same: the item stays
 * and a retry may duplicate it on a broker that does not understand `mesh_key`. This is not exactly-once.
 */
export async function relayUndelivered(
  state: BrokerState,
  url: string,
  token: string,
  brokerId = ""
): Promise<{ sent: number; dropped: number }> {
  const { tracks, localDropped } = collect(state, brokerId);
  let dropped = localDropped;
  let sent = 0;
  if (!tracks.length) {
    if (localDropped) state.scheduleSave();
    log.info(`relayed 0 message(s) to ${url} (${dropped} dropped: recipient without name or refused)`);
    return { sent, dropped };
  }

  const items = tracks.map((t) => t.item);
  const res = await post(url, RELAY_ROUTE, token, { messages: items });
  if (res.ok) {
    const r = (await res.json()) as RelayMessagesResponse;
    sent = r.delivered + r.queued;
    dropped += r.dropped;
    const perItem = Array.isArray(r.items) && r.items.length === tracks.length ? r.items : null;
    if (perItem) {
      dropConfirmed(state, tracks, (i) => confirmedStatus(perItem[i]));
    } else if (r.items !== undefined) {
      // `items` is there but does not match the snapshot (wrong length, null, or not a list): not an older broker's answer.
      // Only a missing `items` is the older broker.
      // Nothing can be matched to an item, so nothing is deleted, whatever the counts say.
      log.warn(`relay to ${url}: per-item results do not match the snapshot (${Array.isArray(r.items) ? r.items.length : typeof r.items} for ${tracks.length}); keeping snapshot`);
    } else if ((r.dropped ?? 0) === 0 && (r.delivered ?? 0) + (r.queued ?? 0) === tracks.length) {
      // older broker, full acceptance only. A partial (dropped > 0, or counts that do not cover the snapshot) is not this branch.
      dropConfirmed(state, tracks, () => true);
    } else {
      // partial or unreadable: keep the snapshot. Do not treat it as success. Retry may duplicate on a broker without mesh_key.
      log.warn(`relay to ${url}: incomplete without per-item results (delivered=${r.delivered} queued=${r.queued} dropped=${r.dropped}); keeping snapshot`);
    }
  } else if (res.status === 404) {
    // older broker: each /send-message is its own confirmation. A lost response keeps that item.
    // The target does not know mesh_key, so a retry of a lost-but-accepted send can duplicate.
    const ok = new Array<boolean>(tracks.length).fill(false);
    try {
      for (let i = 0; i < tracks.length; i++) {
        const it = tracks[i]!.item;
        const r = await post(url, "/send-message", token, {
          to: it.to_name,
          from_id: it.from_id,
          from_name: it.from_name,
          text: it.text,
          mode: it.mode,
          meta: it.meta,
          envelope: it.envelope,
        });
        if (r.ok && ((await r.json()) as SendMessageResponse).ok) {
          ok[i] = true;
          sent++;
        } else dropped++;
      }
    } finally {
      // also when a later send throws: an item whose own answer said ok is confirmed and must not be sent again
      if (dropConfirmed(state, tracks, (i) => ok[i] === true)) state.scheduleSave();
    }
  } else {
    throw new Error(`relay to ${url} failed: ${res.status} ${await res.text()}`);
  }
  state.scheduleSave();
  log.info(`relayed ${sent} message(s) to ${url} (${dropped} dropped: recipient without name or refused)`);
  return { sent, dropped };
}
