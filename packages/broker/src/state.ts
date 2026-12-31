import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import type { MeshMove, Message, Peer, RelayedMessage, StoredProtocol } from "@unagents/messenger-protocol";
import { log } from "./log.js";

/**
 * On-disk shape of `~/.agent-messenger/broker.json` (written by core 0.4.0
 * `legacy/src/broker.js`). Not part of the protocol package — broker-private.
 */
export interface BrokerStateFile {
  /** Read receipt bookkeeping of unopened pull messages (absent when none is tracked, and in files written before the read receipt). */
  receipts?: ReceiptTrack[];
  peers: Peer[];
  messages: Message[];
  nextMsgId: number;
  /** Relayed messages waiting for their recipient to register (absent in files written before the fallback relay). */
  pending?: PendingRelay[];
  /** Protocol definitions (absent in files written before the protocol registry, or when none is held). */
  protocols?: StoredProtocol[];
  /** Wait ledger: who waits for a reply from whom (absent when empty or in older files). */
  watches?: Watch[];
  /** Design 形97 (1): name takeovers that dropped an id (形88 `moved`; absent when empty or in older files). */
  moves?: MeshMove[];
  /** Unacked pull/push messages of peers that left while named, kept per name (absent when empty or in older files). */
  held?: HeldMessage[];
  /** Design 形97 (1): when a takeover gave a direct peer its current process (形88 `taken_at`; id -> ISO time). */
  taken_at?: Record<string, string>;
  /** Relay identities already accepted (`<broker id>:<message id>`). Absent on older files. */
  relay_keys?: string[];
}

/** One wait-ledger entry: `watcher_id` waits for a reply from `target_id`. */
export interface Watch {
  watcher_id: string;
  target_id: string;
}

/** An unacked message of a named peer that left; handed to the next registration of the same name with id, sender, sent_at and text unchanged. */
export interface HeldMessage {
  name: string;
  /** ISO 8601; the retention period counts from here (also across a broker restart). */
  held_at: string;
  message: Message;
}

/** A message relayed from a fallback broker whose recipient has not registered here yet. */
export interface PendingRelay extends RelayedMessage {
  /** ISO 8601; pending items older than the TTL are dropped. */
  queued_at: string;
  /**
   * Broker-private id of this pending row, minted once and persisted (absent in files written before it; `load` mints it).
   * A handover derives the row's `mesh_key` from it, so a retry sends the same key. Never sent on the wire.
   */
  relay_id?: string;
}

/** A new id for a pending row (random, unique within this broker's state). */
export function newRelayId(): string {
  return randomBytes(12).toString("hex");
}

/** A new `uid` for a message (random). Made once by the broker that stores the message, persisted, and kept while the message is held for a name (#45). */
export function newMessageUid(): string {
  return randomBytes(16).toString("hex");
}

/** True for a `uid` this broker made. */
export function isMessageUid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
}

/**
 * In-memory peer / message store with a debounced JSON snapshot.
 *
 * Persistence is done with `node:fs` (not unstorage) so the file is written
 * exactly like the JavaScript broker: `JSON.stringify(state, null, 1)` to
 * `<file>.tmp`, then an atomic rename over `<file>`.
 */
export class BrokerState {
  readonly peers = new Map<string, Peer>();
  messages: Message[] = [];
  nextMsgId = 1;
  pending: PendingRelay[] = [];
  /** Held messages by recipient name (kept per name until re-registered, expired or over the limits). */
  held: HeldMessage[] = [];
  /** Wait ledger (`/watch`); one entry per `(watcher_id, target_id)` pair. */
  watches: Watch[] = [];
  /** Protocol definitions by `"name@version"`. Kept while at least one alive peer declares them (see `BrokerHandlers.gcProtocols`). */
  readonly protocols = new Map<string, StoredProtocol>();
  /** Mesh: when each origin broker last synced with us (ms epoch, memory only). Replicated peers live as long as this is fresh. */
  readonly originSeen = new Map<string, number>();
  /** Design 形88・形97: name takeovers that dropped an id (sent in the mesh sync; pruned by `BrokerHandlers`). */
  moves: MeshMove[] = [];
  /** Design 形88・形97: when a takeover gave a direct peer its current process (id -> ISO time). */
  readonly takenAt = new Map<string, string>();
  /** Read receipt bookkeeping by message id (see `BrokerHandlers.checkReceipts`). */
  readonly receipts = new Map<number, ReceiptTrack>();
  /** Relay `mesh_key`s already accepted. Capped; persisted so a restart does not deliver the same relay twice. */
  relayKeys: string[] = [];
  /** Set while a fallback is in the last step before exit. New sends are refused (retriable), not accepted. */
  draining = false;

  private saveTimer: NodeJS.Timeout | null = null;

