import type {
  AcknowledgeMessagesRequest,
  AcknowledgeMessagesResponse,
  BrokerPostRoute,
  BrokerRequest,
  BrokerResponse,
  GetBufferedMessagesRequest,
  GetBufferedMessagesResponse,
  GetProtocolRequest,
  GetProtocolResponse,
  HeartbeatRequest,
  HeartbeatResponse,
  ListPeersRequest,
  ListPeersResponse,
  Message,
  MessageMeta,
  MeshMove,
  MeshSyncRequest,
  MeshSyncResponse,
  Peer,
  PollMessagesRequest,
  PollMessagesResponse,
  ProtocolDecl,
  ProtocolErrorCode,
  ProtocolErrorResponse,
  ProtocolRoute,
  ProtocolRouteMap,
  RegisterRequest,
  RegisterResponse,
  RelayedMessage,
  RelayMessagesRequest,
  RelayMessagesResponse,
  SendMessageRequest,
  SendMessageResponse,
  SetNameRequest,
  SetNameResponse,
  SetProtocolRequest,
  SetProtocolResponse,
  SetSummaryRequest,
  SetSummaryResponse,
  StoredProtocol,
  UnregisterRequest,
  UnregisterResponse,
  UnsetProtocolRequest,
  UnsetProtocolResponse,
  PeerDownNotice,
  PeerDownReason,
  UnwatchRequest,
  UnwatchResponse,
  WatchRequest,
  WatchResponse,
  WatchRoute,
  WatchRouteMap,
} from "@unagents/messenger-protocol";
import type { Envelope, NameConflict } from "@unagents/messenger-protocol";
import { HEARTBEAT_TIMEOUT_MS, INVALID_ENVELOPE, NAME_PENDING, NAME_PENDING_RETRY_MS, NAME_TAKEN, PEER_DOWN_MODE, PROTOCOL_MAX_STORED, PUSH_BODY_TOO_LONG, pushBodyError } from "@unagents/messenger-protocol";
import { log } from "./log.js";
import { checkDefinition, checkEnvelope, checkMeta, compareVersions, protocolHash, sanitizeDecls } from "./protocol.js";
import { newMessageUid, newRelayId, type BrokerState, type HeldMessage } from "./state.js";

/** A relayed message nobody claims within this time is dropped. */
const PENDING_RELAY_TTL_MS = 60 * 60 * 1000;

export const DEFAULT_HELD_TTL_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_HELD_MAX_PER_NAME = 200;
export const DEFAULT_HELD_MAX_BYTES_PER_NAME = 1024 * 1024;
export const DEFAULT_HELD_MAX_TOTAL = 1000;

/** Replicated peers vanish this long after their origin broker last synced (default 5 min). */
export const DEFAULT_MESH_PEER_TTL_MS = 300_000;

/** Upper bound of the duplicate-guard memory for forwarded mesh messages. */
const MESH_KEY_MEMORY = 2000;
/** Design 形88・形97 (3): how long a takeover's `moved` entry is sent in the mesh sync, at least (the longer of this and `meshPeerTtlMs`). */
const MESH_MOVED_KEEP_MS = 10 * 60 * 1000;
/** Design 形89: `retry_after_ms` when the holder is a replica (20 s + the mesh sync interval of 5 s). */
/** 形103: how long a replica dropped by its origin waits for the other origins to say where it went. */
const MESH_DROP_GRACE_MS = 10_000;
/** Fast takeover: a holder with no stream open and no request for this long is gone (poll is 1 s, so a live poller never idles this long). */
export const FAST_TAKEOVER_MS = 1_500;
export const NAME_PENDING_RETRY_REPLICA_MS = NAME_PENDING_RETRY_MS + 5_000;

/** `from_id` of notices the broker queues itself (open request, unopened report, no destination). Never a peer id (those have 8 characters). */
export const BROKER_FROM_ID = "broker";
export const BROKER_FROM_NAME = "agent-messenger-broker";

/** Read receipt: an unopened pull message is checked this often (default 1 min). */
export const DEFAULT_RECEIPT_INTERVAL_MS = 60_000;
/** Read receipt: open requests sent to the recipient before the sender is told (default 5). */
export const DEFAULT_RECEIPT_MAX_REMINDERS = 5;

const NOTICE_TAIL = "（broker の自動通知。返信不要）";

export interface HandlerOptions {
  /** This broker's id (mesh: `origin` of the peers it hands out). */
  id?: string;
  /** Mesh: how long replicated peers survive without a sync from their origin. */
  meshPeerTtlMs?: number;
  /** Held messages: retention (ms, default 12 h). */
  heldTtlMs?: number;
  /** Held messages: max per name (default 200). */
  heldMaxPerName?: number;
  /** Held messages: max text bytes per name (default 1 MiB). */
  heldMaxBytesPerName?: number;
  /** Held messages: max in total (default 1000). */
  heldMaxTotal?: number;
  /** Mesh: called after a message for a replicated peer was queued, to flush it early. */
  onRemoteMessage?: () => void;
  /** channel-push: called after a message was queued for a peer (send, relay, mesh, peer_down). */
  onQueued?: (m: Message) => void;
  /** channel-push: called when a peer id leaves the table (close its `/events` stream). */
  onPeerRemoved?: (id: string) => void;
  /** Read receipt: time between two open requests for the same pull message. 0 or less turns the read receipt off. */
  receiptIntervalMs?: number;
  /** Read receipt: open requests sent before the sender is told that the message stayed unopened. */
  receiptMaxReminders?: number;
}

/** Route handlers over a `BrokerState`. Logic is transcribed 1:1 from `legacy/src/broker.js`; fallback relay and mesh methods are additions. */
/** A request the broker refuses as malformed: answered with HTTP 400 (other thrown errors are 500). */
export class BadRequestError extends Error {}

export class BrokerHandlers {
  private readonly recentMeshKeys = new Set<string>();
  /** Mesh protocol conflicts already logged (`name@version:hash`), so a standing conflict warns once, not every round. */
  private readonly warnedProtocolConflicts = new Set<string>();
  /** Disconnect flags (design channel-push.md 5.3): peer id → ms its `/events` stream closed. Memory only. */
  private readonly disconnected = new Map<string, number>();
  /** Name marks (design 00 chapter 7): name → the waiting request and the holder. Memory only. */
  private readonly nameMarks = new Map<string, { at: number; requester: string; holderId: string; dropped: boolean; retryMs: number }>();
  /** Fast takeover: id -> ms of the last request that carries it (register, heartbeat, poll, `/events` open). Memory only. */
  private readonly lastReq = new Map<string, number>();
  /** Fast takeover: ids whose `/events` stream is open now. Memory only. */
  private readonly streamOpen = new Set<string>();
  /** Fast takeover: a peer with no request seen since this broker started is judged from here, not from its stored `last_seen`. */
  private readonly startedAt = Date.now();
  /** 形103: replicas their origin dropped, waiting for the other origins to say whether the id moved (id -> origin, origins still to sync). */
  private readonly dropWaits = new Map<string, { origin: string; waiting: Set<string>; since: number }>();

  constructor(
    private readonly state: BrokerState,
    private readonly opts: HandlerOptions = {}
  ) {}

  // --- peer bookkeeping ---

  /** Cutoff `last_seen` (ISO) below which a peer counts as stale. */
  static cutoff(): string {
    return new Date(Date.now() - HEARTBEAT_TIMEOUT_MS).toISOString();
  }

  /**
   * Direct peers: `last_seen` within the heartbeat timeout. Replicated peers
   * (mesh): their origin broker synced within `meshPeerTtlMs`; `last_seen` is
   * the origin's clock and is not compared.
   */
  isAlive(p: Peer, cutoff: string): boolean {
    if (p.origin) {
      const seen = this.state.originSeen.get(p.origin) ?? 0;
      return Date.now() - seen < (this.opts.meshPeerTtlMs ?? DEFAULT_MESH_PEER_TTL_MS);
    }
    return p.last_seen >= cutoff;
  }

  /** Number of peers seen within `HEARTBEAT_TIMEOUT_MS` (for `/health`). */
  alivePeerCount(): number {
    const cutoff = BrokerHandlers.cutoff();
    return [...this.state.peers.values()].filter((p) => this.isAlive(p, cutoff)).length;
  }

