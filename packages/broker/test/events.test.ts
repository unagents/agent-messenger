import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request, type IncomingMessage } from "node:http";
import { createEventDecoder, EVENTS_CONTENT_TYPE, PEER_DOWN_MODE, type PeerDownNotice, type StreamEvent } from "@unagents/messenger-protocol";
import { EventEmitter } from "node:events";
import { startBroker, VERSION, type BrokerHandle } from "../src/index.js";
import { EventHub } from "../src/events.js";
import { BrokerHandlers } from "../src/handlers.js";
import { BrokerState } from "../src/state.js";

const TOKEN = "events-token";
const dirs: string[] = [];
const brokers: BrokerHandle[] = [];
const streams: Stream[] = [];

afterEach(async () => {
  while (streams.length) streams.pop()!.close();
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function boot(opts: { keepaliveMs?: number; disconnectGraceMs?: number; maxStreamBufferBytes?: number } = {}) {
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
    expect(await fetch(`${url}/health`).then((r) => r.json())).toMatchObject({ features: ["events"] });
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
    const c = h.register({ pid: 2, hostname: "h", cwd: "/w", name: "beta" }).id;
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
    expect(Date.now() - t0).toBeGreaterThanOrEqual(150);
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

  test("disconnect: peer offline at once, watcher gets peer_down(disconnected) on its stream; reconnect brings it back", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const w = await join("watcher", 3);
    await post("/watch", { id: w, target: a });
    const sw = (await open(b.port, w)).stream!;
    await sw.next((e) => e.type === "hello");
    const sa = (await open(b.port, a)).stream!;
    await sa.next((e) => e.type === "hello");
    const t0 = Date.now();
    sa.close();
    const ev = await sw.next((e) => e.type === "message");
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(ev).toMatchObject({ mode: PEER_DOWN_MODE, from_id: a });
    const msgs = (await post("/get-buffered-messages", { id: w })).messages;
    expect(JSON.parse(msgs[0].text) as PeerDownNotice).toMatchObject({ reason: "disconnected", target_id: a });
    expect((await post("/list-peers", { scope: "all" })).map((p: any) => p.id)).not.toContain(a);
    const again = (await open(b.port, a)).stream!;
    await again.next((e) => e.type === "hello");
    expect((await post("/list-peers", { scope: "all" })).map((p: any) => p.id)).toContain(a);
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

describe("/events review fixes", () => {
  const ids = async (post: (p: string, b: unknown) => Promise<any>) => (await post("/list-peers", { scope: "all" })).map((p: any) => p.id);
  const downs = async (post: (p: string, b: unknown) => Promise<any>, w: string) =>
    (await post("/poll-messages", { id: w })).messages.filter((m: any) => m.mode === PEER_DOWN_MODE).map((m: any) => JSON.parse(m.text).reason);

  test("1: an old client's id opened+closed by someone else comes back with a heartbeat", async () => {
    const { b, post, join } = await boot();
    const c = await join("old", 1);
    const s = (await open(b.port, c)).stream!;
    await s.next((e) => e.type === "hello");
    s.close();
    await wait(100);
    expect(await ids(post)).not.toContain(c);
    expect(await post("/heartbeat", { id: c })).toEqual({ ok: true });
    expect(await ids(post)).toContain(c);
  });

  test("2: name resolution skips offline; watch by offline id fails; send by offline id is queued and arrives", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const old = await join("dup", 2);
    const s = (await open(b.port, old)).stream!;
    await s.next((e) => e.type === "hello");
    s.close();
    await wait(100);
    const fresh = await join("dup", 3);
    expect(await post("/send-message", { from_id: a, to: "dup", text: "x" })).toMatchObject({ ok: true, to_id: fresh });
    expect(await post("/watch", { id: a, target: "dup" })).toMatchObject({ ok: true, target_id: fresh });
    expect((await post("/watch", { id: a, target: old })).error).toMatch(/not found/);
    expect(await post("/send-message", { from_id: a, to: old, text: "queued" })).toMatchObject({ ok: true, to_id: old });
    const back = (await open(b.port, old)).stream!;
    await back.next((e) => e.type === "message");
    expect((await post("/get-buffered-messages", { id: old })).messages.map((m: any) => m.text)).toEqual(["queued"]);
  });

  test("2: only offline peers of a name: not found", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const o = await join("gone", 2);
    const s = (await open(b.port, o)).stream!;
    await s.next((e) => e.type === "hello");
    s.close();
    await wait(100);
    expect((await post("/send-message", { from_id: a, to: "gone", text: "x" })).error).toMatch(/not found/);
  });

  test("3: unregister and re-registration close the stream with bye(removed)", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const s = (await open(b.port, a)).stream!;
    await s.next((e) => e.type === "hello");
    await post("/unregister", { id: a });
    expect(await s.next((e) => e.type === "bye")).toEqual({ type: "bye", reason: "removed" });
    await s.closed;
    const c = await join("beta", 2);
    const s2 = (await open(b.port, c)).stream!;
    await s2.next((e) => e.type === "hello");
    await join("beta", 2); // same pid + hostname: replaces
    expect(await s2.next((e) => e.type === "bye")).toEqual({ type: "bye", reason: "removed" });
    await s2.closed;
  });

  test("3: timeout sweep closes the stream with bye(removed)", () => {
    const d = mkdtempSync(join(tmpdir(), "messenger-events-"));
    dirs.push(d);
    const state = new BrokerState(join(d, "b.json"));
    const dropped: string[] = [];
    const h = new BrokerHandlers(state, { onPeerRemoved: (id) => dropped.push(id) });
    const { id } = h.register({ pid: 1, hostname: "h", cwd: "/" } as any);
    state.peers.get(id)!.last_seen = new Date(Date.now() - 120_000).toISOString();
    h.cleanStalePeers();
    expect(dropped).toEqual([id]);
  });

  test("4: a stalled reader is closed once the unsent bytes pass the limit", () => {
    const res: any = new EventEmitter();
    res.writableEnded = false;
    res.destroyed = false;
    res.writableLength = 0;
    res.writeHead = () => res;
    res.write = (s: string) => {
      res.writableLength += s.length;
      return false;
    };
    res.destroy = () => {
      res.destroyed = true;
      res.emit("close");
    };
    const closed: string[] = [];
    const hub = new EventHub({ id: "x", version: "0", maxBufferBytes: 200 });
    hub.attach({ undeliveredFor: () => [], streamClosed: (id: string) => closed.push(id), markDelivered: () => {} } as any);
    hub.open("p1", res);
    for (let i = 0; i < 10 && !res.destroyed; i++) hub.notify({ id: i, to_id: "p1", from_id: "f", from_name: "n", mode: "pull" } as any);
    expect(res.destroyed).toBe(true);
    expect(closed).toEqual(["p1"]);
    expect(hub.size).toBe(0);
  });

  test("6: grace 0 = at once (default)", async () => {
    const { b, post, join } = await boot({ disconnectGraceMs: 0 });
    const a = await join("alpha", 1);
    const w = await join("w", 2);
    await post("/watch", { id: w, target: a });
    const s = (await open(b.port, a)).stream!;
    await s.next((e) => e.type === "hello");
    s.close();
    await wait(100);
    expect(await downs(post, w)).toEqual(["disconnected"]);
  });

  test("6: grace > 0: reopen within it keeps the ledger; past it peer_down", async () => {
    const { b, post, join } = await boot({ disconnectGraceMs: 300 });
    const a = await join("alpha", 1);
    const w = await join("w", 2);
    await post("/watch", { id: w, target: a });
    const s = (await open(b.port, a)).stream!;
    await s.next((e) => e.type === "hello");
    s.close();
    await wait(50);
    const s2 = (await open(b.port, a)).stream!;
    await s2.next((e) => e.type === "hello");
    await wait(400);
    expect(await downs(post, w)).toEqual([]);
    expect(await ids(post)).toContain(a);
    s2.close();
    await wait(100);
    expect(await ids(post)).toContain(a);
    await wait(350);
    expect(await downs(post, w)).toEqual(["disconnected"]);
    expect(await ids(post)).not.toContain(a);
  });

  for (const order of ["disconnect-sweep", "disconnect-unregister", "unregister-disconnect"] as const) {
    test(`peer_down once: ${order}`, async () => {
      const { b, post, join } = await boot();
      const a = await join("alpha", 1);
      const w = await join("w", 2);
      await post("/watch", { id: w, target: a });
      const s = (await open(b.port, a)).stream!;
      await s.next((e) => e.type === "hello");
      if (order === "unregister-disconnect") {
        await post("/unregister", { id: a });
        s.close();
      } else {
        s.close();
        await wait(100);
        await post("/unregister", { id: a }); // the sweep and unregister share removePeer
      }
      await wait(100);
      expect((await downs(post, w)).length).toBe(1);
    });
  }

  test("a message told right before the disconnect is fetched after reconnecting", async () => {
    const { b, post, join } = await boot();
    const a = await join("alpha", 1);
    const c = await join("beta", 2);
    const s = (await open(b.port, c)).stream!;
    await s.next((e) => e.type === "hello");
    await post("/send-message", { from_id: a, to: c, text: "late" });
    s.close();
    await wait(100);
    const s2 = (await open(b.port, c)).stream!;
    await s2.next((e) => e.type === "hello");
    expect((await post("/get-buffered-messages", { id: c })).messages.map((m: any) => m.text)).toEqual(["late"]);
  });

  test("restart: restored peers get no disconnected; an old wait ends with timeout after 60 s", async () => {
    const d = mkdtempSync(join(tmpdir(), "messenger-events-"));
    dirs.push(d);
    const file = join(d, "broker.json");
    const start = () => startBroker({ port: 0, bind: "127.0.0.1", token: TOKEN, id: "ev-broker", stateFile: file, discovery: false });
    let br = await start();
    const post = async (path: string, body: unknown): Promise<any> =>
      (await fetch(`http://127.0.0.1:${br.port}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) })).json();
    const a = (await post("/register", { pid: 1, hostname: "h", cwd: "/", name: "alpha" })).id;
    const w = (await post("/register", { pid: 2, hostname: "h", cwd: "/", name: "w" })).id;
    await post("/watch", { id: w, target: a });
    const s = (await open(br.port, a)).stream!;
    await s.next((e) => e.type === "hello");
    await br.close();
    br = await start();
    brokers.push(br);
    expect(await downs(post, w)).toEqual([]);
    await br.close();
    brokers.pop();
    const state = new BrokerState(file);
    state.load();
    const h = new BrokerHandlers(state);
    expect(state.watches).toEqual([{ watcher_id: w, target_id: a }]);
    state.peers.get(a)!.last_seen = new Date(Date.now() - 120_000).toISOString();
    h.cleanStalePeers();
    expect(h.pollMessages({ id: w }).messages.map((m) => JSON.parse(m.text).reason)).toEqual(["timeout"]);
  });
});
