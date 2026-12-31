/**
 * Event stream from broker to client (`GET /events`) and the channel contract of the stdio host.
 * Design: docs/design/channel-push.md (3 章, 4 章, 5.3 「単位の間の取り決め」).
 * Types, constants and pure helpers only. No I/O.
 */

import type { MessageMode } from "./http.js";

// --- Route and headers ---

/** Streaming route. `GET /events?id=<peer id>`; same auth as the other routes (optional Bearer token). */
export const EVENTS_ROUTE = "/events" as const;

/** Query of `GET /events`. */
export interface EventsQuery {
  /** Peer id returned by `/register`. */
  id: string;
  /** The registering process's `pid` / `hostname` (design 形82): a mismatch is answered 404 unknown peer. Optional. */
  pid?: number;
  hostname?: string;
}

/** `Content-Type` of a `/events` response. */
export const EVENTS_CONTENT_TYPE = "application/x-ndjson; profile=am-events";

/** Media type (without parameters) a client checks to tell a new broker from an old one. */
export const EVENTS_MEDIA_TYPE = "application/x-ndjson";

/** `features` entry in `/health` of a broker that serves `/events`. */
export const FEATURE_EVENTS = "events" as const;

// --- Timing (design 0.2-8; may be tuned during implementation) ---

/** Broker sends `keepalive` this often. */
export const KEEPALIVE_INTERVAL_MS = 15_000;

/** Client treats the stream as dead after this long without any line (2 keepalives). */
export const KEEPALIVE_TIMEOUT_MS = 30_000;

/** First reconnect delay; doubled each failure, reset to this on `hello`. */
export const RECONNECT_MIN_MS = 500;

/** Upper bound of the reconnect delay. */
export const RECONNECT_MAX_MS = 10_000;

/** Max bytes of one event line (without the newline). Longer lines are a protocol error. */
export const EVENT_LINE_MAX_BYTES = 64 * 1024;

// --- Events (one JSON object per line) ---

export const STREAM_EVENT_TYPES = ["hello", "message", "keepalive", "bye"] as const;

export type StreamEventType = (typeof STREAM_EVENT_TYPES)[number];

/** First line after connecting. The client treats the stream as up on this line. */
export interface HelloEvent {
  type: "hello";
  /** Broker id (same as `/health` `id`). */
  broker_id: string;
  /** Broker package version. */
  version: string;
  /** ISO 8601 time of the broker. */
  server_time: string;
  /** Keepalive interval the broker uses (ms). */
  keepalive_ms: number;
}

/** A new message is buffered for this peer. No body: fetch with `/get-buffered-messages`. */
export interface MessageEvent {
  type: "message";
  message_id: number;
  mode: MessageMode;
  from_id: string;
  from_name: string;
  /**
   * Present: a protocol notice (#52). Absent: an ordinary notice. The broker sets it for a message whose envelope
   * is an `event` with `tools`. It names the protocol and its subject, nothing else (no tool ids, no definitions):
   * the receiver asks the subject before it fetches the message.
   */
  protocol?: MessageEventProtocol;
}

/** What a protocol notice carries (#52). */
export interface MessageEventProtocol {
  /** Protocol name (the envelope's `protocol`). */
  name: string;
  /** The envelope's `version`, when it had one. */
  version?: string;
  /** The subject of the protocol for this message: the peer to ask for the tools. */
  subject_id: string;
  subject_name: string;
}

/** Sent every `KEEPALIVE_INTERVAL_MS`. */
export interface KeepaliveEvent {
  type: "keepalive";
}

export const BYE_REASONS = ["replaced", "shutdown"] as const;

export type ByeReason = (typeof BYE_REASONS)[number];

/** Last line before the broker closes the socket. */
export interface ByeEvent {
  type: "bye";
  reason: ByeReason;
}

export type StreamEvent = HelloEvent | MessageEvent | KeepaliveEvent | ByeEvent;

/** `protocol` of a `message` line. A malformed value is dropped: the line then reads as an ordinary notice. */
function decodeMessageProtocol(p: unknown): MessageEventProtocol | undefined {
  if (typeof p !== "object" || p === null || Array.isArray(p)) return undefined;
  const { name, version, subject_id, subject_name } = p as Record<string, unknown>;
  if (typeof name !== "string" || name === "") return undefined;
  if (typeof subject_id !== "string" || subject_id === "") return undefined;
  return {
    name,
    ...(typeof version === "string" && version !== "" ? { version } : {}),
    subject_id,
    subject_name: typeof subject_name === "string" ? subject_name : "",
  };
}

// --- Client receive side → host (unit c → unit d) ---

/** States of the client receiver (design 3.3). */
export const STREAM_STATES = ["resolving", "connecting", "streaming", "backoff", "old_broker"] as const;

export type StreamState = (typeof STREAM_STATES)[number];

/** Handlers the receiver (unit c) calls on its host (unit d / library / nuxt). */
export interface StreamHandlers {
  /** A `message` event arrived. */
  onEvent(event: MessageEvent): void;
  /** Receiver state changed. `error` is set for `old_broker` and `backoff`. */
  onStreamState(state: StreamState, error?: StreamError): void;
}

