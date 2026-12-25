import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Message, Peer, RelayedMessage, StoredProtocol } from "@unagents/messenger-protocol";
import { log } from "./log.js";

/**
 * On-disk shape of `~/.agent-messenger/broker.json` (written by core 0.4.0
 * `legacy/src/broker.js`). Not part of the protocol package — broker-private.
 */
export interface BrokerStateFile {
  peers: Peer[];
  messages: Message[];
  nextMsgId: number;
  /** Relayed messages waiting for their recipient to register (absent in files written before the fallback relay). */
  pending?: PendingRelay[];
  /** Protocol definitions (absent in files written before the protocol registry, or when none is held). */
  protocols?: StoredProtocol[];
  /** Read receipt bookkeeping of unopened pull messages (absent when none is tracked, and in files written before the read receipt). */
  receipts?: ReceiptTrack[];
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

/** A message relayed from a fallback broker whose recipient has not registered here yet. */
export interface PendingRelay extends RelayedMessage {
  /** ISO 8601; pending items older than the TTL are dropped. */
  queued_at: string;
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
  /** Protocol definitions by `"name@version"`. Kept while at least one alive peer declares them (see `BrokerHandlers.gcProtocols`). */
  readonly protocols = new Map<string, StoredProtocol>();
  /** Mesh: when each origin broker last synced with us (ms epoch, memory only). Replicated peers live as long as this is fresh. */
  readonly originSeen = new Map<string, number>();
  /** Read receipt bookkeeping by message id (see `BrokerHandlers.checkReceipts`). */
  readonly receipts = new Map<number, ReceiptTrack>();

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
      this.messages = raw.messages ?? [];
      this.nextMsgId = raw.nextMsgId ?? 1;
      this.pending = raw.pending ?? [];
      for (const r of raw.receipts ?? []) {
        if (r && typeof r.id === "number" && typeof r.reminders === "number") this.receipts.set(r.id, r);
      }
      for (const sp of raw.protocols ?? []) {
        if (sp && typeof sp.name === "string" && typeof sp.version === "string") this.protocols.set(`${sp.name}@${sp.version}`, sp);
      }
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
        ...(this.receipts.size ? { receipts: [...this.receipts.values()] } : {}),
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