  cleanStalePeers(): void {
    const cutoff = BrokerHandlers.cutoff();
    let removed = 0;
    const now = Date.now();
    for (const p of [...this.state.peers.values()]) {
      const since = this.disconnected.get(p.id);
      if (!this.isAlive(p, cutoff) || (since !== undefined && now - since >= HEARTBEAT_TIMEOUT_MS)) {
        this.removePeer(p.id, "timeout");
        removed++;
      }
    }
    if (removed) {
      log.info(`Cleaned ${removed} stale peer(s)`);
      this.state.scheduleSave();
    }
    if (this.pruneTakeovers()) this.state.scheduleSave(); // 形97 (4): also without mesh
    const expiry = new Date(Date.now() - PENDING_RELAY_TTL_MS).toISOString();
    const kept = this.state.pending.filter((r) => r.queued_at >= expiry);
    if (kept.length !== this.state.pending.length) {
      log.info(`Dropped ${this.state.pending.length - kept.length} expired relayed message(s)`);
      this.state.pending = kept;
      this.state.scheduleSave();
    }
    if (this.pruneHeld()) this.state.scheduleSave();
    this.gcProtocols();
  }

  // --- held messages ---

  /** Drop expired held messages, then enforce the limits (smallest message id first). Returns true when something changed. */
  private pruneHeld(): boolean {
    const prev = this.state.held;
    const before = prev.length;
    const oldest = new Date(Date.now() - (this.opts.heldTtlMs ?? DEFAULT_HELD_TTL_MS)).toISOString();
    let held = this.state.held.filter((h) => h.held_at > oldest);
    const maxN = this.opts.heldMaxPerName ?? DEFAULT_HELD_MAX_PER_NAME;
    const maxB = this.opts.heldMaxBytesPerName ?? DEFAULT_HELD_MAX_BYTES_PER_NAME;
    const drop = new Set<HeldMessage>();
    const byName = new Map<string, HeldMessage[]>();
    for (const h of held) (byName.get(h.name) ?? byName.set(h.name, []).get(h.name)!).push(h);
    for (const list of byName.values()) {
      list.sort((a, b) => a.message.id - b.message.id);
      let bytes = list.reduce((n, h) => n + Buffer.byteLength(h.message.text ?? ""), 0);
      let count = list.length;
      for (const h of list) {
        if (count <= maxN && bytes <= maxB) break;
        drop.add(h);
        count--;
        bytes -= Buffer.byteLength(h.message.text ?? "");
      }
    }
    held = held.filter((h) => !drop.has(h));
    const maxT = this.opts.heldMaxTotal ?? DEFAULT_HELD_MAX_TOTAL;
    if (held.length > maxT) {
      const byId = [...held].sort((a, b) => a.message.id - b.message.id);
      const cut = new Set(byId.slice(0, held.length - maxT));
      held = held.filter((h) => !cut.has(h));
    }
    this.state.held = held;
    const n = before - held.length;
    if (n) {
      log.info(`Dropped ${n} held message(s) (expired or over the limit)`);
      const left = new Set(held);
      this.notifyHeldDropped(prev.filter((h) => !left.has(h)));
    }
    return n > 0;
  }

  /** No destination: held messages were dropped for good (expired or over the limit). One notice per sender and name, for senders that are still known. */
  private notifyHeldDropped(dropped: HeldMessage[]): void {
    const groups = new Map<string, { from: string; name: string; ids: number[] }>();
    for (const h of dropped) {
      const m = h.message;
      if (m.from_id === BROKER_FROM_ID || !this.state.peers.has(m.from_id)) continue;
      const key = `${m.from_id}\n${h.name}`;
      const g = groups.get(key) ?? { from: m.from_id, name: h.name, ids: [] };
      g.ids.push(m.id);
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      g.ids.sort((a, b) => a - b);
      this.notify(
        g.from,
        `宛先なし: ${g.name} 宛てに残していた未開封のメッセージ ${g.ids.length} 件（message_id ${g.ids.join(", ")}）を、期限切れまたは上限超過のため破棄しました。${NOTICE_TAIL}`
      );
    }
  }

  /** Give `peer` the messages held for its name: id, sender, sent_at and text unchanged; only `to_id` and `delivered` are set. */
  private deliverHeld(peer: Peer): void {
    if (!peer.name || this.state.held.length === 0) return;
    this.pruneHeld();
    const mine = this.state.held.filter((h) => h.name === peer.name);
    if (mine.length === 0) return;
    // a replica (mesh) gets only what was never announced: another broker would renumber the rest (design 1.7)
    const give = peer.origin ? mine.filter((h) => h.message.delivered === 0) : mine;
    if (give.length === 0) return;
    const given = new Set(give);
    this.state.held = this.state.held.filter((h) => !given.has(h));
    for (const h of give) {
      h.message.to_id = peer.id;
      h.message.delivered = 0;
      h.message.acknowledged = 0;
      this.state.messages.push(h.message);
      if (peer.origin) this.opts.onRemoteMessage?.();
      else this.opts.onQueued?.(h.message);
    }
    this.state.messages.sort((a, b) => a.id - b.id);
    this.state.scheduleSave();
    log.info(`Delivered ${give.length} held message(s) to ${peer.name} (${peer.id})`);
  }

  // --- protocol store ---

  /** Alive peers (replicas included) that declare `name@version`. */
  private serversOf(name: string, version: string): Peer[] {
    const cutoff = BrokerHandlers.cutoff();
    return [...this.state.peers.values()].filter(
      (p) => this.isAlive(p, cutoff) && p.protocols?.some((d) => d.name === name && d.version === version)
    );
  }

  /**
   * Drop stored definitions that no alive peer (replicas included) declares by `(name, version)` any more.
   * Runs after `cleanStalePeers`, `register`, `unregister`, `/set-protocol`, `/unset-protocol`, `meshApplyPeers`
   * and before `/get-protocol` answers.
   */
  gcProtocols(): void {
    if (this.state.protocols.size === 0) return;
    const cutoff = BrokerHandlers.cutoff();
    const live = new Set<string>();
    for (const p of this.state.peers.values()) {
      if (!this.isAlive(p, cutoff)) continue;
      for (const d of p.protocols ?? []) live.add(`${d.name}@${d.version}`);
    }
    let removed = 0;
    for (const key of [...this.state.protocols.keys()]) {
      if (!live.has(key)) {
        this.state.protocols.delete(key);
        removed++;
      }
    }
    if (removed) {
      log.info(`Dropped ${removed} protocol definition(s) without a declaring peer`);
      this.state.scheduleSave();
    }
  }

  /**
   * Record `decls` on `peer` (hash only). A name the peer already declares is left alone (only `/set-protocol`
   * changes a declaration, so a heartbeat that raced a change cannot undo it), and so is a declaration whose hash
   * differs from the definition stored for the same `(name, version)`.
   */
  private mergeDecls(peer: Peer, decls: ProtocolDecl[]): boolean {
    let changed = false;
    for (const d of decls) {
      if (peer.protocols?.some((x) => x.name === d.name)) continue;
      const stored = this.state.protocols.get(`${d.name}@${d.version}`);
      if (stored && stored.hash !== d.hash) continue;
      peer.protocols = [...(peer.protocols ?? []), d];
      changed = true;
    }
    return changed;
  }

  /** A peer that registered here (not a mesh replica). Only those can heartbeat / rename. */
  private localPeer(id: string): Peer | undefined {
    const p = this.state.peers.get(id);
    return p && !p.origin ? p : undefined;
  }

  /**
   * Design 形82: `localPeer`, and when the caller sent its `pid` (with `hostname`) it must be the registration's own
   * process. A process whose registration was taken over gets "unknown peer" and registers again.
   */
  private ownPeer(id: string, pid?: number, hostname?: string): Peer | undefined {
    const p = this.localPeer(id);
    if (!p || pid === undefined) return p;
    return p.pid === pid && p.hostname === (hostname ?? "") ? p : undefined;
  }

  /**
   * Drop a peer. Wait ledger: entries where it waits are dropped silently (c); entries where it is waited for
   * give each watcher one `"peer_down"` notice with `reason`, then are dropped (d).
   */
  private removePeer(id: string, reason: PeerDownReason): void {
    const gone = this.state.peers.get(id);
    this.state.peers.delete(id);
    this.disconnected.delete(id);
    this.lastReq.delete(id);
    this.streamOpen.delete(id);
    this.opts.onPeerRemoved?.(id);
    // messages that can never be delivered or acknowledged (announced on /events = delivered, still unacked) are dropped;
    // a named peer's pull/push messages are held for its name instead (ping and peer_down are state notices: dropped)
    const keep = gone?.name ? this.state.messages.filter((m) => m.to_id === id && m.acknowledged === 0 && m.mode !== "ping" && m.mode !== PEER_DOWN_MODE && (!gone.origin || m.delivered === 0)) : [];
    // no destination: what is neither held for the name nor already forwarded to the replica's own broker is lost; its senders are told
    const keptIds = new Set(keep.map((m) => m.id));
    const dropped = this.state.messages.filter((m) => m.to_id === id && m.acknowledged === 0 && !keptIds.has(m.id) && !(gone?.origin && m.delivered !== 0));
    for (const m of this.state.messages) if (m.to_id === id) this.state.receipts.delete(m.id);
    this.state.messages = this.state.messages.filter((m) => !(m.to_id === id && m.acknowledged === 0));
    this.notifyDropped(gone, id, dropped);
    if (keep.length) {
      const at = new Date().toISOString();
      for (const m of keep) this.state.held.push({ name: gone!.name, held_at: at, message: m });
      this.pruneHeld();
    }
    if (this.state.watches.length === 0) return;
    const kept = [];
    for (const w of this.state.watches) {
      if (w.watcher_id === id) continue;
      if (w.target_id === id) {
        if (gone && this.state.peers.has(w.watcher_id)) this.notifyPeerDown(w.watcher_id, gone, reason);
        continue;
      }
      kept.push(w);
    }
    this.state.watches = kept;
  }