/** Error codes of the event stream and the channel check (tool errors carry the code in the text). */
export const STREAM_ERROR_CODES = [
  /** Broker has no `/events` (`/health` without `features: ["events"]`, `/events` 404, or not ndjson). */
  "BROKER_TOO_OLD",
  /** `/events` answered 404 `unknown peer (re-register)`. */
  "UNKNOWN_PEER",
  /** `/events` answered 401. Do not reconnect. */
  "UNAUTHORIZED",
  /** Socket closed / error / keepalive timeout. */
  "STREAM_LOST",
  /** A line could not be decoded. */
  "BAD_EVENT",
  /** A messenger tool was called before `confirm_channel` succeeded. */
  "CHANNEL_UNCONFIRMED",
  /** `confirm_channel` was called with a token that was never issued. */
  "CHANNEL_TOKEN_MISMATCH",
] as const;

export type StreamErrorCode = (typeof STREAM_ERROR_CODES)[number];

export interface StreamError {
  code: StreamErrorCode;
  message: string;
}

// --- Channel confirm (design 4 章) ---

/** Tool the session calls with the token of the `kind=confirm` event. */
export const CONFIRM_TOOL = "confirm_channel" as const;

export interface ConfirmChannelArgs {
  token: string;
}

/** Result of `confirm_channel`. A wrong token is a tool error (`CHANNEL_TOKEN_MISMATCH`), not this shape. */
export interface ConfirmChannelResult {
  ok: true;
  /** `true` when it was already confirmed before this call. */
  already: boolean;
}

/** On this many unconfirmed tool calls the client returns the error and then exits. */
export const UNCONFIRMED_CALL_LIMIT = 3;

/** `kind` values of channel notifications (design 3.4). */
export const CHANNEL_KINDS = ["confirm", "unread", "message", "ping", "peer_down"] as const;

export type ChannelKind = (typeof CHANNEL_KINDS)[number];

/** meta keys per kind (design 3.4). All values are strings; empty values are omitted. */
export const CHANNEL_META_KEYS = {
  confirm: ["kind", "token"],
  unread: ["kind", "count", "latest_id", "seq", "from_name", "from_id", "protocol", "protocol_warning"],
  message: ["kind", "message_id", "from_name", "from_id", "reply_to", "protocol", "protocol_warning", "sent_at"],
  ping: ["kind", "from_name", "from_id"],
  peer_down: ["kind", "peer_name", "peer_id", "reason"],
} as const satisfies Record<ChannelKind, readonly string[]>;

/** Allowed meta key (Claude Code silently drops other keys). */
export const CHANNEL_META_KEY_PATTERN = /^[A-Za-z0-9_]+$/;

/** Build channel meta: keeps only valid keys and non-empty values, stringifies numbers / booleans. */
export function channelMeta(entries: Record<string, string | number | boolean | undefined | null>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(entries)) {
    if (!CHANNEL_META_KEY_PATTERN.test(k)) continue;
    if (v === undefined || v === null) continue;
    const s = String(v);
    if (s === "") continue;
    out[k] = s;
  }
  return out;
}

// --- ndjson encode / decode ---

export class EventDecodeError extends Error {
  constructor(
    message: string,
    readonly line: string,
  ) {
    super(message);
    this.name = "EventDecodeError";
  }
}

/** One event as one line, newline included. */
export function encodeEvent(event: StreamEvent): string {
  return `${JSON.stringify(event)}\n`;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const MESSAGE_MODES: readonly string[] = ["pull", "push", "ping", "peer_down"];

/** Parse one line (without newline; a trailing `\r` is ignored). Throws `EventDecodeError`. */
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
      {
        const protocol = decodeMessageProtocol(v.protocol);
        return {
          type: "message",
          message_id: v.message_id as number,
          mode: v.mode as MessageMode,
          from_id: v.from_id as string,
          from_name: v.from_name as string,
          ...(protocol ? { protocol } : {}),
        };
      }
    case "keepalive":
      return { type: "keepalive" };
    case "bye":
      if (typeof v.reason !== "string" || !(BYE_REASONS as readonly string[]).includes(v.reason)) bad("reason");
      return { type: "bye", reason: v.reason as ByeReason };
    default:
      throw new EventDecodeError(`unknown type ${JSON.stringify(v.type)}`, line);
  }
}

const te = new TextEncoder();
const utf8Bytes = (s: string): number => te.encode(s).length;

/** Result of feeding one chunk to the splitter. */
export interface SplitResult {
  /** Complete lines (newline removed, empty lines skipped). */
  lines: string[];
  /** Incomplete tail to keep for the next chunk. */
  rest: string;
}

/** Pure: split `rest + chunk` into complete lines. Throws `EventDecodeError` when the tail exceeds `maxBytes`. */
export function splitEventLines(rest: string, chunk: string, maxBytes = EVENT_LINE_MAX_BYTES): SplitResult {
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

/** One decoded line: the event, or the error of a bad line (the stream goes on). */
export type DecodedLine = { ok: true; event: StreamEvent } | { ok: false; error: EventDecodeError };

/**
 * Stateful wrapper over `splitEventLines` + `decodeEvent` for socket chunks. Byte chunks may split a
 * UTF-8 character; a streaming `TextDecoder` keeps the partial bytes.
 */
export function createEventDecoder(maxBytes = EVENT_LINE_MAX_BYTES): {
  push(chunk: string | Uint8Array): DecodedLine[];
  /** Pending incomplete text (for tests / diagnostics). */
  pending(): string;
} {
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
