/**
 * Receiver of `GET /events` (design channel-push 3.3 / 5.3) against a fake broker (a small raw HTTP server in the test).
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";
import * as protocol from "@unagents/messenger-protocol";
import type { MessageEvent, StreamError, StreamState } from "@unagents/messenger-protocol";
import { afterEach, describe, expect, it } from "vitest";
import * as local from "../../core/src/constants.js";
import { createEventDecoder, createEventStream, dechunkInto, decodeEvent, decodeLinesInto, newDechunkState, newLineState, splitEventLines } from "../../core/src/event-stream.js";
import type { DecodedLine, EventStream } from "../../core/src/event-stream.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe("client copies match @unagents/messenger-protocol", () => {
  it("constants", () => {
    expect(local.EVENTS_ROUTE).toBe(protocol.EVENTS_ROUTE);
    expect(local.EVENTS_MEDIA_TYPE).toBe(protocol.EVENTS_MEDIA_TYPE);
    expect(local.FEATURE_EVENTS).toBe(protocol.FEATURE_EVENTS);
    expect(local.KEEPALIVE_TIMEOUT_MS).toBe(protocol.KEEPALIVE_TIMEOUT_MS);
    expect(local.RECONNECT_MIN_MS).toBe(protocol.RECONNECT_MIN_MS);
    expect(local.RECONNECT_MAX_MS).toBe(protocol.RECONNECT_MAX_MS);
    expect(local.EVENT_LINE_MAX_BYTES).toBe(protocol.EVENT_LINE_MAX_BYTES);
  });

  const LINES = [
    '{"type":"hello","broker_id":"vm202","version":"0.13.0","server_time":"2026-12-01T19:40:00.000Z","keepalive_ms":15000}',
    '{"type":"message","message_id":42,"mode":"pull","from_id":"a1b2c3","from_name":"master-cap"}',
    '{"type":"keepalive"}',
    '{"type":"bye","reason":"replaced"}',
    '{"type":"keepalive","extra":1}\r',
    '{"type":"nope"}',
    '{"type":"bye","reason":"x"}',
    '{"type":"message","message_id":1.5,"mode":"pull","from_id":"a","from_name":"b"}',
    "not json",
    "[]",
  ];

  it("decodeEvent agrees on every vector", () => {
    for (const l of LINES) {
      let a: unknown;
      let b: unknown;
      try {
        a = protocol.decodeEvent(l);
      } catch (e) {
        a = `error ${(e as Error).message}`;
      }
      try {
        b = decodeEvent(l);
      } catch (e) {
        b = `error ${(e as Error).message}`;
      }
      expect(b).toEqual(a);
    }
  });

  it("splitEventLines and the streaming decoder agree (split UTF-8)", () => {
    const text = LINES.slice(0, 4).join("\n") + '\n{"type":"message","message_id":1,"mode":"push","from_id":"x","from_name":"日本語"}\n';
    expect(splitEventLines("", text)).toEqual(protocol.splitEventLines("", text));
    const bytes = new TextEncoder().encode(text);
    const p = protocol.createEventDecoder();
    const c = createEventDecoder();
    for (let i = 0; i < bytes.length; i += 7) {
      const part = bytes.subarray(i, i + 7);
      expect(JSON.stringify(c.push(part))).toBe(JSON.stringify(p.push(part)));
    }
  });

  it("decodeLinesInto / dechunkInto (native-safe path) agree with the protocol decoder", () => {
    const text = LINES.join("\n") + '\n\r\n{"type":"message","message_id":1,"mode":"push","from_id":"x","from_name":"日本語"}\n';
    const bytes = Buffer.from(text, "utf8");
    for (const step of [1, 3, 7, 64]) {
      const p = protocol.createEventDecoder();
      const want: unknown[] = [];
      const st = newLineState();
      const got: DecodedLine[] = [];
      for (let i = 0; i < bytes.length; i += step) {
        const part = bytes.subarray(i, i + step);
        want.push(...p.push(part));
        decodeLinesInto(st, part, got);
      }
      expect(JSON.stringify(got)).toBe(JSON.stringify(want));
    }
    // chunked: same bytes wrapped in chunks, fed in odd pieces
    let wire = "";
    for (let i = 0; i < bytes.length; i += 10) {
      const c = bytes.subarray(i, i + 10);
      wire += c.length.toString(16) + "\r\n" + c.toString("latin1") + "\r\n";
    }
    wire += "0\r\n\r\n";
    const wireBytes = Buffer.from(wire, "latin1");
    const ds = newDechunkState();
    const out: Buffer[] = [];
    for (let i = 0; i < wireBytes.length; i += 5) dechunkInto(ds, wireBytes.subarray(i, i + 5), out);
    expect(Buffer.concat(out).equals(bytes)).toBe(true);
    expect(ds.finished).toBe(true);
    expect(() => decodeLinesInto(newLineState(), Buffer.from("x".repeat(20)), [], 10)).toThrow("line too long");
  });
});

interface FakeBroker {
  url: string;
  sockets: Socket[];
  events: number;
  features: string[] | undefined;
  eventsMode: "ok" | "404-route" | "404-peer" | "404-peer-split" | "json";
  close(): Promise<void>;
}

/** Fake broker: GET /health and GET /events (chunked ndjson, kept open; the test writes lines). */
async function fakeBroker(): Promise<FakeBroker> {
  const fb: FakeBroker = {
    url: "",
    sockets: [],
    events: 0,
    features: ["events"],
    eventsMode: "ok",
    close: async () => {},
  };
  const all = new Set<Socket>();
  const server: Server = createServer((s) => {
    all.add(s);
    s.on("close", () => all.delete(s));
    s.on("error", () => {});
    let buf = "";
    s.on("data", (d) => {
      buf += d.toString();
      if (!buf.includes("\r\n\r\n")) return;
      const path = buf.split(" ")[1];
      if (path === "/health") {
        const body = JSON.stringify({ status: "ok", peers: 0, id: "fake", version: "0", features: fb.features });
        s.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
        return;
      }
      if (path.startsWith("/events")) {
        fb.events++;
        if (fb.eventsMode === "404-route" || fb.eventsMode === "404-peer") {
          const body = fb.eventsMode === "404-peer" ? '{"error":"unknown peer (re-register)"}' : "not found";
          s.end(`HTTP/1.1 404 Not Found\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
          return;
        }
        if (fb.eventsMode === "404-peer-split") {
          // header and body in separate pieces
          const body = '{"error":"unknown peer (re-register)"}';
          s.write(`HTTP/1.1 404 Not Found\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`);
          setTimeout(() => s.end(body), 30);
          return;
        }
        const ct = fb.eventsMode === "json" ? "application/json" : protocol.EVENTS_CONTENT_TYPE;
        s.write(`HTTP/1.1 200 OK\r\nContent-Type: ${ct}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n`);
        fb.sockets.push(s);
        return;
      }
      s.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  fb.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fb.close = () =>
    new Promise<void>((r) => {
      for (const s of all) s.destroy();
      server.close(() => r());
    });
  return fb;
}

/** Write raw bytes as one HTTP chunk. */
function chunk(s: Socket, text: string | Buffer) {
  const b = typeof text === "string" ? Buffer.from(text) : text;
  s.write(`${b.length.toString(16)}\r\n`);
  s.write(b);
  s.write("\r\n");
}

const HELLO = '{"type":"hello","broker_id":"fake","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":100}\n';
const msgLine = (id: number) => `{"type":"message","message_id":${id},"mode":"pull","from_id":"a","from_name":"日本語"}\n`;

async function until(cond: () => boolean, ms = 3000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await sleep(10);
  }
}

describe("event stream receiver", () => {
  let fb: FakeBroker | null = null;
  let fb2: FakeBroker | null = null;
  let es: EventStream | null = null;
  afterEach(async () => {
    es?.stop();
    await fb?.close();
    await fb2?.close();
    fb = fb2 = es = null;
  });

  function start(over: { url?: () => string; onUnknownPeer?: () => Promise<void>; log?: (m: string) => void } = {}) {
    const rec = { hellos: 0, messages: [] as MessageEvent[], states: [] as [StreamState, StreamError | undefined][] };
    es = createEventStream({
      getUrl: over.url ?? (() => fb!.url),
      getPeerId: () => "p1",
      token: "",
      log: over.log ?? (() => {}),
      health: async () => {
        const u = (over.url ?? (() => fb!.url))();
        const s = u === fb2?.url ? fb2 : fb!;
        return { status: "ok", peers: 0, id: "fake", version: "0", features: s.features } as never;
      },
      onHello: () => {
        rec.hellos++;
      },
      onMessage: (e) => {
        rec.messages.push(e);
      },
      onState: (s, e) => {
        rec.states.push([s, e]);
      },
      onUnknownPeer: over.onUnknownPeer ?? (async () => {}),
      keepaliveTimeoutMs: 300,
      reconnectMinMs: 20,
      reconnectMaxMs: 80,
    });
    es.start();
    return rec;
  }

  it("hello → streaming and fetch; message events split over chunks (UTF-8 split too)", async () => {
    fb = await fakeBroker();
    const rec = start();
    await until(() => fb!.sockets.length === 1);
    const s = fb.sockets[0];
    chunk(s, HELLO);
    await until(() => rec.hellos === 1);
    expect(es!.state()).toBe("streaming");
    const bytes = Buffer.from(msgLine(1) + msgLine(2));
    chunk(s, bytes.subarray(0, 50));
    chunk(s, bytes.subarray(50, 97)); // splits inside 日本語 somewhere in the 2nd line or the 1st
    chunk(s, bytes.subarray(97));
    await until(() => rec.messages.length === 2);
    expect(rec.messages.map((m) => m.message_id)).toEqual([1, 2]);
    expect(rec.messages[0].from_name).toBe("日本語");
  });

  it("keepalive gap → reconnect, hello again → fetch again", async () => {
    fb = await fakeBroker();
    const rec = start();
    await until(() => fb!.sockets.length === 1);
    chunk(fb.sockets[0], HELLO);
    await until(() => rec.hellos === 1);
    await until(() => fb!.sockets.length === 2, 2000); // silent > 300 ms → new connection
    expect(rec.states.some(([s, e]) => s === "backoff" && e?.code === "STREAM_LOST")).toBe(true);
    chunk(fb.sockets[1], HELLO);
    await until(() => rec.hellos === 2);
  });

  it("keepalive lines keep the stream", async () => {
    fb = await fakeBroker();
    const rec = start();
    await until(() => fb!.sockets.length === 1);
    chunk(fb.sockets[0], HELLO);
    for (let i = 0; i < 6; i++) {
      await sleep(100);
      chunk(fb.sockets[0], '{"type":"keepalive"}\n');
    }
    expect(fb.events).toBe(1);
    expect(rec.hellos).toBe(1);
  });

  it("bye and close → reconnect", async () => {
    fb = await fakeBroker();
    const rec = start();
    await until(() => fb!.sockets.length === 1);
    chunk(fb.sockets[0], HELLO);
    chunk(fb.sockets[0], '{"type":"bye","reason":"shutdown"}\n');
    await until(() => fb!.sockets.length === 2);
    chunk(fb.sockets[1], HELLO);
    await until(() => rec.hellos === 2);
    fb.sockets[1].destroy();
    await until(() => fb!.sockets.length === 3);
  });

  it("bye(replaced) → closes quietly: no STREAM_LOST, no backoff, no log, no reconnect; restart() reconnects", async () => {
    fb = await fakeBroker();
    const logs: string[] = [];
    const rec = start({ log: (m) => logs.push(m) });
    await until(() => fb!.sockets.length === 1);
    chunk(fb.sockets[0], HELLO);
    await until(() => rec.hellos === 1);
    const before = rec.states.length;
    chunk(fb.sockets[0], '{"type":"bye","reason":"replaced"}\n');
    await until(() => es!.state() === "resolving");
    await sleep(400); // > keepalive timeout and the backoff delays
    expect(fb.sockets.length).toBe(1);
    expect(fb.events).toBe(1);
    expect(rec.states.slice(before).some(([s]) => s === "backoff")).toBe(false);
    expect(rec.states.slice(before).some(([, e]) => e !== undefined)).toBe(false);
    expect(logs).toEqual([]);
    es!.restart();
    await until(() => fb!.sockets.length === 2);
    chunk(fb.sockets[1], HELLO);
    await until(() => rec.hellos === 2);
  });

  it("bye(replaced) on an old stream (after restart) does not touch the current one: it stays streaming and gets messages (form 80)", async () => {
    fb = await fakeBroker();
    const rec = start();
    await until(() => fb!.sockets.length === 1);
    chunk(fb.sockets[0], HELLO);
    await until(() => rec.hellos === 1);
    es!.restart(); // e.g. a re-registration gave a new id
    await until(() => fb!.sockets.length === 2);
    chunk(fb.sockets[1], HELLO);
    await until(() => rec.hellos === 2);
    const old = fb.sockets[0];
    old.on("error", () => {});
    try {
      chunk(old, '{"type":"bye","reason":"replaced"}\n'); // the broker removed the old id late
    } catch {
      // the client already closed it
    }
    await sleep(100);
    chunk(fb.sockets[1], msgLine(7));
    await until(() => rec.messages.length === 1);
    expect(es!.state()).toBe("streaming");
    expect(rec.messages[0].message_id).toBe(7);
    expect(fb.sockets.length).toBe(2);
  });

  it("old broker (no features / not ndjson) → old_broker BROKER_TOO_OLD, no polling", async () => {
    for (const mode of ["features", "json"] as const) {
      fb = await fakeBroker();
      if (mode === "features") fb.features = undefined;
      else fb.eventsMode = mode;
      const rec = start();
      await until(() => rec.states.some(([s]) => s === "old_broker"));
      const e = es!.error();
      expect(e?.code).toBe("BROKER_TOO_OLD");
      expect(rec.hellos).toBe(0);
      es!.stop();
      await fb.close();
      fb = null;
    }
  });

  it("404 unknown peer → re-register, then reconnect", async () => {
    fb = await fakeBroker();
    fb.eventsMode = "404-peer";
    let reg = 0;
    start({
      onUnknownPeer: async () => {
        reg++;
        fb!.eventsMode = "ok";
      },
    });
    await until(() => fb!.sockets.length === 1);
    expect(reg).toBe(1);
  });

  it("404 unknown peer with the body in a later piece → re-register, not BROKER_TOO_OLD", async () => {
    fb = await fakeBroker();
    fb.eventsMode = "404-peer-split";
    let reg = 0;
    const rec = start({
      onUnknownPeer: async () => {
        reg++;
        fb!.eventsMode = "ok";
      },
    });
    await until(() => fb!.sockets.length === 1);
    expect(reg).toBe(1);
    expect(rec.states.some(([s]) => s === "old_broker")).toBe(false);
  });

  it("404 without unknown peer on a broker listing events → retried, not BROKER_TOO_OLD", async () => {
    fb = await fakeBroker();
    fb.eventsMode = "404-route";
    const rec = start();
    await until(() => fb!.events >= 1 && rec.states.some(([s]) => s === "backoff"));
    expect(es!.error()?.code).toBe("STREAM_LOST");
    expect(rec.states.some(([s]) => s === "old_broker")).toBe(false);
  });

  it("broker switch: restart connects to the new broker", async () => {
    fb = await fakeBroker();
    fb2 = await fakeBroker();
    let url = fb.url;
    const rec = start({ url: () => url });
    await until(() => fb!.sockets.length === 1);
    chunk(fb.sockets[0], HELLO);
    await until(() => rec.hellos === 1);
    url = fb2.url;
    es!.restart();
    await until(() => fb2!.sockets.length === 1);
    chunk(fb2.sockets[0], HELLO);
    await until(() => rec.hellos === 2);
  });
});

describe("no polling timer left", () => {
  it("messenger.ts has no setInterval on /poll-messages", () => {
    const src = readFileSync(new URL("../../core/src/messenger.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/pollTimer|recoverTimer|pollLoop/);
    expect(src.match(/setInterval\(/g) ?? []).toHaveLength(1); // heartbeat only
  });
});