  /**
   * `set-name` takeover: the process registered as `fromId` lives on as `toId`. Drop `fromId` without `peer_down`;
   * its unacked messages go to `toId` (announced again on the new stream) and its watch entries (either side) move to
   * `toId`. Entries watching `toId` (the previous holder) stay: the holder counts as restarted. Entries where the
   * previous holder `toId` was the watcher are dropped: the new process did not ask for those `peer_down` notices.
   */
  private movePeer(fromId: string, toId: string): void {
    this.state.peers.delete(fromId);
    this.disconnected.delete(fromId);
    this.lastReq.delete(fromId);
    this.streamOpen.delete(fromId);
    this.opts.onPeerRemoved?.(fromId);
    for (const m of this.state.messages) {
      if (m.to_id === fromId && m.acknowledged === 0) {
        m.to_id = toId;
        m.delivered = 0;
      }
    }
    if (this.state.watches.length === 0) return;
    const kept: typeof this.state.watches = [];
    for (const w of this.state.watches) {
      if (w.watcher_id === toId) continue;
      const watcher_id = w.watcher_id === fromId ? toId : w.watcher_id;
      const target_id = w.target_id === fromId ? toId : w.target_id;
      if (watcher_id === target_id) continue;
      if (kept.some((k) => k.watcher_id === watcher_id && k.target_id === target_id)) continue;
      kept.push({ ...w, watcher_id, target_id });
    }
    this.state.watches = kept;
  }

  /** Takeover (design 形81): messages for `id` not acked by the previous process are announced again on the new stream. */
  private resetUnacked(id: string): void {
    for (const m of this.state.messages) if (m.to_id === id && m.acknowledged === 0) m.delivered = 0;
  }

  /** Queue a `"peer_down"` notice for `watcherId` about `target` (same shape as a ping, made by the broker). */
  private notifyPeerDown(watcherId: string, target: Peer, reason: PeerDownReason): void {
    const notice: PeerDownNotice = { reason, target_id: target.id, target_name: target.name, last_seen: target.last_seen };
    this.queue({
      id: this.state.nextMsgId++,
      from_id: target.id,
      from_name: target.name,
      ...(target.hostname ? { from_hostname: target.hostname } : {}),
      to_id: watcherId,
      text: JSON.stringify(notice),
      mode: PEER_DOWN_MODE,
      sent_at: new Date().toISOString(),
      delivered: 0,
      acknowledged: 0,
    });
    log.info(`peer_down (${reason}): ${target.name || target.id} -> watcher ${watcherId}`);
  }

  /** (a) a non-ping message from `fromId` reached `toId`: `toId` got its reply, drop the entry silently. */
  private clearWatchOnReply(toId: string, fromId: string, mode: string | undefined): void {
    if (mode === "ping" || this.state.watches.length === 0) return;
    this.state.watches = this.state.watches.filter((w) => !(w.watcher_id === toId && w.target_id === fromId));
  }

  // --- broker notices (read receipt, no destination) ---

  private static label(p: Peer | undefined, id: string): string {
    return p ? `${p.name || p.id}${p.hostname ? `@${p.hostname}` : ""}` : id;
  }

  /** Queue a notice from the broker itself for `peerId` (mode push: shown directly, never tracked by the read receipt). */
  private notify(peerId: string, text: string): void {
    this.queue({
      id: this.state.nextMsgId++,
      from_id: BROKER_FROM_ID,
      from_name: BROKER_FROM_NAME,
      to_id: peerId,
      text,
      mode: "push",
      sent_at: new Date().toISOString(),
      delivered: 0,
      acknowledged: 0,
    });
    this.state.scheduleSave();
    if (this.state.peers.get(peerId)?.origin) this.opts.onRemoteMessage?.();
  }

  /** No destination: the recipient `id` went away and these messages were dropped (not held for its name). One notice per sender that is still known. */
  private notifyDropped(peer: Peer | undefined, id: string, dropped: Message[]): void {
    const bySender = new Map<string, Message[]>();
    for (const m of dropped) {
      if (m.mode === "ping" || m.mode === PEER_DOWN_MODE || m.from_id === BROKER_FROM_ID || m.from_id === id) continue;
      if (!this.state.peers.has(m.from_id)) continue;
      bySender.set(m.from_id, [...(bySender.get(m.from_id) ?? []), m]);
    }
    for (const [from, list] of bySender) {
      this.notify(
        from,
        `宛先なし: ${BrokerHandlers.label(peer, id)} (${id}) が broker から居なくなったため、未開封のメッセージ ${list.length} 件（message_id ${list.map((m) => m.id).join(", ")}）を破棄しました。${NOTICE_TAIL}`
      );
    }
  }

  /** No destination at send time: `to` matches no peer id or name. The send itself is still answered with `ok: false`. */
  private notifyUnknownDestination(fromId: unknown, to: unknown): void {
    if (typeof fromId !== "string" || !this.state.peers.has(fromId)) return;
    this.notify(fromId, `宛先なし: "${String(to)}" 宛のメッセージは届けられませんでした（該当する peer がありません）。list_peers で宛先を確認してください。${NOTICE_TAIL}`);
  }

  /**
   * Read receipt. A pull message counts as opened when its recipient acknowledged it (`check_messages`), which
   * removes it from the store. For every pull message still held for a direct, alive peer: once per
   * `receiptIntervalMs` the recipient gets an open request (one notice per recipient and round), at most
   * `receiptMaxReminders` times; one interval after the last request the sender is told that it stayed unopened.
   * Messages waiting to be forwarded to another broker are watched there, not here.
   */
  checkReceipts(now: number = Date.now()): void {
    const interval = this.opts.receiptIntervalMs ?? DEFAULT_RECEIPT_INTERVAL_MS;
    if (!(interval > 0)) return;
    const max = this.opts.receiptMaxReminders ?? DEFAULT_RECEIPT_MAX_REMINDERS;
    const cutoff = BrokerHandlers.cutoff();
    const at = new Date(now).toISOString();
    const held = new Set<number>();
    const requests = new Map<string, { messages: Message[]; round: number }>();
    const reports: { to: string; text: string }[] = [];
    let changed = false;
    for (const m of this.state.messages) {
      held.add(m.id);
      if ((m.mode ?? "pull") !== "pull" || m.from_id === BROKER_FROM_ID) continue;
      const target = this.state.peers.get(m.to_id);
      if (!target || target.origin || target.last_seen < cutoff) continue;
      const track = this.state.receipts.get(m.id);
      if (track?.reported) continue;
      const last = Date.parse(track?.last_at ?? m.sent_at);
      if (Number.isFinite(last) && now - last < interval) continue;
      const reminders = track?.reminders ?? 0;
      changed = true;
      if (reminders < max) {
        this.state.receipts.set(m.id, { id: m.id, reminders: reminders + 1, last_at: at });
        const r = requests.get(m.to_id) ?? { messages: [], round: 0 };
        r.messages.push(m);
        r.round = Math.max(r.round, reminders + 1);
        requests.set(m.to_id, r);
        continue;
      }
      this.state.receipts.set(m.id, { id: m.id, reminders, last_at: at, reported: true });
      if (!this.state.peers.has(m.from_id)) continue; // "cli" or a sender that is gone: nobody to tell
      const head = m.text.length > 40 ? `${m.text.slice(0, 40)}…` : m.text;
      reports.push({
        to: m.from_id,
        text: `未開封: ${BrokerHandlers.label(target, m.to_id)} 宛のメッセージ（message_id ${m.id}、送信 ${m.sent_at}、「${head}」）は、開封依頼を ${max} 回送っても開封されませんでした。${NOTICE_TAIL}`,
      });
    }
    for (const id of [...this.state.receipts.keys()]) {
      if (!held.has(id)) {
        this.state.receipts.delete(id);
        changed = true;
      }
    }
    for (const [to, r] of requests) {
      const senders = [...new Set(r.messages.map((m) => m.from_name || m.from_id))].join(", ");
      this.notify(to, `開封依頼（${r.round}/${max} 回目）: 未開封のメッセージが ${r.messages.length} 件あります（from ${senders}）。check_messages で開封してください。${NOTICE_TAIL}`);
    }
    for (const r of reports) this.notify(r.to, r.text);
    if (requests.size || reports.length) log.info(`Read receipt: ${requests.size} open request(s), ${reports.length} unopened report(s)`);
    if (changed) this.state.scheduleSave();
  }

