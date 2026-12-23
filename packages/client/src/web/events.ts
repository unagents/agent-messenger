/**
 * MCP Events for the `web` command: the event catalog, webhook subscriptions and their delivery queue.
 *
 * - A subscription belongs to a principal (the holder of the bearer token), never to an HTTP session: sessions come and
 *   go without touching it. Its id is derived from principal + callback url + event name + arguments, so subscribing
 *   again refreshes the same subscription.
 * - `publish` writes the deliveries to the state file (fsync) before it returns; when that fails it throws and nothing
 *   is queued, so the caller can leave the message unacknowledged and try again.
 * - An event key is published at most once (the keys are kept in the state file), so a message the inbox hands over a
 *   second time (retry, restart) does not produce a second event.
 * - Delivery is at least once and in order per subscription: the same `eventId` on every attempt, a new signature per
 *   attempt. A receiver removes duplicates by `webhook-id`.
 * - An event goes only to the callback url of the subscription it was queued for (the url is part of the id).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { CallbackError, MAX_EVENT_BYTES, decodeSecret, postWebhook, signWebhook, validateCallbackUrl } from "./webhook.js";
import type { CallbackPolicy, PostOptions, WebhookResponse } from "./webhook.js";

export const EVENT_MESSAGE_RECEIVED = "message.received";
export const INVALID_PARAMS = -32602;
export const CALLBACK_ENDPOINT_ERROR = -32027;
export const RESOURCE_EXHAUSTED = -32025;
export const FORBIDDEN = -32024;
export const DEFAULT_TTL_MS = 24 * 60 * 60_000;
export const MIN_TTL_MS = 60_000;
export const MAX_TTL_MS = 30 * 24 * 60 * 60_000;
export const MAX_SUBSCRIPTIONS = 100;
export const MAX_QUEUE_PER_SUBSCRIPTION = 1000;
export const MAX_SEEN_KEYS = 5000;

/** events/subscribe and events/unsubscribe need an authenticated principal: without one the call is refused with Forbidden. */
export function requirePrincipal(principal: unknown): string {
  if (typeof principal !== "string" || principal === "") throw new RpcError(FORBIDDEN, "Forbidden", { reason: "events need an authenticated principal" });
  return principal;
}

/** An error whose `code` / `data` the dispatcher puts into the JSON-RPC error. */
export class RpcError extends Error {
  code: number;
  data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export const EVENT_DEFINITIONS = [
  {
    name: EVENT_MESSAGE_RECEIVED,
    description:
      "A message from another agent-messenger session arrived for this server's peer. The event carries who sent it and its id, not the text: read the text with the check_messages tool.",
    delivery: ["webhook"],
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Only messages from this sender (peer name or peer id). Omit for every sender." },
      },
      additionalProperties: false,
    },
    payloadSchema: {
      type: "object",
      properties: {
        message_id: { type: "integer" },
        from_id: { type: "string" },
        from_name: { type: "string" },
        to_id: { type: "string" },
        to_name: { type: "string" },
        mode: { type: "string" },
        sent_at: { type: "string" },
      },
      required: ["message_id", "from_id", "from_name", "to_id", "to_name", "mode", "sent_at"],
      additionalProperties: false,
    },
  },
];

export interface EventInput {
  /** identifies the occurrence for good (broker + message id); the same key is never published twice */
  key: string;
  /** ISO 8601 with a timezone: when it happened */
  timestamp: string;
  from: { id: string; name: string };
  data: Record<string, unknown>;
}

interface Subscription {
  id: string;
  principal: string;
  name: string;
  arguments: Record<string, unknown>;
  url: string;
  secret: string;
  previousSecret?: string;
  previousSecretUntil?: number;
  /** ms since the epoch */
  expiresAt: number;
  createdAt: number;
}

interface Delivery {
  eventId: string;
  /** the `webhook-id` of this delivery; absent only in a state file written before it existed */
  messageId?: string;
  subscriptionId: string;
  /** serialized once: the same bytes on every attempt */
  body: string;
  attempts: number;
  nextAt: number;
}

interface State {
  version: 1;
  subscriptions: Subscription[];
  deliveries: Delivery[];
  seen: string[];
  dropped: number;
}

