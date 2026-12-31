import type { Message, Peer } from "@unagents/messenger-protocol";
import type { BrokerClient } from "./broker.js";
import type { PeerState } from "./peer.js";
import { describeMeta, protocolWarning, recordSeen } from "./protocols.js";
import type { ProtocolState } from "./protocols.js";
import type { Logger } from "./resolve.js";
import { isPeerDown } from "./peer-watch.js";

/** A polled message enriched with sender details. */
export interface InboundMessage extends Message {
  from_hostname: string;
  from_summary: string;
  from_cwd: string;
  /**
   * `Protocol: name@ver` (+ `(this server: X, mismatch)` / `(not served here)`) for a message that carries `meta`;
   * decided when the message was buffered.
   */
  protocol_line?: string;
  /** The channel meta `protocol_warning` (design 3.4): the version mismatch, decided with `protocol_line`. */
  protocol_warning?: string;
  /** Names (as shown in the tool set) of the protocol tools this message offers that are in the set now (#52). */
  protocol_tools?: string[];
}

/** The host's way to reach the conversation (stdio: session socket, then channel notification). */
export interface Notifier {
  /** Pull unread notice. `latest` = last buffered message, `count` = buffer size. Resolves true when delivered. */
  unread(latest: InboundMessage, count: number): Promise<boolean>;
  /** Ping notice. Failures are only logged (the inbox acknowledges afterwards). */
  ping(entry: InboundMessage): Promise<void>;
  /**
   * peer_down notice (a watched peer went away). Optional: a notifier without it gives the usual unread notice.
   * Failures are only logged; the message stays buffered for check_messages either way.
   */
  peerDown?(entry: InboundMessage): Promise<void>;
  /** Push delivery of the text. Resolves true when delivered (the inbox acknowledges); false leaves it buffered. */
  push(entry: InboundMessage): Promise<boolean>;
  /**
   * The inbox hands over its redelivery: the notifier calls it when it can deliver again (stdio: the channel confirm),
   * so a push / unread it refused before is delivered and recorded through the inbox (ack, notified ids).
   */
  bindRedeliver?(redeliver: (first?: () => Promise<void>) => Promise<void>): void;
}

export type MessageHandler = (m: InboundMessage) => void | Promise<void>;

/**
 * @internal (AgentMessenger's events, design 5.16): a handler that resolves with this leaves the message unread — not
 * acknowledged, not handed to the handlers again; `checkMessages` takes it like any buffered message.
 */
export const KEEP_UNREAD: unique symbol = Symbol("agent-messenger.keep-unread");

export interface Inbox {
  /** Pull undelivered messages from the broker; `push` enables notifier delivery. */
  poll(push: boolean): Promise<void>;
  /** Read and acknowledge everything buffered (also fetches buffered-but-unacknowledged ones from the broker). */
  checkMessages(): Promise<InboundMessage[]>;
  /** Register a handler (library use). Returns an unregister function. */
  onMessage(handler: MessageHandler): () => void;
  /**
   * Before a broker switch: take what the old broker still holds for us, acknowledge everything buffered
   * there, and keep it for `checkMessages` (message ids are per broker, so they are never acknowledged on the new one).
   * Every step is best effort: an unreachable old broker skips it.
   */
  carryOver(): Promise<void>;
  /**
   * @internal (AgentMessenger, for attach; form 106): hand the messages a handler left unread (KEEP_UNREAD) to the
   * handlers again — attach keeps them before the channel is confirmed and gives them out after it.
   */
  redeliverKept(): Promise<void>;
  /**
   * @internal (AgentMessenger, protocol tools #52): hand one message a handler left unread to the handlers again —
   * a protocol message is kept until its tools are in the set, then given out. Not kept (any more): nothing happens.
   */
  redeliverOne(id: number): Promise<void>;
  /**
   * @internal (stdio host, protocol tools #52): end the hold of a message `intercept` held and give the unread notice.
   * `tools` = the names of its tools that are in the set now (the notice points at them). Not held (any more) or
   * already read: nothing happens.
   */
  release(entry: InboundMessage, tools?: string[]): Promise<void>;
  /** Stop polling and dispatching (the client is closing). Pending work ends at its next step. */
  stop(): void;
  /**
   * @internal (the check_messages tool, form 114 (6)): put back messages a cancelled check_messages took, as unread
   * (they were acknowledged at the broker already, like the carried ones).
   */
  restore(messages: InboundMessage[]): void;
  /** @internal (attach, form 114 (2)): called after a message the handlers took was acknowledged. Returns the remover. */
  onAcked(fn: (id: number) => void): () => void;
  /** @internal (attach, form 114 (1)): called when a fetch first goes to another broker (ids are per broker). */
  onBrokerSwitch(fn: () => void): () => void;
}

