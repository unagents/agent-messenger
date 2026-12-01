import { describe, expect, it } from "vitest";
import {
  BYE_REASONS,
  CHANNEL_KINDS,
  CHANNEL_META_KEY_PATTERN,
  CHANNEL_META_KEYS,
  CONFIRM_TOOL,
  EVENTS_CONTENT_TYPE,
  EVENTS_MEDIA_TYPE,
  EVENTS_ROUTE,
  EventDecodeError,
  FEATURE_EVENTS,
  KEEPALIVE_INTERVAL_MS,
  KEEPALIVE_TIMEOUT_MS,
  PEER_DOWN_REASONS,
  RECONNECT_MAX_MS,
  RECONNECT_MIN_MS,
  STREAM_ERROR_CODES,
  STREAM_EVENT_TYPES,
  STREAM_STATES,
  type StreamEvent,
  UNCONFIRMED_CALL_LIMIT,
  channelMeta,
  createEventDecoder,
  decodeEvent,
  encodeEvent,
  splitEventLines,
} from "../src/index.js";

const samples: StreamEvent[] = [
  { type: "hello", broker_id: "b1", version: "0.13.0", server_time: "2026-12-01T00:00:00.000Z", keepalive_ms: 15000 },
  { type: "message", message_id: 42, mode: "pull", from_id: "p1", from_name: "cap" },
  { type: "message", message_id: 43, mode: "peer_down", from_id: "broker", from_name: "broker" },
  { type: "keepalive" },
  { type: "bye", reason: "replaced" },
  { type: "bye", reason: "shutdown" },
];

describe("constants", () => {
  it("route, headers, feature", () => {
    expect(EVENTS_ROUTE).toBe("/events");
    expect(EVENTS_CONTENT_TYPE).toBe("application/x-ndjson; profile=am-events");
    expect(EVENTS_CONTENT_TYPE.startsWith(EVENTS_MEDIA_TYPE)).toBe(true);
    expect(FEATURE_EVENTS).toBe("events");
  });
  it("timing", () => {
    expect(KEEPALIVE_INTERVAL_MS).toBe(15_000);
    expect(KEEPALIVE_TIMEOUT_MS).toBe(2 * KEEPALIVE_INTERVAL_MS);
    expect(RECONNECT_MIN_MS).toBe(500);
    expect(RECONNECT_MAX_MS).toBe(10_000);
  });
  it("enumerations", () => {
    expect(STREAM_EVENT_TYPES).toEqual(["hello", "message", "keepalive", "bye"]);
    expect(BYE_REASONS).toEqual(["replaced", "shutdown", "removed"]);
    expect(PEER_DOWN_REASONS).toEqual(["timeout", "unregistered", "disconnected"]);
    expect(STREAM_STATES).toEqual(["resolving", "connecting", "streaming", "backoff", "old_broker"]);
    expect(STREAM_ERROR_CODES).toContain("BROKER_TOO_OLD");
    expect(STREAM_ERROR_CODES).toContain("CHANNEL_UNCONFIRMED");
    expect(STREAM_ERROR_CODES).toContain("CHANNEL_TOKEN_MISMATCH");
    expect(CONFIRM_TOOL).toBe("confirm_channel");
    expect(UNCONFIRMED_CALL_LIMIT).toBe(3);
  });
  it("channel meta keys are identifiers and cover every kind", () => {
    expect(Object.keys(CHANNEL_META_KEYS).sort()).toEqual([...CHANNEL_KINDS].sort());
    for (const keys of Object.values(CHANNEL_META_KEYS)) {
      expect(keys[0]).toBe("kind");
      for (const k of keys) expect(CHANNEL_META_KEY_PATTERN.test(k)).toBe(true);
    }
    expect(CHANNEL_META_KEY_PATTERN.test("from-name")).toBe(false);
  });
});