export interface EventHubOptions extends CallbackPolicy {
  /** JSON state file (subscriptions with their secrets, queued deliveries); written with mode 0600 */
  stateFile: string;
  /** the principal whose access is still valid; subscriptions of any other principal are removed at load */
  principal: string;
  log?: (msg: string) => void;
  now?: () => number;
  post?: (target: string, headers: Record<string, string>, body: string, opts?: PostOptions) => Promise<WebhookResponse>;
  defaultTtlMs?: number;
  minTtlMs?: number;
  maxTtlMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
  /** attempts per event before it is dropped (the message itself stays unread at the broker) */
  maxAttempts?: number;
  /** how many message keys are remembered for de-duplication (default 5000); an older key re-published is queued again with the same eventId */
  maxSeenKeys?: number;
  deliveryTimeoutMs?: number;
  /** how long a passed challenge of principal + url is trusted */
  verifyCacheMs?: number;
  /** how long the replaced secret also signs */
  rotationMs?: number;
}

export interface SubscribeResult {
  id: string;
  refreshBefore: string;
  cursor: null;
  truncated: false;
}

export interface EventHub {
  list(): { events: typeof EVENT_DEFINITIONS };
  subscribe(principal: string, params: unknown): Promise<SubscribeResult>;
  unsubscribe(principal: string, params: unknown): Record<string, never>;
  /** Queue the event for every matching subscription; returns how many deliveries were queued. Throws when the state could not be written. */
  publish(ev: EventInput): number;
  start(): void;
  /** Stop the timers and wait for the attempts in flight. Queued deliveries stay in the state file. */
  stop(): Promise<void>;
  stats(): { subscriptions: number; queued: number; dropped: number };
}

function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  const o = v as Record<string, unknown>;
  return (
    "{" +
    Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + canonical(o[k]))
      .join(",") +
    "}"
  );
}