const MAX_BUFFER = 200;
const MAX_DONE = 1000;
/** handler retry: 1 s like the 0.12 poll, doubled while it keeps failing, up to this */
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30000;
/** form of a message `uid` taken for the duplicate check (#45); the broker makes 32 hex characters */
const UID_PATTERN = /^[0-9a-f]{32}$/;

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createInbox(opts: {
  broker: Pick<BrokerClient, "post"> & Partial<Pick<BrokerClient, "getUrl">>;
  peer: PeerState;
  log: Logger;
  notifier?: Notifier;
  /** Declared protocols: marks messages with `meta` and remembers who spoke which version. */
  protocols?: ProtocolState;
  /**
   * Notifier path only (no handlers; protocol tools #52): asked for every message before it is buffered.
   * "consumed" = it is done (a part of a list / call exchange): acknowledged, never buffered, shown nowhere.
   * "hold" = buffered (check_messages takes it), but no unread notice covers it until `release`.
   */
  intercept?: (entry: InboundMessage) => "consumed" | "hold" | undefined;
}): Inbox {
  const { broker, peer, log, protocols } = opts;
  const intercept = opts.intercept;
  /** buffered messages no unread notice covers yet (`intercept` said "hold"); `release` takes them out */
  const held = new WeakSet<InboundMessage>();
  /** set at creation (stdio host) */
  const notifier = opts.notifier;
  /** messages received but not yet acknowledged */
  const localBuffer: InboundMessage[] = [];
  /** ids already covered by an unread notice (cleared by checkMessages) */
  const notifiedIds = new Set<number>();
  const handlers: MessageHandler[] = [];
  const ackListeners = new Set<(id: number) => void>();
  const switchListeners = new Set<() => void>();
  /** the broker the last fetch went to: a fetch from another one is a switch (set_broker or a re-resolve) */
  let fetchedUrl: string | null = null;
  /** the peer id the last fetch used: a re-register on the same URL is the same boundary (message ids are per registration, #32) */
  let fetchedPeerId: string | null = null;
  /** counts the switches (found in the fetch, or carryOver): a handler running across one does not acknowledge its (old) id */
  let switchCount = 0;
  /** buffered ids a handler left unread (KEEP_UNREAD): dispatch skips them; checkMessages takes them */
  const kept = new Set<number>();
  /** messages carried over from a previous broker (see `carryOver`); already acknowledged there */
  const carried: InboundMessage[] = [];
  /** an unread notice already covers the carried messages (their ids are from another broker, so they are not in `notifiedIds`) */
  let carriedNotified = false;
  /**
   * The `uid` of a message (#45): made by the broker that stores it, and unchanged when that broker holds the message
   * for the name and gives it to the next registration. Missing (an older broker), not of this form, or a ping: null,
   * and the message is never taken for one seen before.
   */
  function uidOf(m: { uid?: unknown; mode?: string }): string | null {
    return m.mode !== "ping" && typeof m.uid === "string" && UID_PATTERN.test(m.uid) ? m.uid : null;
  }
  /**
   * uids of the messages the user side already got (check_messages, or a handler that handled it across a switch).
   * The acknowledge of one may not have reached its broker (carried: never sent; buffered: it failed and the
   * registration changed): that broker holds it for the name and gives it to the next registration with the same uid.
   * One that arrives again is acknowledged there and not shown again (#45). Bounded.
   */
  const handedOut = new Set<string>();
  /** messages a handler left unread (KEEP_UNREAD): the copy its broker gives again after a switch is not handed to the handlers a second time (#45) */
  const leftUnread = new WeakSet<InboundMessage>();
  function remember(uid: string) {
    handedOut.delete(uid);
    handedOut.add(uid);
    if (handedOut.size > MAX_DONE) handedOut.delete(handedOut.values().next().value as string);
  }
  /** A message went to the user side. */
  function noteHanded(m: InboundMessage) {
    const uid = uidOf(m);
    if (uid !== null) remember(uid);
  }
  /**
   * `m` just came from the live broker. True: the user side got it before; it is acknowledged here and not shown
   * again. A copy still unread in `carried` is dropped instead (no acknowledge): the broker's one is the one read; when
   * a handler had left that copy unread, the broker's one is kept for check_messages too.
   */
  async function redelivered(m: Message): Promise<boolean> {
    const uid = uidOf(m);
    if (uid === null) return false;
    if (handedOut.has(uid)) {
      log(`Message ${m.id} from ${m.from_id} came again from the broker after it was read: acknowledged, not shown again`);
      await postAck([m.id]);
      return true;
    }
    for (let i = carried.length - 1; i >= 0; i--) {
      if (uidOf(carried[i]) !== uid) continue;
      if (leftUnread.has(carried[i])) kept.add(m.id);
      carried.splice(i, 1);
    }
    return false;
  }
  /** `entry` (carried) was handled: the copy of it the live broker gave again meanwhile is acknowledged, not handed over. */
  async function ackCopy(entry: InboundMessage) {
    const live = liveCopy(entry);
    if (live) await acknowledge(live.id, live);
  }
  /** the copy of `entry` (carried) that the live broker gave again and that waits in the buffer, if any */
  function liveCopy(entry: InboundMessage): InboundMessage | undefined {
    const uid = uidOf(entry);
    if (uid === null) return undefined;
    return localBuffer.find((b) => b !== entry && uidOf(b) === uid);
  }
  let dispatching = false;
  let stopped = false;

  async function lookupSender(fromId: string): Promise<Peer | null> {
    try {
      const peers = await broker.post("/list-peers", { scope: "all", cwd: peer.cwd, git_root: peer.gitRoot });
      return peers.find((p) => p.id === fromId) ?? null;
    } catch {
      return null;
    }
  }

  /** ids acknowledged here (a late fetch must not take them again); bounded, cleared on a broker switch */
  const doneIds = new Set<number>();
  function markDone(id: number) {
    doneIds.delete(id);
    doneIds.add(id);
    if (doneIds.size > MAX_DONE) doneIds.delete(doneIds.values().next().value as number);
  }

  /**
   * every fetch / read runs one at a time: the event fetch (poll), checkMessages, fetchForHandlers, carryOver and the
   * notifier's redeliver (stdio host). The handlers' dispatch and redeliverKept (AgentMessenger's events, attach) run
   * outside it, one at a time by the `dispatching` flag, so a handler may call checkMessages.
   */
  let tail: Promise<unknown> = Promise.resolve();
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const r = tail.then(fn, fn);
    tail = r.catch(() => {});
    return r;
  }

  /** ids whose acknowledge failed: kept (never evicted like `doneIds`) and acknowledged again on the next fetch; bounded */
  const ackPending: number[] = [];
  function isDone(id: number): boolean {
    return doneIds.has(id) || ackPending.indexOf(id) !== -1;
  }
  function holdAck(ids: number[]) {
    for (let i = 0; i < ids.length; i++) {
      if (ackPending.indexOf(ids[i]) === -1) ackPending.push(ids[i]);
    }
    if (ackPending.length > MAX_DONE) ackPending.splice(0, ackPending.length - MAX_DONE);
  }
  /** Acknowledge `ids` on the broker; a failure keeps them for the next fetch. */
  /**
   * The live registration (broker URL, peer id) is no longer the one the last fetch used: the buffered ids, `doneIds`
   * and the held acks belong to the old one until the next fetch makes the switch (#32).
   */
  function registrationChanged(): boolean {
    if (fetchedPeerId !== null && peer.id !== fetchedPeerId) return true;
    const url = broker.getUrl?.() ?? null;
    return url !== null && fetchedUrl !== null && url !== fetchedUrl;
  }
  async function postAck(ids: number[]) {
    const owner = peer.id;
    // an id of the old registration is never acknowledged on the new one: there it may name another message (#32)
    if (!owner || registrationChanged()) return;
    // the registration generation this acknowledge belongs to. A switch made by a fetch while it is in flight moves
    // `fetchedUrl` / `fetchedPeerId` on, so the same peer id on another broker (or back on the first one) would look
    // unchanged afterwards: the switch count tells it (#32 review)
    const generation = switchCount;
    for (let i = 0; i < ids.length; i++) markDone(ids[i]);
    try {
      await broker.post("/acknowledge-messages", { id: owner, message_ids: ids });
    } catch {
      // a re-register / broker switch happened while the ack was in flight: do not hold it for the new registration (#32)
      if (switchCount !== generation || peer.id !== owner || registrationChanged()) return;
      holdAck(ids);
    }
  }
  /** Retry the held acknowledges (start of every fetch). Success: they stay only in `doneIds` as usual. */
  async function retryAcks() {
    if (ackPending.length === 0 || !peer.id) return;
    const owner = peer.id;
    const generation = switchCount;
    const ids = ackPending.slice();
    try {
      await broker.post("/acknowledge-messages", { id: owner, message_ids: ids });
    } catch {
      return;
    }
    // the registration (peer id or broker URL) changed while this retry was in flight: those ids belong to the old one (#32).
    // The switch count covers a switch already made by a fetch (same peer id again, or back on the first broker)
    if (switchCount !== generation || peer.id !== owner || registrationChanged()) return;
    for (let i = 0; i < ids.length; i++) {
      const k = ackPending.indexOf(ids[i]);
      if (k !== -1) ackPending.splice(k, 1);
      markDone(ids[i]);
    }
  }

  /**
   * Acknowledge a message that is done (handled, delivered, or a ping) and take it out. The buffered object is fixed
   * before the acknowledge awaits and removed by identity: a re-register / broker switch during the await moves it to
   * `carried` and may put another message with the same numeric id into the buffer, and that one must stay (#45).
   */
  async function acknowledge(messageId: number, entry?: InboundMessage) {
    const target = entry ?? localBuffer.find((b) => b.id === messageId);
    kept.delete(messageId);
    await postAck([messageId]);
    if (!target) return;
    const i = localBuffer.indexOf(target);
    if (i !== -1) localBuffer.splice(i, 1);
    const c = carried.indexOf(target);
    if (c !== -1) carried.splice(c, 1);
  }

  /** Mark an entry that carries `meta` (design 6.4) and remember the version its sender spoke. */
  function markProtocol(entry: InboundMessage) {
    if (!protocols || !entry.meta) return;
    recordSeen(protocols, entry.from_id, entry.from_name, entry.meta);
    entry.protocol_line = describeMeta(protocols, entry.meta);
    entry.protocol_warning = protocolWarning(protocols, entry.meta);
  }

  function pushBuffer(entry: InboundMessage) {
    markProtocol(entry);
    localBuffer.push(entry);
    if (localBuffer.length > MAX_BUFFER) {
      localBuffer.splice(0, localBuffer.length - MAX_BUFFER);
      for (const id of kept) if (!localBuffer.some((b) => b.id === id)) kept.delete(id);
    }
  }

  /** body=pull: one unread notice when the buffer holds ids not yet covered by a notice. */
  async function notifyUnread() {
    if (!notifier) return;
    // peer_down notices are told on their own (like ping), so they are not counted as unread
    // a held one (#52) waits for its tools: no notice covers it until `release`
    const all = [...carried, ...localBuffer].filter((b) => !isPeerDown(b.mode) && !held.has(b));
    if (all.length === 0) return;
    const fresh = localBuffer.filter((b) => !notifiedIds.has(b.id) && !held.has(b));
    const carriedOpen = carried.some((c) => !held.has(c));
    if (fresh.length === 0 && (!carriedOpen || carriedNotified)) return;
    // a new message whose protocol tools are in the set names the notice (it points at the tools, UD18), else the last one
    const offering = fresh.filter((b) => (b.protocol_tools?.length ?? 0) > 0);
    const latest = offering.length > 0 ? offering[offering.length - 1] : all[all.length - 1];
    const delivered = await notifier.unread(latest, all.length);
    if (delivered) {
      for (const b of localBuffer) if (!held.has(b)) notifiedIds.add(b.id);
      if (carried.some((c) => !held.has(c))) carriedNotified = true;
    }
  }

  /** settles when the running dispatch ends (redeliverKept waits for it, so a handler's late "keep" is not lost) */
  let running: Promise<void> = Promise.resolve();
  /** a dispatch was asked for while one was running: the running one goes round again */
  let dispatchAgain = false;
  /** one retry of a failed handler is booked on this timer (0.12 retried on its 1 s poll) */
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelay = RETRY_MIN_MS;
  /** ids whose handler failed and wait for the retry timer: a dispatch from a poll must not retry them early (the delay doubles) */
  const retryWait = new Set<InboundMessage["id"]>();

  function clearRetry() {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function scheduleRetry() {
    if (stopped || retryTimer) return;
    const delay = retryDelay;
    retryDelay = retryDelay * 2;
    if (retryDelay > RETRY_MAX_MS) retryDelay = RETRY_MAX_MS;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      retryWait.clear();
      void dispatch();
    }, delay);
  }

  /**
   * Hand every buffered message (in order) to the handlers; acknowledge after all succeeded. A failed one stays
   * buffered and is retried on a timer. A dispatch asked for while running makes the running one go round again.
   */
  async function dispatch() {
    if (dispatching) {
      dispatchAgain = true;
      return;
    }
    dispatching = true;
    let dispatched = () => {};
    running = new Promise<void>((r) => (dispatched = r));
    let failed = false;
    try {
      let again = true;
      while (again) {
        dispatchAgain = false;
        failed = false;
        const snapshot = localBuffer.slice();
        for (let i = 0; i < snapshot.length; i++) {
          const entry = snapshot[i];
          if (stopped || handlers.length === 0) break;
          if (localBuffer.indexOf(entry) === -1 || kept.has(entry.id)) continue;
          if (retryWait.has(entry.id)) {
            // waits for its retry timer; the ones behind it wait too (order), so a poll does not retry it early
            failed = true;
            break;
          }
          let ok = true;
          let keep = false;
          const switchSeen = switchCount;
          try {
            const hs = handlers.slice();
            for (let j = 0; j < hs.length; j++) if ((await (hs[j] as (m: InboundMessage) => unknown)(entry)) === KEEP_UNREAD) keep = true;
          } catch (e) {
            log(`Message handler failed for ${entry.id}: ${errorMessage(e)} — will retry`);
            ok = false;
          }
          if (!ok) {
            // the broker switched while the handler ran: the entry is in `carried`, its id means nothing on the new
            // one. Booking it in retryWait would hold the new broker's same id until the retry timer (up to 30 s)
            if (switchCount !== switchSeen || registrationChanged()) continue;
            failed = true;
            retryWait.add(entry.id);
            // the ones behind it wait for the retry too (order): stop here from the first pass on
            break;
          }
          // left unread: noted on the message itself, for the copy its broker may give again after a switch (#45)
          if (keep) leftUnread.add(entry);
          // the broker switched while the handler ran: the entry went to `carried`; its id means nothing on the new
          // one (neither kept nor acknowledged). Handled (not kept), it leaves `carried` too, so check_messages does not
          // hand it out a second time (form 118 (1))
          if (switchCount !== switchSeen) {
            if (!keep) {
              const at = carried.indexOf(entry);
              if (at !== -1) carried.splice(at, 1);
              // the old broker did not get its acknowledge and may give it again (#45)
              noteHanded(entry);
              await ackCopy(entry);
            } else {
              // left unread: the copy the live broker gave again meanwhile is the same message, so the handlers do
              // not get it a second time; check_messages takes it (#45)
              const live = liveCopy(entry);
              if (live) kept.add(live.id);
            }
            continue;
          }
          // the registration changed while the handler ran and no fetch has seen it yet: the id is the old one's, so it
          // is neither kept nor acknowledged. Handled, it leaves the buffer; left unread, the next fetch carries it (#32)
          if (registrationChanged()) {
            if (!keep) {
              const at = localBuffer.indexOf(entry);
              if (at !== -1) localBuffer.splice(at, 1);
              // handled but never acknowledged: the broker holds it for the name and gives it again (#45)
              noteHanded(entry);
            }
            continue;
          }
          if (keep) {
            kept.add(entry.id);
            continue;
          }
          retryWait.delete(entry.id);
          if (stopped) break;
          // handled: remembered before the acknowledge, which may fail and be dropped by a re-register (#45)
          noteHanded(entry);
          await acknowledge(entry.id, entry);
          // a switch during the acknowledge: the id is the old registration's, the listeners know the live one's ids
          if (switchCount !== switchSeen) continue;
          for (const fn of [...ackListeners]) {
            try {
              fn(entry.id);
            } catch {
              // a listener that throws changes nothing in the dispatch
            }
          }
        }
        again = dispatchAgain && !stopped && handlers.length > 0;
      }
    } finally {
      dispatching = false;
      dispatched();
    }
    if (failed) scheduleRetry();
    else retryDelay = RETRY_MIN_MS;
  }

  /** a poll queued behind the running one: later calls join it (one rerun after the running poll, not one per call) */
  let queuedPoll: { push: boolean; promise: Promise<void> } | null = null;

  function poll(push: boolean): Promise<void> {
    if (queuedPoll) {
      queuedPoll.push = queuedPoll.push || push;
      return queuedPoll.promise;
    }
    const q: { push: boolean; promise: Promise<void> } = { push, promise: Promise.resolve() };
    q.promise = exclusive(async () => {
      if (queuedPoll === q) queuedPoll = null;
      await pollOnce(q.push);
    }).then(() => dispatch());
    queuedPoll = q;
    return q.promise;
  }

  /**
   * Handlers run outside the serialized section, so a handler may call checkMessages (like 0.12, it returns what is
   * buffered then). With handlers registered, fetch and hand over first (unless called from a handler).
   */
  async function fetchForHandlers() {
    if (handlers.length === 0 || dispatching) return;
    await exclusive(() => pollOnce(false));
    await dispatch();
  }

  /** a fetch abandoned by a re-register / broker switch is started again at most this many times per call */
  const MAX_FETCH_ROUNDS = 3;

  /**
   * Answers of a fetch the registration changed under: they belong to the old registration. They are buffered without
   * an acknowledge and without a sender lookup (the broker may be another one now); the switch at the start of the
   * next fetch moves them to `carried`, so they are read once and never acknowledged on the new registration (#32).
   */
  function stashOld(msgs: Message[]) {
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (m.mode === "ping" || isDone(m.id) || localBuffer.some((b) => b.id === m.id)) continue;
      // read before and given again to a registration that is gone by now: not kept for check_messages. No
      // acknowledge here (the id is the old registration's); the live one gets it again and acknowledges it (#45)
      const uid = uidOf(m);
      if (uid !== null && handedOut.has(uid)) continue;
      // still unread in `carried` (moved there by an earlier switch) and given again by its broker: the carried copy is
      // the one read, a second copy would be shown twice. No acknowledge here (#45)
      if (uid !== null && carried.some((c) => uidOf(c) === uid)) continue;
      pushBuffer({ ...m, from_hostname: m.from_hostname ?? "", from_summary: "", from_cwd: "" });
    }
  }

  async function pollOnce(push: boolean, budget: { left: number } = { left: MAX_FETCH_ROUNDS }) {
    // a round abandoned by a registration change is run again: the next one starts with the switch (bounded; what is
    // left after the last round waits for the next fetch). `budget` is shared by a caller that fetches more than once
    while (budget.left > 0) {
      budget.left--;
      if (await pollRound(push)) return;
    }
  }

  /** One fetch. Resolves false when the registration changed while it awaited the broker (nothing acknowledged after that). */
  async function pollRound(push: boolean): Promise<boolean> {
    if (stopped || !peer.id) return true;
    const url = broker.getUrl?.() ?? null;
    const peerId = peer.id;
    const urlChanged = url !== null && fetchedUrl !== null && url !== fetchedUrl;
    const idChanged = fetchedPeerId !== null && peerId !== fetchedPeerId;
    if (urlChanged || idChanged) {
      // message ids are per broker and per registration (like carryOver): the old one's acknowledged / held ids must not drop the new one's
      doneIds.clear();
      ackPending.length = 0;
      // the old broker's unacknowledged messages go to `carried` like the end of carryOverOnce (no poll / ack of the
      // old one here): left in the buffer, their ids would hide the new broker's same ids and be acknowledged there
      // (form 117 (2), M4 decision 1)
      switchCount++;
      // `carried` is bounded: what is in it stays (it may be the only copy left), of the buffer only what fits is
      // moved. The rest was not acknowledged, so its broker still holds it (#45)
      const unreadOld = localBuffer.filter((m) => m.mode !== "ping");
      const moved = unreadOld.slice(0, carried.length < MAX_BUFFER ? MAX_BUFFER - carried.length : 0);
      if (moved.length < unreadOld.length) log(`Carried messages are at the limit (${MAX_BUFFER}): ${unreadOld.length - moved.length} unread left at their broker, not acknowledged`);
      carried.push(...moved);
      carriedNotified = false;
      localBuffer.length = 0;
      kept.clear();
      retryWait.clear();
      notifiedIds.clear();
      for (const fn of [...switchListeners]) {
        try {
          fn();
        } catch {
          // a listener that throws changes nothing in the fetch
        }
      }
    }
    if (url !== null) fetchedUrl = url;
    fetchedPeerId = peerId;
    await retryAcks();
    if (registrationChanged()) return false;
    const result = await broker.post("/poll-messages", { id: peerId });
    if (registrationChanged()) {
      stashOld(result.messages);
      return false;
    }
    // channel-push (design 5.3, decision 2): a message the broker announced on /events is already "delivered",
    // so /poll-messages no longer returns it; take the delivered-but-unacknowledged ones not held here yet.
    // /poll-messages answered and this call fails: the broker counts those messages as delivered, so they are kept
    // here (buffered for the registration they were fetched on, no acknowledge). The same registration reads them on
    // the next fetch; after a switch they move to `carried` and are read once, never acknowledged on the new one (#32 review)
    const buffered = await broker.post("/get-buffered-messages", { id: peerId }).catch((e: unknown) => {
      stashOld(result.messages);
      if (registrationChanged()) return null;
      throw e;
    });
    if (buffered === null) return false;
    if (registrationChanged()) {
      stashOld([...result.messages, ...buffered.messages]);
      return false;
    }
    const fresh = buffered.messages.filter(
      (m) => !localBuffer.some((b) => b.id === m.id) && !result.messages.some((r) => r.id === m.id)
    );
    const all = [...result.messages, ...fresh];
    for (let i = 0; i < all.length; i++) {
      const msg = all[i];
      if (stopped) return true;
      // the registration changed during the previous message's awaits: the rest belongs to the old one
      if (registrationChanged()) {
        stashOld(all.slice(i));
        return false;
      }
      if (isDone(msg.id)) continue;
      // read before a switch and given again by the broker it came from (held for the name): not shown twice (#45)
      if (await redelivered(msg)) continue;
      const sender = await lookupSender(msg.from_id);
      if (stopped) return true;
      if (registrationChanged()) {
        stashOld(all.slice(i));
        return false;
      }
      if (localBuffer.some((b) => b.id === msg.id)) continue;
      const entry: InboundMessage = {
        ...msg,
        from_name: msg.from_name || sender?.name || "",
        from_hostname: sender?.hostname || msg.from_hostname || "",
        from_summary: sender?.summary ?? "",
        from_cwd: sender?.cwd ?? "",
      };
      if (handlers.length > 0) {
        pushBuffer(entry);
        continue;
      }
      if (msg.mode === "ping") {
        if (notifier) await notifier.ping(entry);
        await acknowledge(msg.id);
        continue;
      }
      if (isPeerDown(msg.mode) && notifier && notifier.peerDown) {
        // same as ping: the notice goes out on the channel (held until confirm), it is never counted as unread
        // and it is not left for check_messages
        await notifier.peerDown(entry);
        noteHanded(entry);
        await acknowledge(msg.id);
        continue;
      }
      // protocol tools on the notifier path (#52): a list / call exchange is done here; a message that offers tools
      // waits for them before its notice goes out
      let verdict: "consumed" | "hold" | undefined;
      if (intercept) {
        try {
          verdict = intercept(entry);
        } catch (e) {
          log(`Message intercept failed for ${msg.id}: ${errorMessage(e)} — shown as a usual message`);
        }
      }
      if (verdict === "consumed") {
        noteHanded(entry);
        await acknowledge(msg.id);
        continue;
      }
      pushBuffer(entry);
      if (verdict === "hold") {
        held.add(entry);
        continue;
      }
      if (!push || msg.mode !== "push") continue;
      if (notifier && (await notifier.push(entry))) {
        // delivered: remembered before the acknowledge, which may fail and be dropped by a re-register (#45)
        noteHanded(entry);
        await acknowledge(msg.id, entry);
      }
    }
    // with handlers, `dispatch` runs after the serialized section (see `poll` / `fetchForHandlers`)
    if (handlers.length === 0 && push) await notifyUnread();
    return true;
  }

  /**
   * After the notifier could not deliver (stdio: before the channel confirm): push the held push messages, then the
   * unread notice. `first` (stdio: mark confirmed, send the held notices) runs at the start of the same serialized
   * section, so a fetch cannot slip in between (review 2 #2).
   */
  function redeliver(first?: () => Promise<void>): Promise<void> {
    return exclusive(async () => {
      if (first) await first();
      if (stopped || !notifier || handlers.length > 0) return;
      for (const entry of localBuffer.slice()) {
        if (stopped) return;
        if (entry.mode !== "push" || doneIds.has(entry.id)) continue;
        if (await notifier.push(entry)) {
          noteHanded(entry);
          await acknowledge(entry.id, entry);
        }
      }
      await notifyUnread();
    });
  }
  if (notifier?.bindRedeliver) notifier.bindRedeliver(redeliver);

  async function checkMessages(): Promise<InboundMessage[]> {
    await fetchForHandlers();
    return exclusive(checkMessagesOnce);
  }

  async function checkMessagesOnce(): Promise<InboundMessage[]> {
    // a re-register / broker switch while /get-buffered-messages is in flight: the answer is the old registration's.
    // It is stashed (carried by the next fetch) and the read starts again on the new one (bounded, #32)
    // the rounds are counted over the whole read (MAX_FETCH_ROUNDS fetches in all, not per pass of this loop)
    let messages: Message[] = [];
    const budget = { left: MAX_FETCH_ROUNDS };
    while (budget.left > 0) {
      await pollOnce(false, budget);
      if (registrationChanged()) continue;
      const buffered = await broker.post("/get-buffered-messages", { id: peer.id as string });
      if (!registrationChanged()) {
        messages = buffered.messages;
        break;
      }
      stashOld(buffered.messages);
    }
    for (const m of messages) {
      if (isDone(m.id)) continue;
      if (!localBuffer.some((b) => b.id === m.id) && (await redelivered(m))) continue;
      if (m.mode === "ping") {
        await acknowledge(m.id);
        continue;
      }
      if (!localBuffer.some((b) => b.id === m.id)) {
        const entry: InboundMessage = { ...m, from_hostname: m.from_hostname ?? "", from_summary: "", from_cwd: "" };
        markProtocol(entry);
        localBuffer.push(entry);
      }
    }
    // pings that entered the buffer through the handler path are dropped here
    for (const b of localBuffer.slice()) {
      if (b.mode === "ping") await acknowledge(b.id, b);
    }
    if (localBuffer.length === 0 && carried.length === 0) return [];
    if (carried.length >= MAX_BUFFER) {
      // `carried` is at its limit (only `restore` takes it there or over): this read gives the carried ones alone. The
      // buffered ones are not acknowledged and wait for the next read, so a read that is cancelled and put back again
      // and again does not grow `carried` by what arrived meanwhile (#45)
      for (const m of carried) noteHanded(m);
      const first = carried.slice();
      carried.length = 0;
      carriedNotified = false;
      notifiedIds.clear();
      return first;
    }
    const ids = localBuffer.map((m) => m.id);
    if (ids.length > 0) await postAck(ids);
    // what is handed out is remembered by uid: its acknowledge may not have reached its broker (carried: never sent;
    // buffered: the one above may have failed), and that broker gives it again after a re-register (#45)
    for (const m of carried) noteHanded(m);
    for (const m of localBuffer) noteHanded(m);
    const out = [...carried, ...localBuffer];
    carried.length = 0;
    carriedNotified = false;
    localBuffer.length = 0;
    kept.clear();
    notifiedIds.clear();
    return out;
  }

  async function carryOver(): Promise<void> {
    await fetchForHandlers().catch(() => {});
    return exclusive(carryOverOnce);
  }

  async function carryOverOnce() {
    try {
      await pollOnce(false);
    } catch {
      // old broker unreachable: keep what we already hold
    }
    // pings carry no text worth keeping
    const unread = localBuffer.filter((m) => m.mode !== "ping");
    // `carried` is bounded. What is in it stays (acknowledged on its broker, so it is the only copy left); of the buffer
    // only what fits is carried and acknowledged. The rest is not acknowledged: its broker keeps it (#45)
    const keep = unread.slice(0, carried.length < MAX_BUFFER ? MAX_BUFFER - carried.length : 0);
    if (keep.length < unread.length) log(`Carried messages are at the limit (${MAX_BUFFER}): ${unread.length - keep.length} unread left at their broker, not acknowledged`);
    const ids = localBuffer.filter((m) => m.mode === "ping" || keep.indexOf(m) !== -1).map((m) => m.id);
    // a switch like the one found in the fetch: a handler running now meets the switchCount guard in dispatch (its
    // old id is not acknowledged on the new broker; handled, it leaves `carried`). The move to `carried` happens in
    // the same step, before the acknowledge below awaits (form 118 (1), M6 decision 2)
    switchCount++;
    carried.push(...keep);
    carriedNotified = false;
    localBuffer.length = 0;
    kept.clear();
    retryWait.clear(); // a failed id of the old broker must not hold the same id on the new one
    notifiedIds.clear();
    doneIds.clear(); // message ids are per broker
    ackPending.length = 0;
    // the buffered ids belong to the registration the last fetch used. When the fetch above failed or gave up after a
    // re-register / broker switch, the live (url, peer id) is another one: there the same ids may name other messages,
    // so they are not acknowledged (the messages stay readable from `carried`) (#32)
    const owner = peer.id;
    if (ids.length > 0 && owner && !registrationChanged()) {
      await broker.post("/acknowledge-messages", { id: owner, message_ids: ids }).catch(() => {});
    }
  }

  function onMessage(handler: MessageHandler): () => void {
    handlers.push(handler);
    return () => {
      const i = handlers.indexOf(handler);
      if (i !== -1) handlers.splice(i, 1);
    };
  }

  async function redeliverKept(): Promise<void> {
    // a running dispatch first: what it keeps meanwhile is handed out again too, and the caller's await covers it
    while (dispatching) await running;
    if (kept.size === 0 || handlers.length === 0 || stopped) return;
    kept.clear();
    await dispatch();
  }

  async function redeliverOne(id: number): Promise<void> {
    while (dispatching) await running;
    if (!kept.has(id) || handlers.length === 0 || stopped) return;
    kept.delete(id);
    await dispatch();
  }

  function release(entry: InboundMessage, tools?: string[]): Promise<void> {
    return exclusive(async () => {
      if (!held.has(entry)) return;
      held.delete(entry);
      const inCarried = carried.indexOf(entry) !== -1;
      // read meanwhile (check_messages): nothing to tell
      if (!inCarried && localBuffer.indexOf(entry) === -1) return;
      if (tools && tools.length > 0) entry.protocol_tools = tools;
      if (inCarried) carriedNotified = false;
      if (stopped || handlers.length > 0) return;
      await notifyUnread();
    });
  }

  function stop() {
    stopped = true;
    clearRetry();
  }

  function restore(messages: InboundMessage[]): void {
    if (messages.length === 0) return;
    // nobody read them: one the broker gives again is shown (it replaces the copy put back here) (#45)
    for (const m of messages) {
      const uid = uidOf(m);
      if (uid !== null) handedOut.delete(uid);
    }
    // not cut at MAX_BUFFER: these were acknowledged at their broker, so this is the only copy left. While `carried`
    // is over the limit a switch moves nothing more into it (#45)
    carried.unshift(...messages);
    carriedNotified = false;
  }

  function onAcked(fn: (id: number) => void): () => void {
    ackListeners.add(fn);
    return () => void ackListeners.delete(fn);
  }

  function onBrokerSwitch(fn: () => void): () => void {
    switchListeners.add(fn);
    return () => void switchListeners.delete(fn);
  }

  return { poll, checkMessages, onMessage, carryOver, redeliverKept, redeliverOne, release, stop, restore, onAcked, onBrokerSwitch };
}
