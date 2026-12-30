import { connect as netConnect } from "node:net";
import type { Socket } from "node:net";
import type {
  ByeReason,
  HealthResponse,
  MessageEvent,
  MessageMode,
  StreamError,
  StreamErrorCode,
  StreamEvent,
  StreamState,
} from "@unagents/messenger-protocol";
import {
  EVENT_LINE_MAX_BYTES,
  EVENTS_MEDIA_TYPE,
  EVENTS_ROUTE,
  FEATURE_EVENTS,
  KEEPALIVE_TIMEOUT_MS,
  RECONNECT_MAX_MS,
  RECONNECT_MIN_MS,
} from "./constants.js";
import type { Logger } from "./resolve.js";

/**
 * Receiver of the broker's event stream (`GET /events`, design channel-push 3.3 / 5.3).
 *
 * The ndjson decoder is a copy of the one in `@unagents/messenger-protocol` (the client imports only types from
 * protocol, see `constants.ts`); `test/event-stream.test.ts` runs the protocol's vectors against it.
 * Transport: one long-lived HTTP/1.1 request over `node:net` (same as `broker.ts`; Perry native safe).
 */

// --- ndjson decode (copy of protocol/src/events.ts) ---

/** The `protocol` of a message event (#52): present and well formed = a protocol notice; else an ordinary notice. */
function protocolOf(p: unknown): { protocol?: NonNullable<MessageEvent["protocol"]> } {
  if (typeof p !== "object" || p === null || Array.isArray(p)) return {};
  const { name, version, subject_id, subject_name } = p as Record<string, unknown>;
  if (typeof name !== "string" || name === "") return {};
  if (typeof subject_id !== "string" || subject_id === "") return {};
  return {
    protocol: {
      name,
      ...(typeof version === "string" && version !== "" ? { version } : {}),
      subject_id,
      subject_name: typeof subject_name === "string" ? subject_name : "",
    },
  };
}