function sha(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Deterministic: the same principal, url, name and arguments always give the same id. */
export function subscriptionId(principal: string, url: string, name: string, args: Record<string, unknown>): string {
  return "sub_" + sha(canonical([principal, url, name, args])).slice(0, 32);
}

export function eventIdOf(key: string): string {
  return "evt_" + sha(key).slice(0, 32);
}

/** The `webhook-id` of one event on one subscription: random, never derived from the event id, kept for every retry. */
function newMessageId(): string {
  return "msg_" + randomBytes(16).toString("hex");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

interface Target {
  name: string;
  args: Record<string, unknown>;
  url: string;
  delivery: Record<string, unknown>;
}

export function createEventHub(opts: EventHubOptions): EventHub {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? Date.now;
  const post = opts.post ?? postWebhook;
  const policy: CallbackPolicy = { allowPrivate: opts.allowPrivate === true };
  const defaultTtl = opts.defaultTtlMs ?? DEFAULT_TTL_MS;
  const minTtl = opts.minTtlMs ?? MIN_TTL_MS;
  const maxTtl = opts.maxTtlMs ?? MAX_TTL_MS;
  const retryMin = opts.retryMinMs ?? 1000;
  const retryMax = opts.retryMaxMs ?? 5 * 60_000;
  const maxAttempts = opts.maxAttempts ?? 12;
  const maxSeen = opts.maxSeenKeys ?? MAX_SEEN_KEYS;
  const verifyCacheMs = opts.verifyCacheMs ?? 10 * 60_000;
  const rotationMs = opts.rotationMs ?? 5 * 60_000;
  const postOpts: PostOptions = { ...policy, timeoutMs: opts.deliveryTimeoutMs };

  const state: State = load();
  const seen = new Set<string>(state.seen);
  const verified = new Map<string, number>();
  const busy = new Set<string>();
  /** how often in a row the message id of a delivery could not be stored (memory only; it spaces the retries) */
  const unstored = new WeakMap<Delivery, number>();
  const inFlight = new Set<Promise<void>>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let started = false;
  let stopped = false;

  function load(): State {
    const empty: State = { version: 1, subscriptions: [], deliveries: [], seen: [], dropped: 0 };
    if (!existsSync(opts.stateFile)) return empty;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(opts.stateFile, "utf8"));
    } catch (e) {
      // never start empty over a file that may hold subscriptions: the operator decides
      throw new Error(`web: cannot read the events state file ${opts.stateFile}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.subscriptions) || !Array.isArray(raw.deliveries)) throw new Error(`web: the events state file ${opts.stateFile} has an unknown format`);
    const all = raw.subscriptions as Subscription[];
    const subs = all.filter((s) => s.principal === opts.principal);
    if (subs.length !== all.length) log(`web: removed ${all.length - subs.length} subscription(s) of a principal that no longer has access`);
    const ids = new Set(subs.map((s) => s.id));
    return {
      version: 1,
      subscriptions: subs,
      deliveries: (raw.deliveries as Delivery[]).filter((d) => ids.has(d.subscriptionId)),
      seen: Array.isArray(raw.seen) ? (raw.seen as string[]) : [],
      dropped: typeof raw.dropped === "number" ? raw.dropped : 0,
    };
  }

  function save(): void {
    mkdirSync(dirname(opts.stateFile), { recursive: true });
    const tmp = `${opts.stateFile}.${process.pid}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify(state));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, opts.stateFile);
  }

  function saveQuietly(what: string): void {
    try {
      save();
    } catch (e) {
      // memory is right; after a restart the worst case is a repeated delivery with the same eventId and the same
      // webhook-id (a webhook-id is stored before it is first sent)
      log(`web: could not write the events state after ${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function parseTarget(params: unknown): Target {
    if (!isRecord(params)) throw new RpcError(INVALID_PARAMS, "params must be an object");
    if (params.name !== EVENT_MESSAGE_RECEIVED) throw new RpcError(INVALID_PARAMS, `unknown event: ${String(params.name)}`);
    const args = params.arguments === undefined || params.arguments === null ? {} : params.arguments;
    if (!isRecord(args)) throw new RpcError(INVALID_PARAMS, "arguments must be an object");
    for (const k of Object.keys(args)) if (k !== "from") throw new RpcError(INVALID_PARAMS, `unknown argument: ${k}`);
    if (args.from !== undefined && (typeof args.from !== "string" || args.from === "" || args.from.length > 200)) throw new RpcError(INVALID_PARAMS, "from must be a non-empty string of at most 200 characters");
    const delivery = params.delivery;
    if (!isRecord(delivery) || delivery.mode !== "webhook") throw new RpcError(INVALID_PARAMS, "delivery.mode must be webhook");
    let url: string;
    try {
      url = validateCallbackUrl(delivery.url, policy).href;
    } catch (e) {
      if (e instanceof CallbackError) throw new RpcError(CALLBACK_ENDPOINT_ERROR, e.message, { reason: e.reason });
      throw e;
    }
    return { name: EVENT_MESSAGE_RECEIVED, args, url, delivery };
  }

  function signatures(sub: Subscription, id: string, ts: number, body: string): string {
    const parts = [signWebhook(sub.secret, id, ts, body)];
    if (sub.previousSecret && (sub.previousSecretUntil ?? 0) > now()) parts.push(signWebhook(sub.previousSecret, id, ts, body));
    return parts.join(" ");
  }

  function headersFor(subId: string, id: string, signature: string, ts: number): Record<string, string> {
    return {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": String(ts),
      "webhook-signature": signature,
      "x-mcp-subscription-id": subId,
    };
  }

  /** POST a single-use challenge signed with the offered secret; the callback must answer 2xx and echo it. */
  async function verify(subId: string, url: string, secret: string): Promise<void> {
    const challenge = randomBytes(24).toString("base64url");
    const id = "msg_verification_" + randomBytes(12).toString("hex");
    const body = JSON.stringify({ type: "verification", challenge });
    const ts = Math.floor(now() / 1000);
    let res: WebhookResponse;
    try {
      res = await post(url, headersFor(subId, id, signWebhook(secret, id, ts, body), ts), body, postOpts);
    } catch (e) {
      if (e instanceof CallbackError) throw new RpcError(CALLBACK_ENDPOINT_ERROR, e.message, { reason: e.reason });
      throw new RpcError(CALLBACK_ENDPOINT_ERROR, "callback verification failed", { reason: "connection_failed" });
    }
    let echoed: unknown;
    try {
      echoed = (JSON.parse(res.body) as { challenge?: unknown } | null)?.challenge;
    } catch {
      echoed = undefined;
    }
    const a = Buffer.from(typeof echoed === "string" ? echoed : "");
    const b = Buffer.from(challenge);
    const same = a.length === b.length && timingSafeEqual(a, b);
    if (res.status < 200 || res.status > 299 || !same) throw new RpcError(CALLBACK_ENDPOINT_ERROR, `callback did not pass the challenge (status ${res.status})`, { reason: "challenge_failed" });
  }

  function removeSubscription(id: string, why: string): void {
    const at = state.subscriptions.findIndex((s) => s.id === id);
    if (at === -1) return;
    state.subscriptions.splice(at, 1);
    const before = state.deliveries.length;
    state.deliveries = state.deliveries.filter((d) => d.subscriptionId !== id);
    log(`web: subscription ${id} removed (${why}); ${before - state.deliveries.length} queued event(s) discarded`);
  }

  function schedule(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!started || stopped) return;
    let at = Infinity;
    for (const s of state.subscriptions) {
      at = Math.min(at, s.expiresAt);
      if (busy.has(s.id)) continue;
      const head = state.deliveries.find((d) => d.subscriptionId === s.id);
      if (head) at = Math.min(at, head.nextAt);
    }
    if (at === Infinity) return;
    timer = setTimeout(tick, Math.min(Math.max(at - now(), 0), 60_000));
    timer.unref();
  }

  function tick(): void {
    timer = null;
    for (const s of state.subscriptions.slice()) run(s.id);
    schedule();
  }

  function run(id: string): void {
    if (busy.has(id) || stopped || !started) return;
    busy.add(id);
    const p: Promise<void> = pump(id)
      .catch((e: unknown) => log(`web: delivery loop failed: ${e instanceof Error ? e.message : String(e)}`))
      .then(() => {
        busy.delete(id);
        inFlight.delete(p);
        schedule();
      });
    inFlight.add(p);
  }

  /** One subscription, in order: the head is retried until it is delivered, refused for good or out of attempts. */
  async function pump(id: string): Promise<void> {
    for (;;) {
      if (stopped) return;
      const sub = state.subscriptions.find((s) => s.id === id);
      if (!sub) return;
      if (sub.expiresAt <= now()) {
        removeSubscription(id, "expired");
        saveQuietly("an expiry");
        return;
      }
      const d = state.deliveries.find((x) => x.subscriptionId === id);
      if (!d || d.nextAt > now()) return;
      if (!d.messageId) {
        // queued by a version that sent the event id as webhook-id: give it its own id once. It is sent only after it
        // is stored, so that a retry after a restart carries the same webhook-id; no attempt is counted for the wait.
        d.messageId = newMessageId();
        try {
          save();
        } catch (e) {
          d.messageId = undefined;
          const failures = (unstored.get(d) ?? 0) + 1;
          unstored.set(d, failures);
          // the same spacing as a failed attempt, so a state file that stays unwritable is not hammered
          d.nextAt = now() + Math.min(retryMax, retryMin * 2 ** Math.min(failures - 1, 20));
          log(`web: event ${d.eventId} for ${id} not sent (its message id could not be stored: ${e instanceof Error ? e.message : String(e)}); will retry`);
          return;
        }
      }
      const messageId = d.messageId;
      const ts = Math.floor(now() / 1000);
      let status = 0;
      let failure = "";
      try {
        status = (await post(sub.url, headersFor(sub.id, messageId, signatures(sub, messageId, ts, d.body), ts), d.body, postOpts)).status;
      } catch (e) {
        failure = e instanceof CallbackError ? e.reason : e instanceof Error ? e.message : String(e);
      }
      // unsubscribed (or replaced) while the request was out: nothing of it is ours any more
      const at = state.deliveries.indexOf(d);
      if (at === -1) continue;
      if (status >= 200 && status <= 299) {
        state.deliveries.splice(at, 1);
        saveQuietly("a delivery");
        continue;
      }
      d.attempts++;
      // 410 and 413 end this delivery only (no retry); the subscription and the rest of its queue stay
      if (status === 410 || status === 413 || d.attempts >= maxAttempts) {
        state.deliveries.splice(at, 1);
        state.dropped++;
        log(`web: event ${d.eventId} for ${id} dropped (${status === 410 || status === 413 ? `the callback answered ${status}` : `${d.attempts} attempts failed`}); the message stays unread for check_messages`);
        saveQuietly("a drop");
        continue;
      }
      d.nextAt = now() + Math.min(retryMax, retryMin * 2 ** Math.min(d.attempts - 1, 20));
      log(`web: event ${d.eventId} for ${id} not delivered (${failure || `status ${status}`}), attempt ${d.attempts}; will retry`);
      saveQuietly("a failed attempt");
      return;
    }
  }

  return {
    list: () => ({ events: EVENT_DEFINITIONS }),

    async subscribe(principal, params) {
      requirePrincipal(principal);
      const t = parseTarget(params);
      const secret = t.delivery.secret;
      if (typeof secret !== "string" || !decodeSecret(secret)) throw new RpcError(INVALID_PARAMS, "delivery.secret must be whsec_ followed by the base64 of 24 to 64 bytes");
      const p = params as Record<string, unknown>;
      let ttl = defaultTtl;
      if (p.ttlMs === null) ttl = maxTtl; // no subscription without an end: the longest we grant
      else if (p.ttlMs !== undefined) {
        if (typeof p.ttlMs !== "number" || !Number.isFinite(p.ttlMs) || p.ttlMs <= 0) throw new RpcError(INVALID_PARAMS, "ttlMs must be a positive number or null");
        ttl = Math.min(Math.max(p.ttlMs, minTtl), maxTtl);
      }
      const id = subscriptionId(principal, t.url, t.name, t.args);
      if (!state.subscriptions.some((s) => s.id === id) && state.subscriptions.length >= MAX_SUBSCRIPTIONS) throw new RpcError(RESOURCE_EXHAUSTED, "too many subscriptions", { limit: "subscriptions", max: MAX_SUBSCRIPTIONS });

      const cacheKey = principal + "\n" + t.url;
      if ((verified.get(cacheKey) ?? 0) <= now()) {
        await verify(id, t.url, secret);
        verified.set(cacheKey, now() + verifyCacheMs);
      }

      // looked up after the await: a concurrent subscribe / unsubscribe may have changed the list
      const existing = state.subscriptions.find((s) => s.id === id);
      const snapshot = JSON.stringify(state.subscriptions);
      const expiresAt = now() + ttl;
      if (existing) {
        if (existing.secret !== secret) {
          existing.previousSecret = existing.secret;
          existing.previousSecretUntil = now() + rotationMs;
          existing.secret = secret;
        }
        existing.expiresAt = expiresAt;
      } else {
        state.subscriptions.push({ id, principal, name: t.name, arguments: t.args, url: t.url, secret, expiresAt, createdAt: now() });
      }
      try {
        save();
      } catch (e) {
        state.subscriptions = JSON.parse(snapshot) as Subscription[];
        throw new RpcError(-32603, `subscription could not be stored: ${e instanceof Error ? e.message : String(e)}`);
      }
      schedule();
      return { id, refreshBefore: new Date(expiresAt).toISOString(), cursor: null, truncated: false };
    },

    unsubscribe(principal, params) {
      requirePrincipal(principal);
      const t = parseTarget(params);
      const id = subscriptionId(principal, t.url, t.name, t.args);
      if (state.subscriptions.some((s) => s.id === id)) {
        // removeSubscription splices the list and replaces the queue: keep both to put them back
        const subscriptionsBefore = state.subscriptions.slice();
        const deliveriesBefore = state.deliveries;
        removeSubscription(id, "unsubscribed");
        try {
          save();
        } catch (e) {
          // not stored: the subscription is still there (also after a restart), so a retry must not look done
          state.subscriptions = subscriptionsBefore;
          state.deliveries = deliveriesBefore;
          log(`web: subscription ${id} kept (the removal could not be stored)`);
          throw new RpcError(-32603, `unsubscribe could not be stored: ${e instanceof Error ? e.message : String(e)}`);
        }
        schedule();
      }
      return {};
    },

    publish(ev) {
      if (seen.has(ev.key)) return 0;
      const eventId = eventIdOf(ev.key);
      const body = JSON.stringify({ eventId, name: EVENT_MESSAGE_RECEIVED, timestamp: ev.timestamp, data: ev.data, cursor: null });
      const tooBig = Buffer.byteLength(body, "utf8") > MAX_EVENT_BYTES;
      const deliveriesBefore = state.deliveries.slice();
      const seenBefore = state.seen.slice();
      const droppedBefore = state.dropped;
      let queued = 0;
      for (const s of state.subscriptions) {
        if (s.expiresAt <= now()) continue;
        const from = s.arguments.from;
        if (from !== undefined && from !== ev.from.id && from !== ev.from.name) continue;
        if (tooBig) {
          state.dropped++;
          continue;
        }
        const mine = state.deliveries.filter((d) => d.subscriptionId === s.id);
        if (mine.length >= MAX_QUEUE_PER_SUBSCRIPTION) {
          // the oldest waiting one that is not on the wire (the head may be) gives way
          const victim = mine[busy.has(s.id) ? 1 : 0] ?? mine[0];
          state.deliveries.splice(state.deliveries.indexOf(victim), 1);
          state.dropped++;
          log(`web: queue of ${s.id} is full; event ${victim.eventId} dropped`);
        }
        state.deliveries.push({ eventId, messageId: newMessageId(), subscriptionId: s.id, body, attempts: 0, nextAt: now() });
        queued++;
      }
      state.seen.push(ev.key);
      if (state.seen.length > maxSeen) state.seen.splice(0, state.seen.length - maxSeen);
      try {
        save();
      } catch (e) {
        state.deliveries = deliveriesBefore;
        state.seen = seenBefore;
        state.dropped = droppedBefore;
        throw e;
      }
      seen.clear();
      for (const k of state.seen) seen.add(k);
      if (queued > 0) schedule();
      return queued;
    },

    start() {
      if (stopped) return;
      started = true;
      schedule();
    },

    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await Promise.all([...inFlight]);
    },

    stats: () => ({ subscriptions: state.subscriptions.length, queued: state.deliveries.length, dropped: state.dropped }),
  };
}