  /** Resolve a peer by id or unique name. */
  private resolvePeer(to: string): { peer: Peer; error?: undefined } | { peer?: undefined; error: string; notFound?: true } {
    const byId = this.state.peers.get(to);
    if (byId) return { peer: byId };
    const byName = [...this.state.peers.values()].filter((p) => p.name && p.name === to);
    if (byName.length === 1) return { peer: byName[0]! };
    if (byName.length > 1) {
      return {
        error: `Name "${to}" is ambiguous: ${byName.map((p) => `${p.id}@${p.hostname}`).join(", ")}`,
      };
    }
    return { error: `Peer "${to}" not found (no id or name matches)`, notFound: true };
  }

  private static generateId(): string {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    let id = "";
    for (let i = 0; i < 8; i++) id += chars[Math.floor(Math.random() * chars.length)];
    return id;
  }

  // --- channel-push (/events) ---

  /** Store a message and tell the event stream of its recipient (if one is open). */
  private queue(m: Message): void {
    // uid (#45): made here, by the broker that stores the message. A value that came with the message (mesh, or a
    // sender that set the field) is never taken over, so no sender can name a uid
    m.uid = newMessageUid();
    this.state.messages.push(m);
    this.opts.onQueued?.(m);
  }

  /** `/events` opened for `id`: false for an unknown (or replicated) peer. */
  streamOpened(id: string, pid?: number, hostname?: string): boolean {
    const p = this.ownPeer(id, pid, hostname);
    if (!p) return false;
    p.last_seen = new Date().toISOString();
    this.disconnected.delete(id);
    this.lastReq.set(id, Date.now());
    this.streamOpen.add(id);
    this.state.scheduleSave();
    return true;
  }

  /**
   * The `/events` stream of `id` closed (not replaced by its own reconnect, not broker shutdown): flag it.
   * The peer stays; a flag left `HEARTBEAT_TIMEOUT_MS` or longer makes `cleanStalePeers` drop it ("timeout").
   */
  streamClosed(id: string): void {
    this.streamOpen.delete(id);
    if (this.state.peers.has(id)) this.disconnected.set(id, Date.now());
  }

  /** When the disconnect flag of `id` was set (ms), or undefined when it has none. */
  disconnectedSince(id: string): number | undefined {
    return this.disconnected.get(id);
  }

  /** Messages for `id` that no stream or poll has handed out yet. */
  undeliveredFor(id: string): Message[] {
    return this.state.messages.filter((m) => m.to_id === id && m.delivered === 0);
  }

  /** A `message` event for `m` was written: it counts as delivered (fetch with `/get-buffered-messages`, then ack). */
  markDelivered(m: Message): void {
    if (m.delivered === 0) {
      m.delivered = 1;
      this.state.scheduleSave();
    }
  }

  // --- routes ---

  /**
   * Name uniqueness (0.14.0, design 00 chapter 7). `null` = no live holder, go on as before.
   * First request: mark the name and answer `NAME_PENDING`. The holder's heartbeat (or its origin's mesh sync)
   * drops the mark. The same request's retry: mark dropped = `NAME_TAKEN`; mark still there = take over the holder.
   */
  /**
   * Fast takeover: a direct holder that is surely gone. No `/events` stream is open, and nothing has come from it
   * (heartbeat, poll, stream open or close) for `FAST_TAKEOVER_MS`. A killed 0.12.3 client stops its 1 s poll; a killed
   * 0.13.1 / core client closes its stream. A live client has a stream open, or polls, or heartbeats within that time.
   */
  private isGoneFast(p: Peer, now: number): boolean {
    if (p.origin || this.streamOpen.has(p.id)) return false;
    const seen = Math.max(this.lastReq.get(p.id) ?? 0, this.disconnected.get(p.id) ?? 0, this.startedAt);
    return now - seen > FAST_TAKEOVER_MS;
  }

  private claimName(name: string | undefined, requester: string, selfId?: string): { conflict: NameConflict } | { takeover: Peer } | null {
    if (!name) return null;
    const now = Date.now();
    let mark = this.nameMarks.get(name);
    // 形86: a mark lives while its request may retry (twice retry_after_ms); an older one is dropped here (no timer)
    if (mark && now - mark.at > 2 * mark.retryMs) {
      this.nameMarks.delete(name);
      mark = undefined;
    }
    // 形85: a direct holder past the heartbeat timeout is not a live peer: drop it like the sweep, then go on as a new name
    const cutoff = BrokerHandlers.cutoff();
    for (const p of [...this.state.peers.values()]) {
      if (p.name === name && p.id !== selfId && !p.origin && !this.isAlive(p, cutoff)) {
        this.removePeer(p.id, "timeout");
        this.state.scheduleSave();
      }
    }
    // fast takeover: every direct holder of the name is gone (no stream, silent) and no live one is left: take it over now
    const holders = [...this.state.peers.values()].filter((p) => p.name === name && p.id !== selfId && this.isAlive(p, cutoff));
    const gone = holders.find((p) => this.isGoneFast(p, now));
    if (gone && holders.every((p) => p === gone || this.isGoneFast(p, now))) {
      this.nameMarks.delete(name);
      return { takeover: gone };
    }
    if (mark && mark.requester === requester) {
      const holder = this.state.peers.get(mark.holderId);
      if (mark.dropped) {
        this.nameMarks.delete(name);
        return { conflict: { ok: false, code: NAME_TAKEN, error: `${NAME_TAKEN}: the name "${name}" is held by a live peer` } };
      }
      if (!holder || holder.name !== name) {
        this.nameMarks.delete(name);
        return null;
      }
      const left = mark.at + mark.retryMs - now;
      if (left > 0) return { conflict: this.pending(name, left) };
      this.nameMarks.delete(name);
      return { takeover: holder };
    }
    const holder = [...this.state.peers.values()].find((p) => p.name === name && p.id !== selfId && this.isAlive(p, cutoff));
    if (!holder) {
      this.nameMarks.delete(name);
      return null;
    }
    // another request already waits on this name: it keeps the mark until it is dropped; this one waits out the mark's life (形86)
    if (mark && !mark.dropped && mark.holderId === holder.id) return { conflict: this.pending(name, Math.max(1, mark.at + 2 * mark.retryMs - now)) };
    // 形89: a replica's heartbeat reaches here with the next sync, so its holder gets one sync interval more
    const retryMs = holder.origin ? NAME_PENDING_RETRY_REPLICA_MS : NAME_PENDING_RETRY_MS;
    this.nameMarks.set(name, { at: now, requester, holderId: holder.id, dropped: false, retryMs });
    return { conflict: this.pending(name, retryMs) };
  }

  private pending(name: string, ms: number): NameConflict {
    return { ok: false, code: NAME_PENDING, retry_after_ms: ms, error: `${NAME_PENDING}: the name "${name}" is in use; retry after ${ms} ms` };
  }

  /** The holder `id` showed it is alive: drop the marks on its name. `seenAt` (形89, a replica): only marks set before that heartbeat. */
  private dropNameMarks(id: string, seenAt?: number): void {
    for (const m of this.nameMarks.values()) if (m.holderId === id && (seenAt === undefined || seenAt > m.at)) m.dropped = true;
  }

