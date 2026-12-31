import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request, type IncomingMessage } from "node:http";
import { createEventDecoder, EVENTS_CONTENT_TYPE, PEER_DOWN_MODE, type PeerDownNotice, type StreamEvent } from "@unagents/messenger-protocol";
import { startBroker, VERSION, type BrokerHandle } from "../src/index.js";
const idOf = (r: { id: string } | { ok: false; code: string }): string => {
  if ("ok" in r) throw new Error(`register failed: ${r.code}`);
  return r.id;
};

const TOKEN = "events-token";
const dirs: string[] = [];
const brokers: BrokerHandle[] = [];
const streams: Stream[] = [];

afterEach(async () => {
  while (streams.length) streams.pop()!.close();
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function boot(opts: { keepaliveMs?: number } = {}) {
  const d = mkdtempSync(join(tmpdir(), "messenger-events-"));
  dirs.push(d);
  const b = await startBroker({ port: 0, bind: "127.0.0.1", token: TOKEN, id: "ev-broker", stateFile: join(d, "broker.json"), discovery: false, ...opts });
  brokers.push(b);
  const url = `http://127.0.0.1:${b.port}`;
  const post = async (path: string, body: unknown): Promise<any> => {
    const res = await fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) });
    return res.json();
  };
  const join_ = async (name: string, pid: number): Promise<string> => (await post("/register", { pid, hostname: "h", cwd: "/w", name })).id;
  return { b, url, post, join: join_ };
}

interface Stream {
  res: IncomingMessage;
  events: StreamEvent[];
  closed: Promise<void>;
  next(pred?: (e: StreamEvent) => boolean, ms?: number): Promise<StreamEvent>;
  close(): void;
}

