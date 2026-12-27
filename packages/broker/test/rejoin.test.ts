import { afterEach, describe, expect, test } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createSocket, type Socket } from "node:dgram";
import { mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { startBroker, type BrokerHandle } from "../src/index.js";
import { BrokerHandlers } from "../src/handlers.js";
import { hasRelayable, relayUndelivered } from "../src/relay.js";
import { BrokerState } from "../src/state.js";
import { configFromEnv, resolveConfig } from "../src/config.js";

/** Loopback only. Ports are unique to this file so other suites do not share them. */
const ADDR = "127.0.0.1";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const dirs: string[] = [];
const brokers: BrokerHandle[] = [];
const servers: Server[] = [];
const udps: Socket[] = [];

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "messenger-rejoin-"));
  dirs.push(d);
  return d;
}

async function boot(dport: number, opts: Parameters<typeof startBroker>[0] = {}) {
  const b = await startBroker({
    port: 0,
    bind: "127.0.0.1",
    token: "",
    id: `rejoin-${dport}-${Math.floor(Math.random() * 1e6)}`,
    stateFile: join(tmp(), "broker.json"),
    discovery: true,
    discoveryPort: dport,
    discoveryAddr: ADDR,
    fallbackIntervalMs: 80,
    meshAnnounceMs: 80,
    meshIntervalMs: 80,
    ...opts,
  });
  brokers.push(b);
  const url = `http://127.0.0.1:${b.port}`;
  const post = async (path: string, body: unknown, token = "") => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json };
  };
  const alive = () => fetch(`${url}/health`).then((r) => r.ok, () => false);
  return { b, url, post, alive };
}

async function until(pred: () => boolean | Promise<boolean>, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(40);
  }
  return pred();
}

const peer = (name: string, hostname = "h1") => ({ pid: Math.floor(Math.random() * 1e6), hostname, cwd: "/w", name });