  register(body: RegisterRequest): RegisterResponse {
    // re-registration for same pid+hostname replaces the old entry (also a replicated copy of it: the session moved here)
    for (const p of [...this.state.peers.values()]) {
      if (p.pid === body.pid && p.hostname === body.hostname) this.removePeer(p.id, "unregistered");
    }
    // name uniqueness: checked after the same process's previous registration is gone (design 00 chapter 7)
    const claim = this.claimName(body.name, `reg:${body.pid}@${body.hostname ?? ""}`);
    if (claim && "conflict" in claim) return claim.conflict;
    if (claim) {
      // the retry found the mark still there: the previous holder's registration becomes this process's
      const prev = claim.takeover;
      const now = new Date().toISOString();
      delete prev.origin;
      delete prev.protocols; // the previous holder's declarations are not this process's
      Object.assign(prev, {
        pid: body.pid,
        hostname: body.hostname ?? "",
        cwd: body.cwd ?? "",
        git_root: body.git_root ?? null,
        tty: body.tty ?? null,
        summary: body.summary ?? "",
        registered_at: now,
        last_seen: now,
      });
      this.disconnected.delete(prev.id);
      this.lastReq.set(prev.id, Date.now());
      this.streamOpen.delete(prev.id);
      this.state.takenAt.set(prev.id, now); // 形88
      // the id stays, its process changes: the previous process's /events gets bye(replaced) (design 形80), so
      // pushes for the new process do not reach it before the new process connects its own stream
      this.opts.onPeerRemoved?.(prev.id);
      // the previous process did not ack them: the new process's stream announces them again (design 形81)
      this.resetUnacked(prev.id);
      // watch: entries watching prev.id stay (restarted); entries where the previous process watched are dropped (形83 = 形75)
      if (this.state.watches.length) this.state.watches = this.state.watches.filter((w) => w.watcher_id !== prev.id);
      if (body.protocols !== undefined) this.mergeDecls(prev, sanitizeDecls(body.protocols));
      this.deliverPending(prev);
      this.gcProtocols();
      this.state.scheduleSave();
      log.info(`name "${prev.name}": registration ${prev.id} taken over by pid ${body.pid}@${body.hostname ?? ""}`);
      return { id: prev.id };
    }
    const id = BrokerHandlers.generateId();
    const now = new Date().toISOString();
    this.state.peers.set(id, {
      id,
      name: body.name ?? "",
      pid: body.pid,
      hostname: body.hostname ?? "",
      cwd: body.cwd ?? "",
      git_root: body.git_root ?? null,
      tty: body.tty ?? null,
      summary: body.summary ?? "",
      registered_at: now,
      last_seen: now,
    });
    this.lastReq.set(id, Date.now());
    const peer = this.state.peers.get(id)!;
    if (body.protocols !== undefined) this.mergeDecls(peer, sanitizeDecls(body.protocols));
    this.deliverPending(peer);
    this.deliverHeld(peer);
    this.gcProtocols(); // the replaced registration of the same session may have been the only declarer
    this.state.scheduleSave();
    return { id };
  }

  heartbeat(body: HeartbeatRequest): HeartbeatResponse {
    const p = this.ownPeer(body.id, typeof body.pid === "number" ? body.pid : undefined, typeof body.hostname === "string" ? body.hostname : undefined);
    if (!p) return { ok: false, error: "unknown peer (re-register)" };
    p.last_seen = new Date().toISOString();
    this.lastReq.set(p.id, Date.now());
    this.dropNameMarks(p.id);
    if (body.protocols !== undefined) this.mergeDecls(p, sanitizeDecls(body.protocols));
    this.state.scheduleSave(); // keep last_seen fresh on disk so peers survive a broker restart
    // declarations of this peer whose body the broker does not hold: the client re-sends them with /set-protocol
    const resend = (p.protocols ?? []).filter((d) => !this.state.protocols.has(`${d.name}@${d.version}`)).map((d) => `${d.name}@${d.version}`);
    return resend.length ? { ok: true, resend } : { ok: true };
  }

  setSummary(body: SetSummaryRequest): SetSummaryResponse {
    const p = this.localPeer(body.id);
    if (!p) return { ok: false, error: "unknown peer" };
    p.summary = body.summary ?? "";
    this.state.scheduleSave();
    return { ok: true };
  }

  setName(body: SetNameRequest): SetNameResponse {
    const p = this.localPeer(body.id);
    if (!p) return { ok: false, error: "unknown peer" };
    const claim = body.name === p.name ? null : this.claimName(body.name, `id:${p.id}`, p.id);
    if (claim && "conflict" in claim) return claim.conflict;
    if (claim) {
      // the retry found the mark still there: the previous holder's registration becomes this process's
      const prev = claim.takeover;
      delete prev.origin;
      delete prev.protocols; // the previous holder's declarations are not this process's
      Object.assign(prev, {
        pid: p.pid,
        hostname: p.hostname,
        cwd: p.cwd,
        git_root: p.git_root,
        tty: p.tty,
        summary: p.summary,
        registered_at: p.registered_at,
        last_seen: new Date().toISOString(),
        ...(p.protocols ? { protocols: p.protocols } : {}),
      });
      this.disconnected.delete(prev.id);
      this.lastReq.set(prev.id, Date.now());
      this.streamOpen.delete(prev.id);
      // the previous process's /events of prev.id gets bye(replaced) before pushes move there (design 形80・形74)
      this.opts.onPeerRemoved?.(prev.id);
      this.resetUnacked(prev.id); // design 形81
      this.movePeer(p.id, prev.id);
      // 形88: other brokers move their copy of p.id to prev.id, and take prev.id as replaced by this process
      const at = new Date().toISOString();
      this.state.takenAt.set(prev.id, at);
      this.state.moves.push({ from: p.id, to: prev.id, at });
      this.deliverPending(prev);
      this.gcProtocols();
      this.state.scheduleSave();
      log.info(`name "${prev.name}": registration ${prev.id} taken over by ${p.id}`);
      return { ok: true, id: prev.id };
    }
    p.name = body.name ?? "";
    this.deliverPending(p);
    this.deliverHeld(p);
    this.state.scheduleSave();
    return { ok: true };
  }

  listPeers(body: ListPeersRequest): ListPeersResponse {
    const cutoff = BrokerHandlers.cutoff();
    let list = [...this.state.peers.values()].filter((p) => this.isAlive(p, cutoff));
    switch (body.scope) {
      case "host":
        if (body.hostname) list = list.filter((p) => p.hostname === body.hostname);
        break;
      case "directory":
        list = list.filter((p) => p.cwd === body.cwd);
        break;
      case "repo":
        list = body.git_root
          ? list.filter((p) => p.git_root === body.git_root)
          : list.filter((p) => p.cwd === body.cwd);
        break;
      default:
        // "all"
        break;
    }
    if (body.exclude_id) list = list.filter((p) => p.id !== body.exclude_id);
    if (body.protocol) {
      const { protocol, version } = body;
      list = list.filter((p) => p.protocols?.some((d) => d.name === protocol && (!version || d.version === version)));
    }
    // `origin` is mesh bookkeeping; clients see the plain 0.6.x peer shape
    return list.map(({ origin: _origin, ...p }) => p);
  }

  sendMessage(body: SendMessageRequest): SendMessageResponse {
    // fallback is leaving: do not accept a message that the in-flight handover snapshot cannot include
    if (this.state.draining) return { ok: false, error: "broker is handing over; retry against the permanent broker" };
    // a body-less message is never queued (issue #2: an old client sent a missing body as "undefined"); ping text may be empty
    const rawText: unknown = body.text;
    if (rawText !== undefined && typeof rawText !== "string") throw new BadRequestError("invalid text: expected a string");
    if (body.mode !== "ping" && (rawText === undefined || rawText === "")) throw new BadRequestError("invalid text: expected a non-empty string");
    // push is shown in full in the receiver's conversation, so its text is capped; nothing is stored when refused
    const tooLong = pushBodyError(body.mode, rawText as string | undefined);
    if (tooLong !== undefined) return { ok: false, error: tooLong, code: PUSH_BODY_TOO_LONG };
    // envelope (0.14.0, design 5.18): checked before anything is queued; not allowed on push
    let envelope: Envelope | undefined;
    if (body.envelope !== undefined) {
      if (body.mode === "push") return { ok: false, error: `${INVALID_ENVELOPE}: an envelope cannot be sent with mode "push"`, code: INVALID_ENVELOPE };
      const checked = checkEnvelope(body.envelope);
      if (!checked.ok) return { ok: false, error: checked.error, code: INVALID_ENVELOPE };
      envelope = checked.envelope;
    }
    const resolved = this.resolvePeer(body.to);
    if (resolved.error !== undefined) {
      if (resolved.notFound && body.mode !== "ping") this.notifyUnknownDestination(body.from_id, body.to);
      return { ok: false, error: resolved.error };
    }
    const { peer } = resolved;
    const mode = body.mode ?? "pull";
    if (mode !== "pull" && mode !== "push" && mode !== "ping") return { ok: false, error: `invalid mode: ${String(mode)}` };
    let meta: MessageMeta | undefined;
    if (body.meta !== undefined) {
      const checked = checkMeta(body.meta);
      if (!checked) return { ok: false, error: "invalid meta: expected {protocol: string, version: string}, each at most 128 characters" };
      meta = checked;
    }
    // the sender's host is kept in the message: the sender may unregister before the receiver looks it up
    const senderHost = body.from_id ? this.state.peers.get(body.from_id)?.hostname : undefined;
    const msg: Message = {
      id: this.state.nextMsgId++,
      from_id: body.from_id ?? "cli",
      from_name: body.from_name ?? "",
      ...(senderHost ? { from_hostname: senderHost } : {}),
      to_id: peer.id,
      text: body.text ?? "",
      mode,
      sent_at: new Date().toISOString(),
      delivered: 0,
      acknowledged: 0,
      ...(meta ? { meta } : {}),
      ...(envelope ? { envelope } : {}),
    };
    this.queue(msg);
    this.clearWatchOnReply(peer.id, msg.from_id, mode);
    this.state.scheduleSave();
    if (peer.origin) this.opts.onRemoteMessage?.();
    return { ok: true, to_id: peer.id, to_name: peer.name, message_id: msg.id };
  }