function open(port: number, id: string, token: string | null = TOKEN): Promise<{ status: number; headers: IncomingMessage["headers"]; stream?: Stream; body?: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: `/events?id=${encodeURIComponent(id)}`, headers: token ? { Authorization: `Bearer ${token}` } : {} }, (res) => {
      if (res.statusCode !== 200) {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
        return;
      }
      const dec = createEventDecoder();
      const events: StreamEvent[] = [];
      let waiters: (() => void)[] = [];
      let cursor = 0;
      res.on("data", (c: Buffer) => {
        for (const l of dec.push(new Uint8Array(c))) if (l.ok) events.push(l.event);
        const w = waiters;
        waiters = [];
        w.forEach((f) => f());
      });
      const closed = new Promise<void>((r) => res.on("close", () => r()));
      const stream: Stream = {
        res,
        events,
        closed,
        async next(pred = () => true, ms = 3000) {
          const deadline = Date.now() + ms;
          for (;;) {
            while (cursor < events.length) {
              const e = events[cursor++]!;
              if (pred(e)) return e;
            }
            if (Date.now() > deadline) throw new Error(`no event in ${ms} ms (got ${JSON.stringify(events)})`);
            await new Promise<void>((r) => {
              waiters.push(r);
              setTimeout(r, 50);
            });
          }
        },
        close: () => req.destroy(),
      };
      streams.push(stream);
      resolve({ status: 200, headers: res.headers, stream });
    });
    req.on("error", reject);
    req.end();
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("/events", () => {
  test("header, hello first; unknown id 404; bad token 401", async () => {
    const { b, join } = await boot();
    const a = await join("alpha", 1);
    const r = await open(b.port, a);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe(EVENTS_CONTENT_TYPE);
    expect(r.headers["connection"]).toBe("close");
    const hello = await r.stream!.next();
    expect(hello).toMatchObject({ type: "hello", broker_id: "ev-broker", version: VERSION, keepalive_ms: 15000 });
    const unknown = await open(b.port, "nobody");
    expect(unknown.status).toBe(404);
    expect(JSON.parse(unknown.body!)).toEqual({ error: "unknown peer (re-register)" });
    expect((await open(b.port, a, "wrong")).status).toBe(401);
  });

  test("/health lists features: events", async () => {
    const { url } = await boot();
    expect(await fetch(`${url}/health`).then((r) => r.json())).toMatchObject({ features: ["events", "envelope", "protocol-notice"] });
  });

  test("send: message event without body; body via get-buffered-messages then ack", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const c = await join("beta", 2);
    const s = (await open(b.port, c)).stream!;
    await s.next((e) => e.type === "hello");
    const sent = await post("/send-message", { from_id: a, from_name: "alpha", to: c, text: "secret", mode: "push" });
    const ev = await s.next((e) => e.type === "message");
    expect(ev).toEqual({ type: "message", message_id: sent.message_id, mode: "push", from_id: a, from_name: "alpha" });
    expect(JSON.stringify(s.events)).not.toContain("secret");
    const buf = await post("/get-buffered-messages", { id: c });
    expect(buf.messages.map((m: any) => m.text)).toEqual(["secret"]);
    await post("/acknowledge-messages", { id: c, message_ids: [sent.message_id] });
    expect((await post("/get-buffered-messages", { id: c })).messages).toEqual([]);
  });

  test("undelivered messages are told on connect; no stream = the message stays queued", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const c = await join("beta", 2);
    const sent = await post("/send-message", { from_id: a, from_name: "alpha", to: c, text: "early" });
    const s = (await open(b.port, c)).stream!;
    expect((await s.next()).type).toBe("hello");
    expect(await s.next()).toMatchObject({ type: "message", message_id: sent.message_id, mode: "pull" });
  });

  test("relay: message event for the relayed message", async () => {
    const { b, post, join } = await boot();
    const c = await join("beta", 2);
    const s = (await open(b.port, c)).stream!;
    await s.next((e) => e.type === "hello");
    const r = await post("/relay-messages", { messages: [{ from_id: "x", from_name: "fb", to_name: "beta", text: "relayed", sent_at: new Date().toISOString() }] });
    expect(r.delivered).toBe(1);
    expect(await s.next((e) => e.type === "message")).toMatchObject({ from_name: "fb", mode: "pull" });
  });

  test("mesh: onQueued fires for a message accepted from another broker", async () => {
    const { BrokerHandlers } = await import("../src/handlers.js");
    const { BrokerState } = await import("../src/state.js");
    const d = mkdtempSync(join(tmpdir(), "messenger-events-"));
    dirs.push(d);
    const state = new BrokerState(join(d, "b.json"));
    state.scheduleSave = () => {};
    const queued: number[] = [];
    const h = new BrokerHandlers(state, { id: "x", onQueued: (m) => queued.push(m.id) });
    const c = idOf(h.register({ pid: 2, hostname: "h", cwd: "/w", name: "beta" }));
    h.meshAccept("other", [{ id: 7, from_id: "r", from_name: "remote", to_id: c, text: "m", mode: "pull", sent_at: new Date().toISOString(), delivered: 0, acknowledged: 0 }]);
    expect(queued).toHaveLength(1);
    expect(state.messages.find((m) => m.id === queued[0])).toMatchObject({ to_id: c, from_name: "remote" });
  });

  test("keepalive at the interval", async () => {
    const { b, join } = await boot({ keepaliveMs: 100 });
    const a = await join("alpha", 1);
    const s = (await open(b.port, a)).stream!;
    expect(await s.next()).toMatchObject({ type: "hello", keepalive_ms: 100 });
    const t0 = Date.now();
    await s.next((e) => e.type === "keepalive");
    await s.next((e) => e.type === "keepalive");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140); // two 100 ms ticks after hello; 10 ms slack for timer jitter
  });

  test("second stream of the same id: old one gets bye(replaced) and closes; peer stays online", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const w = await join("watcher", 3);
    await post("/watch", { id: w, target: a });
    const s1 = (await open(b.port, a)).stream!;
    await s1.next((e) => e.type === "hello");
    const s2 = (await open(b.port, a)).stream!;
    await s2.next((e) => e.type === "hello");
    expect(await s1.next((e) => e.type === "bye")).toEqual({ type: "bye", reason: "replaced" });
    await s1.closed;
    await wait(50);
    const peers = await post("/list-peers", { scope: "all" });
    expect(peers.map((p: any) => p.id)).toContain(a);
    expect((await post("/poll-messages", { id: w })).messages).toEqual([]);
  });

  test("disconnect is not peer death: peer stays listed, no peer_down, watch and name stay; reconnect gets what arrived meanwhile", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const w = await join("watcher", 3);
    await post("/watch", { id: w, target: a });
    const sw = (await open(b.port, w)).stream!;
    await sw.next((e) => e.type === "hello");
    const sa = (await open(b.port, a)).stream!;
    await sa.next((e) => e.type === "hello");
    sa.close();
    await sa.closed;
    await wait(300);
    expect((await post("/list-peers", { scope: "all" })).map((p: any) => p.id)).toContain(a);
    expect(sw.events.filter((e) => e.type === "message")).toEqual([]);
    expect((await post("/get-buffered-messages", { id: w })).messages).toEqual([]);
    const sent = await post("/send-message", { from_id: w, from_name: "watcher", to: "alpha", text: "meanwhile" });
    expect(sent.message_id).toBeTypeOf("number");
    const again = (await open(b.port, a)).stream!;
    expect((await again.next()).type).toBe("hello");
    expect(await again.next((e) => e.type === "message")).toMatchObject({ message_id: sent.message_id, from_id: w });
    expect((await post("/get-buffered-messages", { id: a })).messages.map((m: any) => m.text)).toEqual(["meanwhile"]);
    // the watch is still there: unregistering now gives peer_down(unregistered)
    await post("/unregister", { id: a });
    const ev = await sw.next((e) => e.type === "message");
    expect(ev).toMatchObject({ mode: PEER_DOWN_MODE, from_id: a });
    const msgs = (await post("/get-buffered-messages", { id: w })).messages;
    expect(JSON.parse(msgs[0].text) as PeerDownNotice).toMatchObject({ reason: "unregistered", target_id: a });
  });

  test("removed peer: bye(replaced), then its stream closes (no disconnect flag); the id is gone", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const s = (await open(b.port, a)).stream!;
    await s.next((e) => e.type === "hello");
    await post("/unregister", { id: a });
    expect(await s.next((e) => e.type === "bye")).toEqual({ type: "bye", reason: "replaced" });
    await s.closed;
    expect(s.events.filter((e) => e.type === "bye")).toHaveLength(1);
    expect((await open(b.port, a)).status).toBe(404);
  });

  test("the same process registering again: the old id's stream gets bye(replaced) before it closes", async () => {
    const { b, join } = await boot();
    const a = await join("alpha", 1);
    const s = (await open(b.port, a)).stream!;
    await s.next((e) => e.type === "hello");
    const a2 = await join("alpha", 1);
    expect(a2).not.toBe(a);
    expect(await s.next((e) => e.type === "bye")).toEqual({ type: "bye", reason: "replaced" });
    await s.closed;
    expect((await open(b.port, a)).status).toBe(404);
  });

  test("shutdown: bye(shutdown) and the socket closes", async () => {
    const { b, join } = await boot();
    const a = await join("alpha", 1);
    const s = (await open(b.port, a)).stream!;
    await s.next((e) => e.type === "hello");
    await brokers.pop()!.close();
    expect(await s.next((e) => e.type === "bye")).toEqual({ type: "bye", reason: "shutdown" });
    await s.closed;
    void b;
  });

  test("old client without /events: poll-messages and heartbeat as before", async () => {
    const { post, join } = await boot();
    const a = await join("alpha", 1);
    const c = await join("beta", 2);
    await post("/send-message", { from_id: a, to: c, text: "hi" });
    expect((await post("/poll-messages", { id: c })).messages.map((m: any) => m.text)).toEqual(["hi"]);
    expect(await post("/heartbeat", { id: c })).toEqual({ ok: true });
    expect((await post("/list-peers", { scope: "all" })).map((p: any) => p.id)).toContain(c);
  });
});