function namesOf(json: any): string[] {
  const list = Array.isArray(json) ? json : (json?.peers ?? []);
  return list.map((p: any) => p.name).filter(Boolean);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

/** Discovery reply of a non-fallback broker. Bind after the fallback so this socket receives the unicast probe. */
function answerDiscovery(dport: number, httpPort: number, id = "perm-stub"): Promise<Socket> {
  const udp = createSocket({ type: "udp4", reuseAddr: true });
  udps.push(udp);
  udp.on("message", (_m, r) => {
    udp.send(JSON.stringify({ "agent-messenger": "broker", id, port: httpPort, version: "x", fallback: false }), r.port, r.address);
  });
  return new Promise((resolve) => udp.bind(dport, ADDR, () => resolve(udp)));
}

function listen(server: Server): Promise<number> {
  servers.push(server);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
}

function seed(state: BrokerState, id: string, name: string, text: string, msgId: number): void {
  state.peers.set(id, {
    id,
    name,
    pid: 1,
    hostname: "h",
    cwd: "/",
    git_root: null,
    tty: null,
    summary: "",
    registered_at: "",
    last_seen: "",
  });
  state.messages.push({
    id: msgId,
    from_id: "s",
    from_name: "S",
    to_id: id,
    text,
    mode: "pull",
    sent_at: "2026-01-01T00:00:00.000Z",
    delivered: 0,
    acknowledged: 0,
  });
}

afterEach(async () => {
  while (brokers.length) await brokers.pop()!.close();
  while (udps.length) udps.pop()!.close();
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("BR-E rejoin (#31)", () => {
  test("1: two fallbacks discover each other; peers are listed both ways and messages cross once", async () => {
    const a = await boot(18451, {
      fallback: true,
      id: "fb-a",
      token: "same",
      discoveryTargets: ["127.0.0.1:18452"],
    });
    const b = await boot(18452, {
      fallback: true,
      id: "fb-b",
      token: "same",
      discoveryTargets: ["127.0.0.1:18451"],
    });
    const alice = (await a.post("/register", peer("alice", "host-a"), "same")).json.id as string;
    const bob = (await b.post("/register", peer("bob", "host-b"), "same")).json.id as string;

    expect(await until(async () => namesOf((await a.post("/list-peers", { scope: "all" }, "same")).json).includes("bob"))).toBe(true);
    expect(await until(async () => namesOf((await b.post("/list-peers", { scope: "all" }, "same")).json).includes("alice"))).toBe(true);

    const sent = await a.post("/send-message", { to: "bob", from_id: alice, from_name: "alice", text: "a-to-b", mode: "push" }, "same");
    expect(sent.json.ok).toBe(true);
    const got = await until(async () => ((await b.post("/poll-messages", { id: bob }, "same")).json.messages as any[]).some((m) => m.text === "a-to-b"));
    expect(got).toBe(true);

    await b.post("/send-message", { to: "alice", from_id: bob, from_name: "bob", text: "b-to-a", mode: "push" }, "same");
    expect(await until(async () => ((await a.post("/poll-messages", { id: alice }, "same")).json.messages as any[]).some((m) => m.text === "b-to-a"))).toBe(true);
    expect((await b.post("/poll-messages", { id: bob }, "same")).json.messages).toEqual([]);
    expect(await a.alive()).toBe(true);
    expect(await b.alive()).toBe(true);
  });

  test("2: relay keeps state when the target errors, and a confirmed retry is accepted once", async () => {
    const accepted: string[] = [];
    let fail = true;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      if (req.url === "/health") {
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (req.url === "/list-peers") {
        res.end("[]");
        return;
      }
      if (fail) {
        res.statusCode = 500;
        res.end("boom");
        return;
      }
      const messages = (JSON.parse(body).messages ?? []) as { text: string; mesh_key?: string }[];
      const items = messages.map((m) => {
        const id = m.mesh_key ?? m.text;
        if (accepted.includes(id)) return "duplicate";
        accepted.push(id);
        return "queued";
      });
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: items.filter((s) => s === "queued").length, dropped: 0, items }));
    });
    const port = await listen(stub);
    const fb = await boot(18453, { fallback: true, id: "fb-retry" });
    await answerDiscovery(18453, port, "perm-retry");
    const alice = (await fb.post("/register", peer("alice"))).json.id as string;
    const sender = (await fb.post("/register", peer("sender"))).json.id as string;
    await fb.post("/send-message", { to: alice, from_id: sender, from_name: "sender", text: "keep", mode: "pull" });

    await sleep(350);
    expect(await fb.alive()).toBe(true);
    // do not poll: a pull poll marks the message delivered, so it would leave the relay snapshot

    fail = false;
    expect(await until(() => fb.alive().then((ok) => !ok), 8000)).toBe(true);
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toContain("fb-retry:");
  });

  test("2b: a real broker queues a relay once and a repeat mesh_key is not delivered again", async () => {
    const perm = await boot(18460, { discovery: false, id: "perm-relay", token: "t" });
    const bob = (await perm.post("/register", peer("bob"), "t")).json.id as string;
    const item = {
      from_id: "x",
      from_name: "X",
      to_name: "bob",
      text: "moved",
      mode: "pull",
      sent_at: "2026-01-01T00:00:00.000Z",
      mesh_key: "fb-origin:9",
    };
    const first = await perm.post("/relay-messages", { messages: [item] }, "t");
    expect(first.json).toMatchObject({ ok: true, delivered: 1, queued: 0, dropped: 0 });
    expect(first.json.items).toEqual(["delivered"]);
    const second = await perm.post("/relay-messages", { messages: [item] }, "t");
    expect(second.json.items).toEqual(["duplicate"]);
    expect(second.json.delivered).toBe(0);
    const polled = (await perm.post("/poll-messages", { id: bob }, "t")).json.messages as any[];
    expect(polled.map((m) => m.text)).toEqual(["moved"]);
    expect((await perm.post("/poll-messages", { id: bob }, "t")).json.messages).toEqual([]);
  });

  test("3: a different token or a dead health endpoint is not a handover target", async () => {
    const hits = { relay: 0 };
    const stub = createServer(async (req, res) => {
      await readBody(req);
      if (req.url === "/health") {
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (req.url === "/list-peers") {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      hits.relay++;
      res.statusCode = 500;
      res.end("no");
    });
    const port = await listen(stub);
    const fb = await boot(18454, { fallback: true, id: "fb-token", token: "secret" });
    await answerDiscovery(18454, port);
    const alice = (await fb.post("/register", peer("alice"), "secret")).json.id as string;
    await fb.post("/send-message", { to: alice, from_id: alice, from_name: "alice", text: "stay", mode: "pull" }, "secret");
    await sleep(450);
    expect(hits.relay).toBe(0);
    expect(await fb.alive()).toBe(true);
    expect((await fb.post("/poll-messages", { id: alice }, "secret")).json.messages).toHaveLength(1);

    const dead = createServer(async (req, res) => {
      await readBody(req);
      res.statusCode = 500;
      res.end("down");
    });
    const deadPort = await listen(dead);
    const fb2 = await boot(18455, { fallback: true, id: "fb-health" });
    await answerDiscovery(18455, deadPort, "dead");
    const bob = (await fb2.post("/register", peer("bob"))).json.id as string;
    await fb2.post("/send-message", { to: bob, from_id: bob, from_name: "bob", text: "stay2", mode: "pull" });
    await sleep(400);
    expect(await fb2.alive()).toBe(true);
    expect((await fb2.post("/poll-messages", { id: bob })).json.messages).toHaveLength(1);
  });

  test("3b: a delayed mesh sync of an already accepted key is not delivered again", async () => {
    const perm = await boot(18456, { discovery: false, mesh: true, id: "perm-sync", token: "t" });
    const bob = (await perm.post("/register", peer("bob"), "t")).json.id as string;
    const msg = {
      id: 7,
      from_id: "remote-peer",
      from_name: "alice",
      to_id: bob,
      text: "once",
      mode: "pull",
      sent_at: "2026-01-01T00:00:00.000Z",
      delivered: 0,
      acknowledged: 0,
    };
    const body = { from: "origin-a", peers: [], messages: [msg] };
    const first = await perm.post("/mesh/sync", body, "t");
    expect(first.status).toBe(200);
    expect(first.json.accepted).toEqual([7]);
    const second = await perm.post("/mesh/sync", body, "t");
    expect(second.json.accepted).toEqual([7]);
    const polled = (await perm.post("/poll-messages", { id: bob }, "t")).json.messages as any[];
    expect(polled.map((m) => m.text)).toEqual(["once"]);
    expect((await perm.post("/poll-messages", { id: bob }, "t")).json.messages).toEqual([]);
  });

  test("4: a message accepted while relay POST is held is relayed once after the snapshot", async () => {
    const seen: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let arrived: () => void = () => {};
    const holding = new Promise<void>((r) => {
      arrived = r;
    });
    let first = true;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      if (req.url === "/health") {
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (req.url === "/list-peers") {
        res.end("[]");
        return;
      }
      const messages = (JSON.parse(body).messages ?? []) as { text: string; mesh_key?: string }[];
      if (first) {
        first = false;
        arrived();
        await gate;
      }
      const items = messages.map((m) => {
        const id = m.mesh_key ?? m.text;
        if (seen.includes(id)) return "duplicate";
        seen.push(id);
        return "queued";
      });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: items.filter((s) => s === "queued").length, dropped: 0, items }));
    });
    const port = await listen(stub);
    const fb = await boot(18457, { fallback: true, id: "fb-hold", fallbackIntervalMs: 60 });
    await answerDiscovery(18457, port, "perm-hold");
    const alice = (await fb.post("/register", peer("alice"))).json.id as string;
    const sender = (await fb.post("/register", peer("sender"))).json.id as string;
    await fb.post("/send-message", { to: alice, from_id: sender, from_name: "sender", text: "A", mode: "pull" });

    const held = await Promise.race([
      holding.then(() => true),
      sleep(4000).then(() => false),
    ]);
    expect(held).toBe(true);

    const mid = await fb.post("/send-message", { to: alice, from_id: sender, from_name: "sender", text: "B", mode: "pull" });
    expect(mid.json.ok).toBe(true);
    release();

    expect(await until(async () => seen.length >= 2 && !(await fb.alive()), 8000)).toBe(true);
    const texts = seen.map((k) => k);
    expect(seen).toHaveLength(2);
    expect(new Set(texts).size).toBe(2);
    expect(texts.every((k) => k.startsWith("fb-hold:"))).toBe(true);
  }, 20000);

  test("4b: a draining broker refuses a new send with ok false, not a stored accept", () => {
    const st = new BrokerState(join(tmp(), "drain.json"));
    st.peers.set("alice", {
      id: "alice",
      name: "alice",
      pid: 1,
      hostname: "h",
      cwd: "/",
      git_root: null,
      tty: null,
      summary: "",
      registered_at: "",
      last_seen: new Date().toISOString(),
    });
    st.draining = true;
    const handlers = new BrokerHandlers(st);
    const refused = handlers.sendMessage({ to: "alice", from_id: "s", from_name: "S", text: "B", mode: "pull" });
    expect(refused.ok).toBe(false);
    expect((refused as { error?: string }).error).toMatch(/retry/i);
    expect(st.messages).toHaveLength(0);
  });

  test("5: a lost accept response keeps the snapshot; a later duplicate is not delivered twice", async () => {
    const accepted: string[] = [];
    let lose = true;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      if (req.url !== "/relay-messages") {
        res.statusCode = 404;
        res.end();
        return;
      }
      const messages = (JSON.parse(body).messages ?? []) as { text: string; mesh_key?: string }[];
      if (lose) {
        for (const m of messages) if (!accepted.includes(m.mesh_key ?? m.text)) accepted.push(m.mesh_key ?? m.text);
        res.destroy();
        return;
      }
      const items = messages.map((m) => {
        const id = m.mesh_key ?? m.text;
        if (accepted.includes(id)) return "duplicate";
        accepted.push(id);
        return "queued";
      });
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: items.filter((s) => s === "queued").length, dropped: 0, items }));
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    seed(st, "p1", "alice", "A", 3);
    await expect(relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-lost")).rejects.toThrow();
    expect(st.messages.map((m) => m.text)).toEqual(["A"]);
    expect(accepted).toEqual(["fb-lost:3"]);

    lose = false;
    const again = await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-lost");
    expect(again.sent + again.dropped).toBeGreaterThanOrEqual(0);
    expect(st.messages).toHaveLength(0);
    expect(accepted).toEqual(["fb-lost:3"]);
  });

  test("5b: partial items drop only the confirmed rows; a dropped row is not deleted", async () => {
    let n = 0;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      const messages = (JSON.parse(body).messages ?? []) as { text: string }[];
      n++;
      if (n === 1) {
        expect(messages.map((m) => m.text)).toEqual(["A", "B"]);
        res.end(JSON.stringify({ ok: true, delivered: 0, queued: 1, dropped: 1, items: ["queued", "dropped"] }));
        return;
      }
      expect(messages.map((m) => m.text)).toEqual(["B"]);
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: 1, dropped: 0, items: ["queued"] }));
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    seed(st, "p1", "alice", "A", 1);
    seed(st, "p1", "alice", "B", 2);
    const first = await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-part");
    expect(first).toEqual({ sent: 1, dropped: 1 });
    expect(st.messages.map((m) => m.text)).toEqual(["B"]);
    const second = await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-part");
    expect(second.sent).toBe(1);
    expect(st.messages).toHaveLength(0);
    expect(n).toBe(2);
  });

  test("5c: held is not part of the relay snapshot (tasks 2.6); it stays and no POST is made", async () => {
    let hits = 0;
    const stub = createServer(async (req, res) => {
      await readBody(req);
      hits++;
      res.statusCode = 500;
      res.end("no");
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    st.held.push({
      name: "carol",
      held_at: "2026-01-01T00:00:00.000Z",
      message: {
        id: 4,
        from_id: "s",
        from_name: "S",
        to_id: "gone",
        text: "held-text",
        mode: "pull",
        sent_at: "2026-01-01T00:00:00.000Z",
        delivered: 0,
        acknowledged: 0,
      },
    });
    const r = await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-held");
    expect(r).toEqual({ sent: 0, dropped: 0 });
    expect(st.held).toHaveLength(1);
    expect(hits).toBe(0);
  });

  test("6: same time and text with different recipients are not one mesh_key", async () => {
    const seen: { to_name: string; mesh_key?: string; text: string }[] = [];
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      const messages = (JSON.parse(body).messages ?? []) as { to_name: string; mesh_key?: string; text: string }[];
      seen.push(...messages);
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: messages.length, dropped: 0, items: messages.map(() => "queued") }));
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    const base = { from_id: "s", from_name: "S", text: "same", mode: "pull" as const, sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" };
    st.pending.push({ ...base, to_name: "alice" }, { ...base, to_name: "bob" });
    const r = await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-rec");
    expect(r.sent).toBe(2);
    expect(st.pending).toHaveLength(0);
    expect(seen.map((m) => m.to_name).sort()).toEqual(["alice", "bob"]);
    expect(new Set(seen.map((m) => m.mesh_key)).size).toBe(2);
    expect(seen.every((m) => m.mesh_key && !m.mesh_key.includes(m.text))).toBe(true);
  });

  test("6b: two independent messages to the same recipient are not collapsed", async () => {
    const seen: string[] = [];
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      const messages = (JSON.parse(body).messages ?? []) as { mesh_key?: string; text: string }[];
      const items = messages.map((m) => {
        const id = m.mesh_key ?? m.text;
        if (seen.includes(id)) return "duplicate";
        seen.push(id);
        return "queued";
      });
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: items.filter((s) => s === "queued").length, dropped: items.filter((s) => s === "duplicate").length, items }));
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    const base = { from_id: "s", from_name: "S", to_name: "alice", text: "same", mode: "pull" as const, sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" };
    st.pending.push({ ...base }, { ...base, from_id: "other" });
    const r = await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-ind");
    expect(r.sent).toBe(2);
    expect(seen).toHaveLength(2);
    expect(st.pending).toHaveLength(0);
  });

  test("6c: a same-content arrival during POST is not dropped with the snapshot", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let arrived: () => void = () => {};
    const holding = new Promise<void>((r) => { arrived = r; });
    let first = true;
    const seen: string[] = [];
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      const messages = (JSON.parse(body).messages ?? []) as { mesh_key?: string; text: string }[];
      if (first) { first = false; arrived(); await gate; }
      const items = messages.map((m) => {
        const id = m.mesh_key ?? m.text;
        if (seen.includes(id)) return "duplicate";
        seen.push(id);
        return "queued";
      });
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: items.filter((s) => s === "queued").length, dropped: 0, items }));
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    const base = { from_id: "s", from_name: "S", to_name: "alice", text: "same", mode: "pull" as const, sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" };
    st.pending.push({ ...base });
    const running = relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-inflight");
    expect(await Promise.race([holding.then(() => true), sleep(4000).then(() => false)])).toBe(true);
    st.pending.push({ ...base, from_id: "late" });
    release();
    await running;
    expect(st.pending).toHaveLength(1);
    expect(st.pending[0]!.from_id).toBe("late");
    const again = await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-inflight");
    expect(again.sent).toBe(1);
    expect(st.pending).toHaveLength(0);
    expect(seen).toHaveLength(2);
  });

  test("6d: a lost accept retries the same key and does not deliver twice", async () => {
    const accepted: string[] = [];
    let lose = true;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      const messages = (JSON.parse(body).messages ?? []) as { mesh_key?: string; text: string }[];
      if (lose) {
        for (const m of messages) accepted.push(m.mesh_key ?? m.text);
        res.destroy();
        return;
      }
      const items = messages.map((m) => {
        const id = m.mesh_key ?? m.text;
        if (accepted.includes(id)) return "duplicate";
        accepted.push(id);
        return "queued";
      });
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: items.filter((s) => s === "queued").length, dropped: 0, items }));
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    st.pending.push({ from_id: "s", from_name: "S", to_name: "alice", text: "same", mode: "pull", sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" });
    await expect(relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-lostp")).rejects.toThrow();
    expect(st.pending).toHaveLength(1);
    const id = (st.pending[0] as { relay_id?: string }).relay_id;
    expect(id).toBeTruthy();
    lose = false;
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-lostp");
    expect(st.pending).toHaveLength(0);
    expect(accepted).toEqual([`fb-lostp:p:${id}`]);
  });

  test("6e: old target partial without items and non-2xx keep unconfirmed pending", async () => {
    let n = 0;
    const stub = createServer(async (req, res) => {
      await readBody(req);
      n++;
      if (n === 1) {
        res.end(JSON.stringify({ ok: true, delivered: 0, queued: 0, dropped: 1 }));
        return;
      }
      res.statusCode = 502;
      res.end("bad");
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    st.pending.push({ from_id: "s", from_name: "S", to_name: "alice", text: "keep", mode: "pull", sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" });
    const first = await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-old");
    expect(first.dropped).toBeGreaterThan(0);
    expect(st.pending).toHaveLength(1);
    expect(hasRelayable(st)).toBe(true);
    await expect(relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-old")).rejects.toThrow();
    expect(st.pending).toHaveLength(1);
    expect(hasRelayable(st)).toBe(true);
  });

  test("6f: relay_id assigned to a legacy pending row stays the same across reload", () => {
    const file = join(tmp(), "broker.json");
    const st = new BrokerState(file);
    st.pending.push({ from_id: "s", from_name: "S", to_name: "alice", text: "old", sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" });
    st.saveNow();
    const loaded = new BrokerState(file);
    loaded.load();
    const id = (loaded.pending[0] as { relay_id?: string }).relay_id;
    expect(typeof id).toBe("string");
    expect(id!.length).toBeGreaterThan(0);
    loaded.saveNow();
    const again = new BrokerState(file);
    again.load();
    expect((again.pending[0] as { relay_id?: string }).relay_id).toBe(id);
  });

  test("6g: items that do not match the snapshot (wrong length, not a list) delete nothing, whatever the counts say", async () => {
    const keys: string[][] = [];
    let n = 0;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      const messages = (JSON.parse(body).messages ?? []) as { mesh_key?: string }[];
      keys.push(messages.map((m) => m.mesh_key ?? ""));
      n++;
      // the counts claim full acceptance in every answer: only a matching `items` may delete
      const full = { ok: true, delivered: 0, queued: messages.length, dropped: 0 };
      if (n === 1) res.end(JSON.stringify({ ...full, items: ["queued"] }));
      else if (n === 2) res.end(JSON.stringify({ ...full, items: "queued" }));
      else res.end(JSON.stringify({ ...full, items: messages.map(() => "queued") }));
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    const base = { from_id: "s", from_name: "S", text: "same", mode: "pull" as const, sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" };
    st.pending.push({ ...base, to_name: "alice" }, { ...base, to_name: "bob" });
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-len");
    expect(st.pending).toHaveLength(2);
    expect(hasRelayable(st)).toBe(true);
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-len");
    expect(st.pending).toHaveLength(2);
    expect(hasRelayable(st)).toBe(true);
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-len");
    expect(st.pending).toHaveLength(0);
    // every attempt sent the same two keys
    expect(keys).toHaveLength(3);
    expect(new Set(keys[0]).size).toBe(2);
    expect(keys[0]!.every((k) => k.startsWith("fb-len:p:"))).toBe(true);
    expect(keys[1]).toEqual(keys[0]);
    expect(keys[2]).toEqual(keys[0]);
  });

  test("6h: a partial per-item answer deletes only the confirmed item, and the retry sends the rest with its key", async () => {
    const calls: { to_name: string; mesh_key?: string }[][] = [];
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      const messages = (JSON.parse(body).messages ?? []) as { to_name: string; mesh_key?: string }[];
      calls.push(messages.map((m) => ({ to_name: m.to_name, mesh_key: m.mesh_key })));
      if (calls.length === 1) {
        res.end(JSON.stringify({ ok: true, delivered: 0, queued: 1, dropped: 1, items: messages.map((m) => (m.to_name === "alice" ? "queued" : "dropped")) }));
        return;
      }
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: messages.length, dropped: 0, items: messages.map(() => "queued") }));
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    const base = { from_id: "s", from_name: "S", text: "same", mode: "pull" as const, sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" };
    st.pending.push({ ...base, to_name: "alice" }, { ...base, to_name: "bob" });
    const first = await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-part");
    expect(first.dropped).toBe(1);
    expect(st.pending.map((p) => p.to_name)).toEqual(["bob"]);
    expect(hasRelayable(st)).toBe(true);
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-part");
    expect(st.pending).toHaveLength(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.map((m) => m.to_name)).toEqual(["bob"]);
    expect(calls[1]![0]!.mesh_key).toBe(calls[0]!.find((m) => m.to_name === "bob")!.mesh_key);
  });

  test("6i: a lost accept, then a restart from the state file: the retry carries the same key and is a duplicate", async () => {
    const accepted: string[] = [];
    const statuses: string[] = [];
    let lose = true;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      const messages = (JSON.parse(body).messages ?? []) as { mesh_key?: string; text: string }[];
      if (lose) {
        for (const m of messages) accepted.push(m.mesh_key ?? m.text);
        res.destroy();
        return;
      }
      const items = messages.map((m) => {
        const id = m.mesh_key ?? m.text;
        if (accepted.includes(id)) return "duplicate";
        accepted.push(id);
        return "queued";
      });
      statuses.push(...items);
      res.end(JSON.stringify({ ok: true, delivered: 0, queued: items.filter((s) => s === "queued").length, dropped: 0, items }));
    });
    const port = await listen(stub);
    const file = join(tmp(), "broker.json");
    const st = new BrokerState(file);
    st.pending.push({ from_id: "s", from_name: "S", to_name: "alice", text: "same", mode: "pull", sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" });
    await expect(relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-reload")).rejects.toThrow();
    expect(accepted).toHaveLength(1);
    // the process ends here; the next one reads the state file
    const loaded = new BrokerState(file);
    loaded.load();
    expect(loaded.pending).toHaveLength(1);
    lose = false;
    await relayUndelivered(loaded, `http://127.0.0.1:${port}`, "", "fb-reload");
    expect(loaded.pending).toHaveLength(0);
    expect(statuses).toEqual(["duplicate"]);
    expect(accepted).toHaveLength(1);
    expect(accepted[0]!.startsWith("fb-reload:p:")).toBe(true);
  });

  test("6k: a longer items list, a partial answer without items and items null delete nothing; only a full answer without items is the old broker and deletes all", async () => {
    let n = 0;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      const messages = (JSON.parse(body).messages ?? []) as unknown[];
      n++;
      const full = { ok: true, delivered: 0, queued: messages.length, dropped: 0 };
      // 1: one item more than the snapshot, counts claim full acceptance
      if (n === 1) res.end(JSON.stringify({ ...full, items: [...messages.map(() => "queued"), "queued"] }));
      // 2: old broker (no items) that dropped one
      else if (n === 2) res.end(JSON.stringify({ ok: true, delivered: 0, queued: messages.length - 1, dropped: 1 }));
      // 3: items null with full counts: items is there but is not a list, so it is not the old broker
      else if (n === 3) res.end(JSON.stringify({ ...full, items: null }));
      // 4: old broker (no items), full counts
      else res.end(JSON.stringify(full));
    });
    const port = await listen(stub);
    const base = { from_id: "s", from_name: "S", text: "same", mode: "pull" as const, sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" };
    const st = new BrokerState(join(tmp(), "s.json"));
    st.pending.push({ ...base, to_name: "alice" }, { ...base, to_name: "bob" });
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-edge");
    expect(st.pending).toHaveLength(2);
    expect(hasRelayable(st)).toBe(true);
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-edge");
    expect(st.pending).toHaveLength(2);
    expect(hasRelayable(st)).toBe(true);
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-edge");
    expect(st.pending).toHaveLength(2);
    expect(hasRelayable(st)).toBe(true);
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-edge");
    expect(st.pending).toHaveLength(0);
    const st2 = new BrokerState(join(tmp(), "s2.json"));
    st2.pending.push({ ...base, to_name: "alice" }, { ...base, to_name: "bob" });
    await relayUndelivered(st2, `http://127.0.0.1:${port}`, "", "fb-edge2");
    expect(st2.pending).toHaveLength(0);
    expect(n).toBe(5);
  });

  test("6m: an old target (404) whose second /send-message fails: the first, answered ok, is deleted and not sent again", async () => {
    const got: string[] = [];
    let fail = true;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      res.setHeader("content-type", "application/json");
      if (req.url === "/relay-messages") {
        res.statusCode = 404;
        res.end('{"error":"not found"}');
        return;
      }
      const to = JSON.parse(body).to as string;
      if (to === "bob" && fail) {
        // the connection breaks without an answer
        req.socket.destroy();
        return;
      }
      got.push(to);
      res.end(JSON.stringify({ ok: true, to_id: "x", to_name: to, message_id: 1 }));
    });
    const port = await listen(stub);
    const base = { from_id: "s", from_name: "S", text: "same", mode: "pull" as const, sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z" };
    const st = new BrokerState(join(tmp(), "s.json"));
    st.pending.push({ ...base, to_name: "alice" }, { ...base, to_name: "bob" });
    // every save request records what pending held at that moment: the last one must come after alice was dropped
    const savedWith: string[][] = [];
    const origSave = st.scheduleSave.bind(st);
    st.scheduleSave = () => {
      savedWith.push(st.pending.map((p) => p.to_name ?? ""));
      origSave();
    };
    await expect(relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-old")).rejects.toThrow();
    expect(st.pending.map((p) => p.to_name)).toEqual(["bob"]);
    expect(savedWith.at(-1)).toEqual(["bob"]);
    expect(hasRelayable(st)).toBe(true);
    fail = false;
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-old");
    expect(st.pending).toHaveLength(0);
    expect(got).toEqual(["alice", "bob"]);
  });

  test("6n: a relayed message that moved to held is still a duplicate after relayKeys has forgotten its key", () => {
    const st = new BrokerState(join(tmp(), "s.json"));
    const h = new BrokerHandlers(st, { id: "perm" });
    const alice = (h.register({ pid: 1, hostname: "h", cwd: "/", name: "alice" }) as any).id as string;
    const msg = { from_id: "s", from_name: "S", to_name: "alice", text: "once", mode: "pull" as const, sent_at: "2026-01-01T00:00:00.000Z", mesh_key: "fb-held:1" };
    expect(h.relayMessages({ messages: [msg] }).items).toEqual(["delivered"]);
    h.unregister({ id: alice });
    expect(st.messages.filter((m) => m.mesh_key === "fb-held:1")).toHaveLength(0);
    expect(st.held.map((x) => x.message.mesh_key)).toEqual(["fb-held:1"]);
    // the capped key list has pushed the key out
    st.relayKeys.length = 0;
    const again = h.relayMessages({ messages: [msg] });
    expect(again.items).toEqual(["duplicate"]);
    expect(again.delivered + again.queued).toBe(0);
    expect(st.held).toHaveLength(1);
    expect(st.pending).toHaveLength(0);
  });

  test("6o: documented limit: an old target (404) that accepted a /send-message whose answer was lost gets it again on the retry (no key on this path)", async () => {
    const got: string[] = [];
    let lose = true;
    const stub = createServer(async (req, res) => {
      const body = await readBody(req);
      res.setHeader("content-type", "application/json");
      if (req.url === "/relay-messages") {
        res.statusCode = 404;
        res.end('{"error":"not found"}');
        return;
      }
      const to = JSON.parse(body).to as string;
      // the old broker accepts the message
      got.push(to);
      if (lose) {
        // ... and its answer never arrives
        req.socket.destroy();
        return;
      }
      res.end(JSON.stringify({ ok: true, to_id: "x", to_name: to, message_id: 1 }));
    });
    const port = await listen(stub);
    const st = new BrokerState(join(tmp(), "s.json"));
    st.pending.push({ from_id: "s", from_name: "S", text: "once?", mode: "pull" as const, sent_at: "2026-01-01T00:00:00.000Z", queued_at: "2026-01-01T00:00:00.000Z", to_name: "alice" });
    await expect(relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-old")).rejects.toThrow();
    // not confirmed: kept, the fallback goes on
    expect(st.pending).toHaveLength(1);
    expect(hasRelayable(st)).toBe(true);
    lose = false;
    await relayUndelivered(st, `http://127.0.0.1:${port}`, "", "fb-old");
    expect(st.pending).toHaveLength(0);
    // the old broker has no key to compare: it took the same message twice
    expect(got).toEqual(["alice", "alice"]);
  });

  test("6l: a broker id of spaces only is not empty and is used as it is (existing behaviour, not normalized)", () => {
    expect(configFromEnv({ AGENT_MESSENGER_BROKER_ID: "  " }).id).toBe("  ");
    expect(resolveConfig({ id: "  " }).id).toBe("  ");
  });

  test("6j: an empty broker id is the default (hostname); a set id is used as it is", () => {
    expect(configFromEnv({ AGENT_MESSENGER_BROKER_ID: "" }).id).toBe(hostname());
    expect(configFromEnv({}).id).toBe(hostname());
    expect(configFromEnv({ AGENT_MESSENGER_BROKER_ID: "b1" }).id).toBe("b1");
    expect(resolveConfig({ id: "" }).id).toBe(hostname());
    expect(resolveConfig({ id: "b2" }).id).toBe("b2");
  });
});