  constructor(readonly file: string) {}

  /** Read the snapshot if present. A missing or unreadable file starts empty. */
  load(): void {
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<BrokerStateFile>;
      for (const p of raw.peers ?? []) {
        this.peers.set(p.id, p);
        // replicated peers get a fresh grace period after a restart
        if (p.origin) this.originSeen.set(p.origin, Date.now());
      }
      // a message stored before `uid` existed (or with a value this broker did not make) gets one here, once (#45)
      let mintedUid = false;
      const withUid = (m: Message): Message => {
        if (!m || typeof m !== "object" || isMessageUid(m.uid)) return m;
        mintedUid = true;
        return { ...m, uid: newMessageUid() };
      };
      this.messages = (raw.messages ?? []).map(withUid);
      this.nextMsgId = raw.nextMsgId ?? 1;
      let mintedRelayId = false;
      this.pending = (raw.pending ?? []).map((p) => {
        if (!p || typeof p !== "object") return p;
        if (typeof p.relay_id === "string" && p.relay_id.length > 0) return p;
        mintedRelayId = true;
        return { ...p, relay_id: newRelayId() };
      });
      for (const r of Array.isArray(raw.receipts) ? raw.receipts : []) {
        if (r && typeof r.id === "number" && typeof r.reminders === "number") this.receipts.set(r.id, r);
      }
      this.held = (Array.isArray(raw.held) ? raw.held : []).filter(
        (h) => h && typeof h.name === "string" && typeof h.held_at === "string" && h.message && typeof h.message.id === "number"
      );
      for (const h of this.held) h.message = withUid(h.message);
      // a pair whose watcher or target is no longer a peer can never fire or be cleared, so it is dropped
      this.watches = (raw.watches ?? []).filter(
        (w) =>
          w &&
          typeof w.watcher_id === "string" &&
          typeof w.target_id === "string" &&
          this.peers.has(w.watcher_id) &&
          this.peers.has(w.target_id)
      );
      this.moves = (Array.isArray(raw.moves) ? raw.moves : []).filter(
        (m) => m && typeof m.from === "string" && typeof m.to === "string" && typeof m.at === "string"
      );
      for (const [id, at] of Object.entries(raw.taken_at && typeof raw.taken_at === "object" ? raw.taken_at : {})) {
        if (typeof at === "string") this.takenAt.set(id, at);
      }
      this.relayKeys = (Array.isArray(raw.relay_keys) ? raw.relay_keys : []).filter((k) => typeof k === "string").slice(-4000);
      for (const sp of raw.protocols ?? []) {
        if (sp && typeof sp.name === "string" && typeof sp.version === "string") this.protocols.set(`${sp.name}@${sp.version}`, sp);
      }
      if (mintedRelayId || mintedUid) this.saveNow();
      log.info(
        `Loaded state from ${this.file} (${this.peers.size} peer(s), ${this.messages.length} message(s)${this.protocols.size ? `, ${this.protocols.size} protocol(s)` : ""})`
      );
    } catch {
      // no state yet
    }
  }

  /** Snapshot to disk after 200 ms; repeated calls inside the window coalesce. */
  scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 200);
  }

  /** Write the snapshot immediately (also cancels a pending debounced save). */
  saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      const snapshot: BrokerStateFile = {
        peers: [...this.peers.values()],
        messages: this.messages,
        nextMsgId: this.nextMsgId,
        ...(this.pending.length ? { pending: this.pending } : {}),
        ...(this.protocols.size ? { protocols: [...this.protocols.values()] } : {}),
        ...(this.held.length ? { held: this.held } : {}),
        ...(this.watches.length ? { watches: this.watches } : {}),
        ...(this.moves.length ? { moves: this.moves } : {}),
        ...(this.takenAt.size ? { taken_at: Object.fromEntries(this.takenAt) } : {}),
        ...(this.receipts.size ? { receipts: [...this.receipts.values()] } : {}),
        ...(this.relayKeys.length ? { relay_keys: this.relayKeys } : {}),
      };
      writeFileSync(tmp, JSON.stringify(snapshot, null, 1));
      renameSync(tmp, this.file);
    } catch (e) {
      log.warn(`Save failed: ${(e as Error).message}`);
    }
  }

  /** True when a debounced save is still pending. */
  get savePending(): boolean {
    return this.saveTimer !== null;
  }
}

/** Read receipt: how often the recipient of pull message `id` was asked to open it. Broker-private. */
export interface ReceiptTrack {
  /** `Message.id` */
  id: number;
  /** Open requests sent to the recipient so far. */
  reminders: number;
  /** ISO 8601; when the last open request (or the final report) was sent. */
  last_at: string;
  /** The sender was told that the message stayed unopened; nothing more is sent for it. */
  reported?: true;
}