describe("channelMeta", () => {
  it("stringifies, drops empty / undefined / invalid keys", () => {
    expect(channelMeta({ kind: "unread", count: 3, from_name: "", from_id: undefined, protocol: null, "bad-key": "x", ok: true })).toEqual({
      kind: "unread",
      count: "3",
      ok: "true",
    });
  });
});

describe("encode / decode", () => {
  it("round trip", () => {
    for (const e of samples) {
      const line = encodeEvent(e);
      expect(line.endsWith("\n")).toBe(true);
      expect(line.indexOf("\n")).toBe(line.length - 1);
      expect(decodeEvent(line.slice(0, -1))).toEqual(e);
    }
  });
  it("ignores trailing CR and unknown extra fields", () => {
    expect(decodeEvent('{"type":"keepalive","x":1}\r')).toEqual({ type: "keepalive" });
  });
  it.each([
    ["not json", "{"],
    ["array", "[]"],
    ["null", "null"],
    ["unknown type", '{"type":"nope"}'],
    ["no type", '{"a":1}'],
    ["hello missing broker_id", '{"type":"hello","version":"1","server_time":"t","keepalive_ms":1}'],
    ["hello bad keepalive", '{"type":"hello","broker_id":"b","version":"1","server_time":"t","keepalive_ms":0}'],
    ["message bad mode", '{"type":"message","message_id":1,"mode":"x","from_id":"a","from_name":"b"}'],
    ["message float id", '{"type":"message","message_id":1.5,"mode":"pull","from_id":"a","from_name":"b"}'],
    ["message id as string", '{"type":"message","message_id":"1","mode":"pull","from_id":"a","from_name":"b"}'],
    ["bye bad reason", '{"type":"bye","reason":"x"}'],
  ])("rejects %s", (_n, line) => {
    expect(() => decodeEvent(line)).toThrow(EventDecodeError);
  });
});

describe("splitEventLines", () => {
  it("keeps the incomplete tail and skips empty lines", () => {
    const r1 = splitEventLines("", '{"type":"keep');
    expect(r1).toEqual({ lines: [], rest: '{"type":"keep' });
    const r2 = splitEventLines(r1.rest, 'alive"}\n\n{"type":"bye","reason":"shutdown"}\n{"ty');
    expect(r2.lines).toEqual(['{"type":"keepalive"}', '{"type":"bye","reason":"shutdown"}']);
    expect(r2.rest).toBe('{"ty');
  });
  it("throws on a line over the limit", () => {
    expect(() => splitEventLines("", "x".repeat(11), 10)).toThrow(EventDecodeError);
    expect(() => splitEventLines("", `${"x".repeat(11)}\n`, 10)).toThrow(EventDecodeError);
  });
});

describe("createEventDecoder", () => {
  const all = samples.map(encodeEvent).join("");

  it("decodes the same events for every chunk boundary (string)", () => {
    for (let i = 0; i <= all.length; i++) {
      const d = createEventDecoder();
      const got = [...d.push(all.slice(0, i)), ...d.push(all.slice(i))];
      expect(got).toEqual(samples.map((event) => ({ ok: true, event })));
      expect(d.pending()).toBe("");
    }
  });

  it("handles a multi-byte character split across byte chunks", () => {
    const e: StreamEvent = { type: "message", message_id: 1, mode: "push", from_id: "p", from_name: "日本語の名前" };
    const bytes = new TextEncoder().encode(encodeEvent(e));
    for (let i = 0; i <= bytes.length; i++) {
      const d = createEventDecoder();
      const got = [...d.push(bytes.slice(0, i)), ...d.push(bytes.slice(i))];
      expect(got).toEqual([{ ok: true, event: e }]);
    }
  });

  it("reports a bad line and keeps going", () => {
    const d = createEventDecoder();
    const got = d.push('garbage\n{"type":"keepalive"}\n');
    expect(got[0]?.ok).toBe(false);
    expect(got[1]).toEqual({ ok: true, event: { type: "keepalive" } });
  });
});