  pollMessages(body: PollMessagesRequest): PollMessagesResponse {
    if (this.localPeer(body.id)) this.lastReq.set(body.id, Date.now());
    const out = this.state.messages.filter((m) => m.to_id === body.id && m.delivered === 0);
    for (const m of out) m.delivered = 1;
    if (out.length) this.state.scheduleSave();
    return { messages: out };
  }

  acknowledgeMessages(body: AcknowledgeMessagesRequest): AcknowledgeMessagesResponse {
    const ids = new Set(body.message_ids ?? []);
    // acknowledged messages are dropped from the store
    const before = this.state.messages.length;
    this.state.messages = this.state.messages.filter((m) => {
      const hit = m.to_id === body.id && ids.has(m.id);
      if (hit) this.state.receipts.delete(m.id);
      return !hit;
    });
    if (this.state.messages.length !== before) this.state.scheduleSave();
    return { ok: true };
  }

  getBufferedMessages(body: GetBufferedMessagesRequest): GetBufferedMessagesResponse {
    return {
      messages: this.state.messages.filter(
        (m) => m.to_id === body.id && m.delivered === 1 && m.acknowledged === 0
      ),
    };
  }

  unregister(body: UnregisterRequest): UnregisterResponse {
    this.removePeer(body.id, "unregistered");
    this.gcProtocols();
    this.state.scheduleSave();
    return { ok: true };
  }

  // --- protocol registry ---

  private protocolError(code: ProtocolErrorCode, error: string, extra: Partial<ProtocolErrorResponse> = {}): ProtocolErrorResponse {
    return { ok: false, error, code, ...extra };
  }

  /**
   * `/set-protocol`. Order: unknown peer, definition shape / size (INVALID_DEFINITION, TOO_LARGE), hash
   * re-computation (HASH_MISMATCH), different hash for the same `(name, version)` (PROTOCOL_CONFLICT), held
   * definitions limit (LIMIT). The same hash again is a no-op success, so a client may re-send at will.
   */
  setProtocol(body: SetProtocolRequest): SetProtocolResponse {
    const peer = this.localPeer(body.id);
    if (!peer) return { ok: false, error: "unknown peer" };
    const checked = checkDefinition(body.name, body.version, body.definition);
    if (!checked.ok) return this.protocolError(checked.code, checked.error);
    const { name, version, definition } = body;
    const hash = protocolHash(definition.manifest, definition.doc);
    if (body.hash !== hash) {
      return this.protocolError("HASH_MISMATCH", `hash mismatch for ${name}@${version}: sent ${String(body.hash)}, computed ${hash}`);
    }
    this.gcProtocols(); // a definition nobody declares any more must not block a new one
    const key = `${name}@${version}`;
    const existing = this.state.protocols.get(key);
    if (existing && existing.hash !== hash) {
      const servers = this.serversOf(name, version).map((p) => `${p.name || p.id}@${p.hostname}`);
      return this.protocolError(
        "PROTOCOL_CONFLICT",
        `${key} is already registered with a different definition (hash ${existing.hash}, held by ${servers.join(", ") || "no server"}); every server of it must unset_protocol first`,
        { existing_hash: existing.hash, servers }
      );
    }
    if (!existing) {
      if (this.state.protocols.size >= PROTOCOL_MAX_STORED) {
        return this.protocolError("LIMIT", `this broker already holds ${PROTOCOL_MAX_STORED} protocol definitions (limit)`);
      }
      this.state.protocols.set(key, {
        name,
        version,
        hash,
        definition: { manifest: definition.manifest, doc: definition.doc, source: definition.source, ref: definition.ref },
        registered_at: new Date().toISOString(),
      });
    }
    // one version per name: a different version of the same name is replaced
    peer.protocols = [...(peer.protocols ?? []).filter((d) => d.name !== name), { name, version, hash }];
    this.gcProtocols();
    this.state.scheduleSave();
    return { ok: true };
  }

  /** `/unset-protocol`: drop one declaration by `name`, or all of the peer's. Succeeds with `removed: 0` when there was none. */
  unsetProtocol(body: UnsetProtocolRequest): UnsetProtocolResponse {
    const peer = this.localPeer(body.id);
    if (!peer) return { ok: false, error: "unknown peer" };
    if (body.name !== undefined && typeof body.name !== "string") return { ok: false, error: "invalid name" };
    const before = peer.protocols ?? [];
    const kept = body.name === undefined ? [] : before.filter((d) => d.name !== body.name);
    const removed = before.length - kept.length;
    if (kept.length) peer.protocols = kept;
    else delete peer.protocols;
    if (removed) {
      this.gcProtocols();
      this.state.scheduleSave();
    }
    return { ok: true, removed };
  }

  /** `/get-protocol`: the stored definition of `name` at `version`, or at the highest held version. No round trip to any server. */
  getProtocol(body: GetProtocolRequest): GetProtocolResponse {
    if (typeof body.name !== "string" || !body.name) return this.protocolError("PROTOCOL_NOT_FOUND", "protocol name is required", { versions: [] });
    this.gcProtocols(); // a definition whose servers are gone must not be served
    const held = [...this.state.protocols.values()].filter((sp) => sp.name === body.name);
    held.sort((a, b) => compareVersions(b.version, a.version) || (a.registered_at < b.registered_at ? 1 : -1));
    const versions = held.map((sp) => sp.version);
    const found = body.version === undefined ? held[0] : held.find((sp) => sp.version === body.version);
    if (!found) {
      const what = body.version === undefined ? `"${body.name}"` : `"${body.name}" version "${body.version}"`;
      return this.protocolError("PROTOCOL_NOT_FOUND", `Protocol ${what} not found (registered versions: ${versions.join(", ") || "none"})`, { versions });
    }
    return { ok: true, protocol: found, servers: this.serversOf(found.name, found.version).length };
  }

  /** Route table of the protocol registry in `PROTOCOL_ROUTES` order. */
  protocolRoutes(): { [R in ProtocolRoute]: (body: ProtocolRouteMap[R]["request"]) => ProtocolRouteMap[R]["response"] } {
    return {
      "/set-protocol": (b) => this.setProtocol(b),
      "/unset-protocol": (b) => this.unsetProtocol(b),
      "/get-protocol": (b) => this.getProtocol(b),
    };
  }

  // --- wait ledger ---

  /** `/watch`: `id` waits for a reply from `target` (id or unique name, resolved like `/send-message`). The same pair is held once. */
  watch(body: WatchRequest): WatchResponse {
    if (!this.localPeer(body.id)) return { ok: false, error: "unknown peer" };
    const resolved = this.resolvePeer(body.target);
    if (resolved.error !== undefined) return { ok: false, error: resolved.error };
    const { peer } = resolved;
    // a peer cannot wait for itself: its own message would count as the reply, and its leaving has no one to tell
    if (peer.id === body.id) return { ok: false, error: "cannot watch yourself" };
    if (!this.state.watches.some((w) => w.watcher_id === body.id && w.target_id === peer.id)) {
      this.state.watches.push({ watcher_id: body.id, target_id: peer.id });
      this.state.scheduleSave();
    }
    return { ok: true, target_id: peer.id, target_name: peer.name };
  }

  /** `/unwatch`: drop `id`'s entries for `target` (an id, or the name of a held peer). Succeeds with `removed: 0` when there was none. */
  unwatch(body: UnwatchRequest): UnwatchResponse {
    const ids = new Set<string>([body.target]);
    for (const p of this.state.peers.values()) if (p.name && p.name === body.target) ids.add(p.id);
    const before = this.state.watches.length;
    this.state.watches = this.state.watches.filter((w) => !(w.watcher_id === body.id && ids.has(w.target_id)));
    const removed = before - this.state.watches.length;
    if (removed) this.state.scheduleSave();
    return { ok: true, removed };
  }

  /** Route table of the wait ledger in `WATCH_ROUTES` order. */
  watchRoutes(): { [R in WatchRoute]: (body: WatchRouteMap[R]["request"]) => WatchRouteMap[R]["response"] } {
    return {
      "/watch": (b) => this.watch(b),
      "/unwatch": (b) => this.unwatch(b),
    };
  }