export class EventDecodeError extends Error {
  constructor(
    message: string,
    readonly line: string
  ) {
    super(message);
    this.name = "EventDecodeError";
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const MESSAGE_MODES: readonly string[] = ["pull", "push", "ping", "peer_down"];
const BYE_REASON_VALUES: readonly string[] = ["replaced", "shutdown"];

export function decodeEvent(line: string): StreamEvent {
  const text = line.endsWith("\r") ? line.slice(0, -1) : line;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new EventDecodeError("not JSON", line);
  }
  if (!isObj(v)) throw new EventDecodeError("not an object", line);
  const bad = (why: string): never => {
    throw new EventDecodeError(`${String(v && (v as { type?: unknown }).type)}: ${why}`, line);
  };
  switch (v.type) {
    case "hello":
      if (typeof v.broker_id !== "string") bad("broker_id");
      if (typeof v.version !== "string") bad("version");
      if (typeof v.server_time !== "string") bad("server_time");
      if (typeof v.keepalive_ms !== "number" || !(v.keepalive_ms > 0)) bad("keepalive_ms");
      return { type: "hello", broker_id: v.broker_id as string, version: v.version as string, server_time: v.server_time as string, keepalive_ms: v.keepalive_ms as number };
    case "message":
      if (typeof v.message_id !== "number" || !Number.isInteger(v.message_id)) bad("message_id");
      if (typeof v.mode !== "string" || !MESSAGE_MODES.includes(v.mode)) bad("mode");
      if (typeof v.from_id !== "string") bad("from_id");
      if (typeof v.from_name !== "string") bad("from_name");
      return { type: "message", message_id: v.message_id as number, mode: v.mode as MessageMode, from_id: v.from_id as string, from_name: v.from_name as string, ...protocolOf(v.protocol) };
    case "keepalive":
      return { type: "keepalive" };
    case "bye":
      if (typeof v.reason !== "string" || !BYE_REASON_VALUES.includes(v.reason)) bad("reason");
      return { type: "bye", reason: v.reason as ByeReason };
    default:
      throw new EventDecodeError(`unknown type ${JSON.stringify(v.type)}`, line);
  }
}

const te = new TextEncoder();
const utf8Bytes = (s: string): number => te.encode(s).length;

export function splitEventLines(rest: string, chunk: string, maxBytes = EVENT_LINE_MAX_BYTES): { lines: string[]; rest: string } {
  const parts = (rest + chunk).split("\n");
  const tail = parts.pop() ?? "";
  const lines: string[] = [];
  for (const p of parts) {
    if (p === "" || p === "\r") continue;
    if (utf8Bytes(p) > maxBytes) throw new EventDecodeError("line too long", p.slice(0, 80));
    lines.push(p);
  }
  if (utf8Bytes(tail) > maxBytes) throw new EventDecodeError("line too long", tail.slice(0, 80));
  return { lines, rest: tail };
}

export type DecodedLine = { ok: true; event: StreamEvent } | { ok: false; error: EventDecodeError };

export function createEventDecoder(maxBytes = EVENT_LINE_MAX_BYTES): { push(chunk: string | Uint8Array): DecodedLine[]; pending(): string } {
  const td = new TextDecoder("utf-8");
  let rest = "";
  return {
    push(chunk) {
      const text = typeof chunk === "string" ? chunk : td.decode(chunk, { stream: true });
      const r = splitEventLines(rest, text, maxBytes);
      rest = r.rest;
      return r.lines.map((line): DecodedLine => {
        try {
          return { ok: true, event: decodeEvent(line) };
        } catch (e) {
          return { ok: false, error: e instanceof EventDecodeError ? e : new EventDecodeError(String(e), line) };
        }
      });
    },
    pending: () => rest,
  };
}

// --- chunked transfer decoding (incremental) ---

/** Incremental `Transfer-Encoding: chunked` decoder. Returns the payload bytes of each fed piece. */
export function createDechunker(): { push(buf: Buffer): Buffer[]; done(): boolean } {
  let pending: Buffer = Buffer.alloc(0);
  let remaining = -1; // bytes left in the current chunk; -1 = expecting a size line; -2 = expecting CRLF after data
  let finished = false;
  return {
    push(buf) {
      const out: Buffer[] = [];
      pending = pending.length ? Buffer.concat([pending, buf]) : buf;
      while (!finished) {
        if (remaining === -1) {
          const eol = pending.indexOf("\r\n");
          if (eol === -1) break;
          const size = parseInt(pending.subarray(0, eol).toString("ascii").split(";")[0], 16);
          pending = pending.subarray(eol + 2);
          if (!Number.isFinite(size)) throw new Error("bad chunk size");
          if (size === 0) {
            finished = true;
            break;
          }
          remaining = size;
        } else if (remaining === -2) {
          if (pending.length < 2) break;
          pending = pending.subarray(2);
          remaining = -1;
        } else {
          if (pending.length === 0) break;
          const take = Math.min(remaining, pending.length);
          out.push(pending.subarray(0, take));
          pending = pending.subarray(take);
          remaining -= take;
          if (remaining === 0) remaining = -2;
        }
      }
      return out;
    },
    done: () => finished,
  };
}

// --- receive path used by the stream (Perry native safe) ---
// Perry native: an array returned from a closure-object method (createDechunker().push / createEventDecoder().push)
// does not arrive as an array at the caller. So the stream uses module functions with explicit state objects,
// returning a count and pushing results into an array the caller passes in.

export interface DechunkState {
  pending: Buffer;
  /** bytes left in the current chunk; -1 = expecting a size line; -2 = expecting CRLF after data */
  remaining: number;
  finished: boolean;
}

export function newDechunkState(): DechunkState {
  return { pending: Buffer.alloc(0), remaining: -1, finished: false };
}

/** Feed `buf` to the chunked decoder; payload pieces are pushed to `out`. Returns the number pushed. */
export function dechunkInto(st: DechunkState, buf: Buffer, out: Buffer[]): number {
  let n = 0;
  st.pending = st.pending.length > 0 ? Buffer.concat([st.pending, buf]) : buf;
  while (!st.finished) {
    if (st.remaining === -1) {
      const eol: number = st.pending.indexOf("\r\n");
      if (eol === -1) break;
      const size: number = parseInt(st.pending.subarray(0, eol).toString("ascii").split(";")[0], 16);
      st.pending = st.pending.subarray(eol + 2);
      if (!Number.isFinite(size)) throw new Error("bad chunk size");
      if (size === 0) {
        st.finished = true;
        break;
      }
      st.remaining = size;
    } else if (st.remaining === -2) {
      if (st.pending.length < 2) break;
      st.pending = st.pending.subarray(2);
      st.remaining = -1;
    } else {
      if (st.pending.length === 0) break;
      const take: number = Math.min(st.remaining, st.pending.length);
      out.push(st.pending.subarray(0, take));
      n++;
      st.pending = st.pending.subarray(take);
      st.remaining -= take;
      if (st.remaining === 0) st.remaining = -2;
    }
  }
  return n;
}

export interface LineState {
  /** bytes after the last `\n` */
  pending: Buffer;
}

export function newLineState(): LineState {
  return { pending: Buffer.alloc(0) };
}

/**
 * Split `buf` into ndjson lines (bytes are kept until `\n`, so split UTF-8 is safe) and decode each;
 * results are pushed to `out`. Returns the number pushed. Throws EventDecodeError on a line over `maxBytes`.
 */
export function decodeLinesInto(st: LineState, buf: Buffer, out: DecodedLine[], maxBytes: number = EVENT_LINE_MAX_BYTES): number {
  let n = 0;
  st.pending = st.pending.length > 0 ? Buffer.concat([st.pending, buf]) : buf;
  let j: number = st.pending.indexOf(10);
  while (j !== -1) {
    const lb: Buffer = st.pending.subarray(0, j);
    st.pending = st.pending.subarray(j + 1);
    j = st.pending.indexOf(10);
    if (lb.length === 0 || (lb.length === 1 && lb[0] === 13)) continue;
    const line: string = lb.toString("utf8");
    if (lb.length > maxBytes) throw new EventDecodeError("line too long", line.slice(0, 80));
    try {
      out.push({ ok: true, event: decodeEvent(line) });
    } catch (e) {
      out.push({ ok: false, error: e instanceof EventDecodeError ? e : new EventDecodeError(String(e), line) });
    }
    n++;
  }
  if (st.pending.length > maxBytes) throw new EventDecodeError("line too long", st.pending.subarray(0, 80).toString("utf8"));
  return n;
}

// --- receiver ---

export interface EventStreamOptions {
  /** Current broker base URL (`""` = not resolved). */
  getUrl(): string;
  /** Current peer id (`null` = not registered). */
  getPeerId(): string | null;
  /** The registering process's pid / hostname, sent with `/events` (design 形82). */
  getOwner?(): { pid: number; hostname: string };
  token: string;
  log: Logger;
  /** GET /health of the current broker (`null` = unreachable). */
  health(): Promise<HealthResponse | null>;
  /** `hello` arrived (the stream is up): fetch what was missed while disconnected. */
  onHello(): void | Promise<void>;
  /** A `message` event. */
  onMessage(event: MessageEvent): void | Promise<void>;
  /** State change (with the error for `old_broker` / `backoff`). */
  onState(state: StreamState, error?: StreamError): void;
  /** `/events` answered 404 unknown peer: register again (the stream reconnects afterwards). */
  onUnknownPeer(): Promise<void>;
  /** `bye(replaced)` closed the stream quietly; the owner reconnects after its next registration check (design 形80). */
  onReplaced?(): void;
  /** Called before every (re)connect attempt; the host may re-resolve the broker here. */
  beforeConnect?(): Promise<void>;
  /** Timing (tests shorten them). */
  keepaliveTimeoutMs?: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
}

export interface EventStream {
  start(): void;
  /** Drop the current connection and connect again now (broker switch). */
  restart(): void;
  stop(): void;
  state(): StreamState;
  /** The last error (set in `old_broker` / `backoff`, cleared on `hello`). */
  error(): StreamError | null;
}

function streamError(code: StreamErrorCode, message: string): StreamError {
  return { code, message };
}

export const BROKER_TOO_OLD_MESSAGE = "broker が古い（/events が無い）。broker を上げよ";

export function createEventStream(opts: EventStreamOptions): EventStream {
  const kaTimeout = opts.keepaliveTimeoutMs ?? KEEPALIVE_TIMEOUT_MS;
  const minDelay = opts.reconnectMinMs ?? RECONNECT_MIN_MS;
  const maxDelay = opts.reconnectMaxMs ?? RECONNECT_MAX_MS;
  let st: StreamState = "resolving";
  let err: StreamError | null = null;
  let delay = minDelay;
  let running = false;
  let sock: Socket | null = null;
  let gen = 0; // connection generation; stale callbacks compare against it
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let kaTimer: ReturnType<typeof setTimeout> | null = null;

  function setState(s: StreamState, e?: StreamError) {
    st = s;
    if (e) err = e;
    else if (s === "streaming") err = null;
    opts.onState(s, e);
  }

  function clearTimers() {
    if (retryTimer) clearTimeout(retryTimer);
    if (kaTimer) clearTimeout(kaTimer);
    retryTimer = null;
    kaTimer = null;
  }

  function drop() {
    gen++;
    clearTimers();
    if (sock) {
      sock.removeAllListeners("close");
      sock.destroy();
      sock = null;
    }
  }

  function schedule(ms: number) {
    if (!running) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void attempt();
    }, ms);
  }

  /** Connection lost / failed: back off and try again. */
  function lost(e: StreamError) {
    drop();
    if (!running) return;
    setState("backoff", e);
    const d = delay;
    delay = Math.min(delay * 2, maxDelay);
    schedule(d);
  }

  function oldBroker(detail: string) {
    drop();
    if (!running) return;
    opts.log(`Broker ${opts.getUrl()} has no /events (${detail}) — BROKER_TOO_OLD`);
    setState("old_broker", streamError("BROKER_TOO_OLD", `${BROKER_TOO_OLD_MESSAGE} (${opts.getUrl()})`));
    delay = Math.min(delay * 2, maxDelay);
    schedule(maxDelay); // keep re-resolving (beforeConnect) until a new broker is found
  }

  function armKeepalive(g: number) {
    if (kaTimer) clearTimeout(kaTimer);
    kaTimer = setTimeout(() => {
      if (g !== gen) return;
      opts.log(`No line from /events for ${kaTimeout} ms — reconnecting`);
      lost(streamError("STREAM_LOST", `keepalive timeout (${kaTimeout} ms)`));
    }, kaTimeout);
  }

  async function attempt() {
    if (!running) return;
    const g = ++gen;
    if (st !== "old_broker") setState("resolving");
    try {
      if (opts.beforeConnect) await opts.beforeConnect();
    } catch (e) {
      opts.log(`beforeConnect failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!running || g !== gen) return;
    const url = opts.getUrl();
    const id = opts.getPeerId();
    if (!url || !id) {
      lost(streamError("STREAM_LOST", "broker not resolved / not registered"));
      return;
    }
    const h = await opts.health();
    if (!running || g !== gen) return;
    if (!h) {
      lost(streamError("STREAM_LOST", `broker ${url} unreachable`));
      return;
    }
    if (!Array.isArray(h.features) || !h.features.includes(FEATURE_EVENTS)) {
      oldBroker("no events in /health features");
      return;
    }
    setState("connecting");
    open(url, id, g);
  }

  function open(base: string, id: string, g: number) {
    let u: URL;
    try {
      const owner = opts.getOwner?.();
      const who = owner ? `&pid=${owner.pid}&hostname=${encodeURIComponent(owner.hostname)}` : "";
      u = new URL(`${base}${EVENTS_ROUTE}?id=${encodeURIComponent(id)}${who}`);
    } catch (e) {
      lost(streamError("STREAM_LOST", String(e)));
      return;
    }
    const host = u.hostname;
    const port = u.port ? Number(u.port) : 80;
    const s = netConnect(port, host);
    sock = s;
    let head: Buffer = Buffer.alloc(0);
    let headerDone = false;
    let dechunk: DechunkState | null = null;
    const lineSt: LineState = newLineState();
    /** a 404 answer's body read so far (null: not a 404); `len404` = its Content-Length (-1: read to the close) */
    let body404: Buffer | null = null;
    let len404 = -1;
    let decided404 = false;
    armKeepalive(g); // also bounds the connect + header phase

    const decide404 = () => {
      if (decided404 || g !== gen) return;
      decided404 = true;
      const body = body404 === null ? "" : body404.toString("utf8");
      drop();
      if (body.includes("unknown peer")) {
        setState("backoff", streamError("UNKNOWN_PEER", "unknown peer (re-register)"));
        void opts
          .onUnknownPeer()
          .catch(() => {})
          .then(() => schedule(minDelay));
        return;
      }
      // /health listed events, so this is not an old broker: retry with backoff
      lost(streamError("STREAM_LOST", `/events answered 404 (${body.slice(0, 80)})`));
    };

    const handleBody = async (buf: Buffer) => {
      const pieces: Buffer[] = [];
      if (dechunk !== null) dechunkInto(dechunk, buf, pieces);
      else pieces.push(buf);
      for (let pi = 0; pi < pieces.length; pi++) {
        const p: Buffer = pieces[pi];
        const lines: DecodedLine[] = [];
        try {
          decodeLinesInto(lineSt, p, lines);
        } catch (e) {
          lost(streamError("BAD_EVENT", e instanceof Error ? e.message : String(e)));
          return;
        }
        for (let li = 0; li < lines.length; li++) {
          const l: DecodedLine = lines[li];
          if (g !== gen) return;
          armKeepalive(g);
          if (!l.ok) {
            opts.log(`Bad event line ignored: ${l.error.message}`);
            continue;
          }
          const ev = l.event;
          if (ev.type === "hello") {
            delay = minDelay;
            setState("streaming");
            try {
              await opts.onHello();
            } catch (e) {
              opts.log(`Fetch after hello failed: ${e instanceof Error ? e.message : String(e)}`);
            }
          } else if (ev.type === "message") {
            try {
              await opts.onMessage(ev);
            } catch (e) {
              opts.log(`Message event handling failed: ${e instanceof Error ? e.message : String(e)}`);
            }
          } else if (ev.type === "bye") {
            if (ev.reason === "replaced") {
              // this id's registration was removed (name inherited / sweep / unregister / same pid register):
              // close quietly, no STREAM_LOST, no backoff, no reconnect here. The owner reconnects after its
              // next registration check (heartbeat / re-register) through restart() (design 形80).
              drop();
              setState("resolving");
              if (opts.onReplaced) opts.onReplaced();
              return;
            }
            opts.log(`Broker said bye (${ev.reason}) — reconnecting`);
            lost(streamError("STREAM_LOST", `bye (${ev.reason})`));
            return;
          }
        }
      }
    };

    // process chunks strictly in order
    let chain: Promise<void> = Promise.resolve();
    s.on("connect", () => {
      const lines = [`GET ${u.pathname}${u.search} HTTP/1.1`, `Host: ${host}:${port}`, "Accept: application/x-ndjson", "Connection: close"];
      if (opts.token) lines.push(`Authorization: Bearer ${opts.token}`);
      s.write(lines.join("\r\n") + "\r\n\r\n");
    });
    s.on("data", (d: Buffer) => {
      if (g !== gen) return;
      if (!headerDone) {
        head = Buffer.concat([head, d]);
        const sep = head.indexOf("\r\n\r\n");
        if (sep === -1) return;
        headerDone = true;
        const headLines = head.subarray(0, sep).toString("utf8").split("\r\n");
        const status = Number(headLines[0].split(" ")[1]);
        const hd: Record<string, string> = {};
        for (let i = 1; i < headLines.length; i++) {
          const c = headLines[i].indexOf(":");
          if (c !== -1) hd[headLines[i].slice(0, c).trim().toLowerCase()] = headLines[i].slice(c + 1).trim();
        }
        const rest = head.subarray(sep + 4);
        if (status === 401) {
          drop();
          opts.log("/events answered 401 — not reconnecting (check AGENT_MESSENGER_TOKEN)");
          running = false;
          setState("backoff", streamError("UNAUTHORIZED", "broker rejected the token (401)"));
          return;
        }
        if (status === 404) {
          // the body may come in a later piece: decide once it is read in full (Content-Length, or the close).
          // An old broker is told by /health features only (checked before connecting), never by this 404.
          body404 = rest;
          const cl = Number(hd["content-length"]);
          if (Number.isFinite(cl) && cl >= 0) len404 = cl;
          if (len404 >= 0 && body404.length >= len404) decide404();
          return;
        }
        if (status !== 200) {
          lost(streamError("STREAM_LOST", `/events answered ${status}`));
          return;
        }
        if (!(hd["content-type"] ?? "").toLowerCase().startsWith(EVENTS_MEDIA_TYPE)) {
          oldBroker(`content-type ${hd["content-type"] ?? "(none)"}`);
          return;
        }
        if ((hd["transfer-encoding"] ?? "").toLowerCase() === "chunked") dechunk = newDechunkState();
        if (rest.length > 0) chain = chain.then(() => handleBody(rest));
        return;
      }
      if (body404 !== null) {
        body404 = Buffer.concat([body404, d]);
        if (len404 >= 0 && body404.length >= len404) decide404();
        return;
      }
      chain = chain.then(() => handleBody(d));
    });
    s.on("error", (e: Error) => {
      if (g !== gen) return;
      lost(streamError("STREAM_LOST", e.message));
    });
    s.on("close", () => {
      if (g !== gen) return;
      if (body404 !== null) {
        decide404();
        return;
      }
      void chain.then(() => {
        if (g === gen) lost(streamError("STREAM_LOST", "connection closed"));
      });
    });
  }

  return {
    start() {
      if (running) return;
      running = true;
      delay = minDelay;
      void attempt();
    },
    restart() {
      if (!running) return;
      drop();
      delay = minDelay;
      void attempt();
    },
    stop() {
      running = false;
      drop();
    },
    state: () => st,
    error: () => err,
  };
}