  // --- relay from a fallback broker ---

  /** Queue a message for `peerId` exactly like `sendMessage` does. Remembers `mesh_key` so a retry is a duplicate. */
  private enqueue(peerId: string, m: RelayedMessage): void {
    const meta = m.meta === undefined ? null : checkMeta(m.meta);
    // a bad envelope is dropped (like a bad meta); the message itself is still queued
    const env = m.envelope === undefined ? null : checkEnvelope(m.envelope);
    const envelope = env?.ok ? env.envelope : undefined;
    if (env && !env.ok) log.warn(`relay: dropped the envelope of a message from ${m.from_id} (message kept): ${env.error}`);
    this.queue({
      id: this.state.nextMsgId++,
      from_id: m.from_id,
      from_name: m.from_name,
      to_id: peerId,
      text: m.text,
      mode: m.mode ?? "pull",
      sent_at: m.sent_at,
      delivered: 0,
      acknowledged: 0,
      ...(m.mesh_key ? { mesh_key: m.mesh_key } : {}),
      ...(meta ? { meta } : {}),
      ...(envelope ? { envelope } : {}),
    });
    this.rememberRelayKey(m.mesh_key);
  }

  /** True when this broker already accepted `key` (queued, pending, or remembered after delivery). */
  private relaySeen(key: string | undefined): boolean {
    if (!key) return false;
    // held too: a relayed message that moved to held keeps its key after relayKeys (capped) has forgotten it
    return this.state.relayKeys.includes(key) || this.state.messages.some((x) => x.mesh_key === key) || this.state.pending.some((x) => x.mesh_key === key) || this.state.held.some((h) => h.message.mesh_key === key);
  }

  private rememberRelayKey(key: string | undefined): void {
    if (!key || this.state.relayKeys.includes(key)) return;
    this.state.relayKeys.push(key);
    if (this.state.relayKeys.length > 4000) this.state.relayKeys.splice(0, this.state.relayKeys.length - 4000);
  }

  /** Give `peer` the relayed messages that were waiting for its name. */
  private deliverPending(peer: Peer): void {
    if (!peer.name || this.state.pending.length === 0) return;
    const mine = (r: RelayedMessage) => r.to_name === peer.name && (!r.to_hostname || r.to_hostname === peer.hostname);
    const hits = this.state.pending.filter(mine);
    if (hits.length === 0) return;
    for (const r of hits) this.enqueue(peer.id, r);
    this.state.pending = this.state.pending.filter((r) => !mine(r));
    log.info(`Delivered ${hits.length} relayed message(s) to ${peer.name} (${peer.id})`);
  }

  /**
   * `/relay-messages`: undelivered messages of a fallback broker. Peer ids are broker-local, so the
   * recipient is addressed by name (and hostname). A recipient that is not registered yet (its client
   * moves over only after the fallback exits) gets the message when it registers.
   */
  relayMessages(body: RelayMessagesRequest): RelayMessagesResponse {
    const res: RelayMessagesResponse = { ok: true, delivered: 0, queued: 0, dropped: 0 };
    // Per-item results only when the sender sent mesh_key. Older callers (and the existing tests) compare the count object exactly; a broker that omits items cannot say which item failed.
    const wantItems = (body.messages ?? []).some((m) => typeof m.mesh_key === "string" && m.mesh_key.length > 0);
    if (wantItems) res.items = [];
    const cutoff = BrokerHandlers.cutoff();
    for (const m of body.messages ?? []) {
      if (this.relaySeen(m.mesh_key)) {
        res.items?.push("duplicate");
        continue;
      }
      if (!m.to_name) {
        res.dropped++;
        res.items?.push("dropped");
        continue;
      }
      let cands = [...this.state.peers.values()].filter((p) => p.name === m.to_name && this.isAlive(p, cutoff));
      if (m.to_hostname && cands.some((p) => p.hostname === m.to_hostname)) cands = cands.filter((p) => p.hostname === m.to_hostname);
      if (cands.length === 1) {
        this.enqueue(cands[0]!.id, m);
        res.delivered++;
        res.items?.push("delivered");
      } else {
        this.state.pending.push({ ...m, queued_at: new Date().toISOString(), relay_id: newRelayId() });
        this.rememberRelayKey(m.mesh_key);
        res.queued++;
        res.items?.push("queued");
      }
    }
    this.state.scheduleSave();
    log.info(`Relay: ${res.delivered} delivered, ${res.queued} queued, ${res.dropped} dropped`);
    return res;
  }

  // --- mesh (permanent broker sync) ---

  /** Live peers that registered with this broker directly. */
  meshLocalPeers(): Peer[] {
    const cutoff = BrokerHandlers.cutoff();
    return [...this.state.peers.values()].filter((p) => !p.origin && this.isAlive(p, cutoff));
  }

  /**
   * Design 形97 (3)(4): drop `moved` and `taken_at` entries older than the longer of 10 min and `meshPeerTtlMs`
   * (and `taken_at` of ids that are no longer direct peers). True when something was dropped.
   */
  private pruneTakeovers(): boolean {
    const keepFrom = Date.now() - Math.max(MESH_MOVED_KEEP_MS, this.opts.meshPeerTtlMs ?? DEFAULT_MESH_PEER_TTL_MS);
    const before = this.state.moves.length + this.state.takenAt.size;
    this.state.moves = this.state.moves.filter((m) => Date.parse(m.at) >= keepFrom);
    for (const [id, at] of this.state.takenAt) if (!(Date.parse(at) >= keepFrom) || !this.localPeer(id)) this.state.takenAt.delete(id);
    return this.state.moves.length + this.state.takenAt.size !== before;
  }

  /** Design 形88: recent takeovers for the mesh sync (`moved`; `taken_at` of direct peers), pruned as in `pruneTakeovers`. */
  meshTakeovers(): { moved?: MeshMove[]; taken_at?: Record<string, string> } {
    if (this.pruneTakeovers()) this.state.scheduleSave();
    const taken_at = Object.fromEntries(this.state.takenAt);
    return { ...(this.state.moves.length ? { moved: [...this.state.moves] } : {}), ...(Object.keys(taken_at).length ? { taken_at } : {}) };
  }

  /** Undelivered messages addressed to peers replicated from `origin` (to be forwarded there). */
  meshOutbox(origin: string): Message[] {
    return this.state.messages.filter((m) => {
      if (m.delivered !== 0) return false;
      return this.state.peers.get(m.to_id)?.origin === origin;
    });
  }

  /** Drop messages the other broker took over. */
  meshDrop(ids: number[]): void {
    if (!ids.length) return;
    const gone = new Set(ids);
    this.state.messages = this.state.messages.filter((m) => !gone.has(m.id));
    this.state.scheduleSave();
  }

  /** Replace everything held for `origin` by `peers` and note that `origin` is alive. */
  meshApplyPeers(origin: string, peers: Peer[], moved?: MeshMove[], takenAt?: Record<string, string>): void {
    const now = new Date().toISOString();
    this.state.originSeen.set(origin, Date.now());
    // 形89: a replica's sign of life is its holder's heartbeat time the origin carries (`last_seen`), not the sync itself
    for (const p of peers) {
      const seen = typeof p.last_seen === "string" ? Date.parse(p.last_seen) : NaN;
      if (Number.isFinite(seen)) this.dropNameMarks(p.id, seen);
    }
    // 形88: an id the origin dropped by a name takeover moves (no peer_down; watches and unsent messages follow)
    const listed = new Set(peers.map((p) => p.id));
    for (const m of Array.isArray(moved) ? moved : []) {
      if (!m || typeof m.from !== "string" || typeof m.to !== "string" || !listed.has(m.to)) continue;
      if (this.state.peers.get(m.from)?.origin !== origin) continue;
      this.movePeer(m.from, m.to);
    }
    const incoming = new Set<string>();
    const newcomers: string[] = [];
    for (const p of peers) {
      const local = this.state.peers.get(p.id);
      const theirs = takenAt && typeof takenAt[p.id] === "string" ? Date.parse(takenAt[p.id]!) : NaN;
      if (local && !local.origin && theirs > Date.parse(this.state.takenAt.get(p.id) ?? local.registered_at)) {
        // 形88: the origin's takeover is newer than our direct registration: ours becomes its copy (no peer_down);
        // messages queued for it go to the origin (meshOutbox), the old process's stream is closed
        this.state.takenAt.delete(p.id);
        this.disconnected.delete(p.id);
        this.lastReq.delete(p.id);
        this.streamOpen.delete(p.id);
        this.opts.onPeerRemoved?.(p.id);
        for (const m of this.state.messages) if (m.to_id === p.id && m.acknowledged === 0) m.delivered = 0;
        if (this.state.watches.length) this.state.watches = this.state.watches.filter((w) => w.watcher_id !== p.id);
        this.state.peers.delete(p.id);
      }
      if (local && !local.origin && this.state.peers.has(p.id)) continue; // id clash with a direct peer (e.g. a replica whose name was taken over here, keeping its id): ours wins
      // the same session registered here after failing over: drop the stale copy
      const moved = [...this.state.peers.values()].some((q) => !q.origin && q.pid === p.pid && q.hostname === p.hostname);
      if (moved) continue;
      incoming.add(p.id);
      const isNew = !this.state.peers.has(p.id);
      this.state.peers.set(p.id, { ...p, origin, last_seen: now });
      if (isNew) newcomers.push(p.id);
    }
    // 形103: a replica another origin lists now (a takeover moved it there) is no longer waiting on a drop
    for (const id of [...this.dropWaits.keys()]) {
      const w = this.dropWaits.get(id)!;
      const cur = this.state.peers.get(id);
      if (!cur || cur.origin !== w.origin) this.dropWaits.delete(id);
      else if (incoming.has(id)) this.dropWaits.delete(id); // listed again by the origin itself
      else if (origin !== w.origin) w.waiting.delete(origin);
    }
    for (const p of [...this.state.peers.values()]) {
      // the origin does not tell why a peer left its list; it lists only alive peers, so a missing one counts as "timeout"
      if (p.origin === origin && !incoming.has(p.id)) {
        if (this.dropWaits.has(p.id)) continue;
        // 形103: with 3+ brokers the id may have moved to another broker's copy (takeover there) that we have not heard of yet:
        // wait until every other live origin has synced since (or the grace ends) before treating it as gone
        const others = [...this.state.originSeen].filter(([o, at]) => o !== origin && Date.now() - at <= MESH_DROP_GRACE_MS).map(([o]) => o);
        if (others.length) {
          this.dropWaits.set(p.id, { origin, waiting: new Set(others), since: Date.now() });
          continue;
        }
        this.removePeer(p.id, "timeout");
      }
    }
    for (const [id, w] of [...this.dropWaits]) {
      if (w.waiting.size === 0 || Date.now() - w.since > MESH_DROP_GRACE_MS) {
        this.dropWaits.delete(id);
        if (this.state.peers.get(id)?.origin === w.origin) this.removePeer(id, "timeout");
      }
    }
    // after the removals: a name that moved from one origin to another is held first, then handed to the new copy
    for (const id of newcomers) {
      const np = this.state.peers.get(id);
      if (np) this.deliverHeld(np);
    }
    this.gcProtocols();
    this.state.scheduleSave();
  }

  /** Definitions declared by this broker's direct, alive peers (what a mesh sync sends). */
  meshLocalProtocols(): StoredProtocol[] {
    const out = new Map<string, StoredProtocol>();
    for (const p of this.meshLocalPeers()) {
      for (const d of p.protocols ?? []) {
        const key = `${d.name}@${d.version}`;
        const sp = this.state.protocols.get(key);
        if (sp && sp.hash === d.hash) out.set(key, sp);
      }
    }
    return [...out.values()];
  }

  /**
   * Take over definitions another broker's direct peers declare. Only a definition that a peer we now hold
   * declares with the same hash is stored (the rest would be collected at once). A `(name, version)` we already
   * hold with another hash stays as it is (ours wins) and the received one is dropped with a warning.
   */
  meshApplyProtocols(from: string, protocols: StoredProtocol[]): void {
    let added = false;
    for (const sp of protocols) {
      const checked = checkDefinition(sp?.name, sp?.version, sp?.definition);
      if (!checked.ok) {
        log.warn(`mesh: dropped protocol from ${from}: ${checked.error}`);
        continue;
      }
      const hash = protocolHash(sp.definition.manifest, sp.definition.doc);
      if (hash !== sp.hash) {
        log.warn(`mesh: dropped protocol ${sp.name}@${sp.version} from ${from}: hash mismatch`);
        continue;
      }
      const key = `${sp.name}@${sp.version}`;
      const mine = this.state.protocols.get(key);
      if (mine) {
        if (mine.hash !== hash && !this.warnedProtocolConflicts.has(`${key}:${hash}`)) {
          this.warnedProtocolConflicts.add(`${key}:${hash}`);
          log.warn(`mesh: protocol ${key} from ${from} differs from the one held here (${hash} vs ${mine.hash}); keeping ours`);
        }
        continue;
      }
      if (this.state.protocols.size >= PROTOCOL_MAX_STORED) {
        log.warn(`mesh: dropped protocol ${key} from ${from}: ${PROTOCOL_MAX_STORED} definitions held (limit)`);
        continue;
      }
      if (!this.serversOf(sp.name, sp.version).some((p) => p.protocols?.some((d) => d.name === sp.name && d.version === sp.version && d.hash === hash))) continue;
      this.state.protocols.set(key, {
        name: sp.name,
        version: sp.version,
        hash,
        definition: { manifest: sp.definition.manifest, doc: sp.definition.doc, source: sp.definition.source, ref: sp.definition.ref },
        registered_at: typeof sp.registered_at === "string" ? sp.registered_at : new Date().toISOString(),
      });
      added = true;
    }
    if (added) this.state.scheduleSave();
  }

  /** Take over messages forwarded by broker `from`; returns the sender-side ids to drop (duplicates count as taken). */
  meshAccept(from: string, messages: Message[]): number[] {
    const accepted: number[] = [];
    for (const m of messages) {
      const target = this.state.peers.get(m.to_id);
      if (!target || target.origin) continue;
      const key = `${from}:${m.id}`;
      // relayKeys covers a restart and a fallback handover of the same logical message
      const dup = this.recentMeshKeys.has(key) || this.state.relayKeys.includes(key) || this.state.messages.some((x) => x.mesh_key === key) || this.state.pending.some((x) => x.mesh_key === key) || this.state.held.some((h) => h.message.mesh_key === key);
      if (!dup) {
        // envelope (design 5.18): the same check as /send-message; a bad one is dropped and the message is queued without it
        const { envelope: rawEnvelope, ...rest } = m;
        const env = rawEnvelope === undefined ? null : checkEnvelope(rawEnvelope);
        if (env && !env.ok) log.warn(`mesh: dropped the envelope of message ${key} (message kept): ${env.error}`);
        this.queue({ ...rest, ...(env?.ok ? { envelope: env.envelope } : {}), id: this.state.nextMsgId++, delivered: 0, acknowledged: 0, mesh_key: key });
        this.recentMeshKeys.add(key);
        // same identity the fallback relay uses (`<origin broker id>:<id there>`), so a later relay or a restart does not deliver it again
        this.rememberRelayKey(key);
        this.clearWatchOnReply(m.to_id, m.from_id, m.mode);
        if (this.recentMeshKeys.size > MESH_KEY_MEMORY) this.recentMeshKeys.delete(this.recentMeshKeys.values().next().value!);
      }
      accepted.push(m.id);
    }
    if (accepted.length) this.state.scheduleSave();
    return accepted;
  }

  /** Inbound `/mesh/sync`. */
  meshSync(body: MeshSyncRequest): MeshSyncResponse {
    if (!body.from) throw new Error("mesh sync: missing from");
    // listed itself in the member list: answer with our id so the sender sees it is talking to itself
    if (body.from === this.opts.id) return { id: body.from, peers: [], accepted: [] };
    this.meshApplyPeers(body.from, body.peers ?? [], body.moved, body.taken_at);
    this.meshApplyProtocols(body.from, body.protocols ?? []);
    const accepted = this.meshAccept(body.from, body.messages ?? []);
    const protocols = this.meshLocalProtocols();
    return { id: this.opts.id ?? "", peers: this.meshLocalPeers(), accepted, ...(protocols.length ? { protocols } : {}), ...this.meshTakeovers() };
  }

  /** Route table in `BROKER_POST_ROUTES` order. */
  routes(): { [R in BrokerPostRoute]: (body: BrokerRequest<R>) => BrokerResponse<R> } {
    return {
      "/register": (b) => this.register(b),
      "/heartbeat": (b) => this.heartbeat(b),
      "/set-summary": (b) => this.setSummary(b),
      "/set-name": (b) => this.setName(b),
      "/list-peers": (b) => this.listPeers(b),
      "/send-message": (b) => this.sendMessage(b),
      "/poll-messages": (b) => this.pollMessages(b),
      "/acknowledge-messages": (b) => this.acknowledgeMessages(b),
      "/get-buffered-messages": (b) => this.getBufferedMessages(b),
      "/unregister": (b) => this.unregister(b),
    };
  }
}
