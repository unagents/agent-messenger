import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Peer } from "@unagents/messenger-protocol";
import { startBroker, type BrokerHandle } from "../src/index.js";
import { NAME_PENDING_RETRY_REPLICA_MS } from "../src/handlers.js";

const TOKEN = "mesh3-token";
const INTERVAL = 80;

const dirs: string[] = [];
const brokers: BrokerHandle[] = [];

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "messenger-mesh3-"));
  dirs.push(d);
  return d;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

async function until<T>(fn: () => Promise<T | false | undefined> | T | false | undefined, what: string, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** POST on a fresh connection (a pooled keep-alive socket would point at a previous instance after a restart). */
function httpPost(url: string, headers: Record<string, string>, body: string): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: "POST", agent: false, headers: { ...headers, "Content-Length": Buffer.byteLength(body) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (d: Buffer) => chunks.push(d));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          // not JSON
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

interface Node {
  id: string;
  /** fixed mesh members handed to this broker (discovery is off in these tests) */
  members: string[];
  port: number;
  url: string;
  stateFile: string;
  handle: BrokerHandle | null;
  post: (path: string, body?: unknown, token?: string | null) => Promise<any>;
  /** register a peer and return its id */
  join: (name: string, pid: number) => Promise<string>;
  peers: (exclude?: string) => Promise<Peer[]>;
  stop: () => Promise<void>;
  start: () => Promise<void>;
}

/** A mesh (or plain, `mesh:false`) broker on a fixed loopback port; `members` is the fixed list of mesh URLs (`meshBrokers`, test-only). */
async function node(id: string, port: number, members: string[], opts: { mesh?: boolean } = {}): Promise<Node> {
  const stateFile = join(tmp(), "broker.json");
  const url = `http://127.0.0.1:${port}`;
  const n: Node = {
    id,
    members,
    port,
    url,
    stateFile,
    handle: null,
    async post(path, body = {}, token: string | null = TOKEN) {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      return httpPost(`${url}${path}`, headers, JSON.stringify(body));
    },
    async join(name, pid) {
      const r = await n.post("/register", { pid, hostname: id, cwd: `/work/${id}`, name });
      return r.json.id as string;
    },
    async peers(exclude) {
      return (await n.post("/list-peers", { scope: "all", exclude_id: exclude })).json as Peer[];
    },
    async stop() {
      await n.handle?.close();
      brokers.splice(brokers.indexOf(n.handle!), 1);
      n.handle = null;
    },
    async start() {
      n.handle = await startBroker({
        port,
        bind: "127.0.0.1",
        token: TOKEN,
        id,
        stateFile,
        discovery: false,
        mesh: opts.mesh ?? true,
        meshIntervalMs: INTERVAL,
        meshBrokers: members,
        cleanIntervalMs: INTERVAL, // the stale-peer sweep runs within the test (形88 scene 2-ii)
      });
      brokers.push(n.handle);
    },
  };
  await n.start();
  return n;
}

/** Brokers that all list each other (and themselves) as fixed members. A spec may be `[id, {mesh:false}]`. */
async function meshNodes(specs: (string | [string, { mesh?: boolean }])[]): Promise<Node[]> {
  const ports = await Promise.all(specs.map(() => freePort()));
  const members = ports.map((p) => `http://127.0.0.1:${p}`);
  const out: Node[] = [];
  for (const [i, s] of specs.entries()) {
    const [id, o] = typeof s === "string" ? [s, {}] : s;
    out.push(await node(id, ports[i]!, members, o));
  }
  return out;
}

afterEach(async () => {
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

afterEach(async () => {
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});


const REG = { pid: 301, hostname: "broker-b", cwd: "/work/b", name: "boss" };

/** B's new process takes over `boss` (held by A's process 101): NAME_PENDING, jump past the retry, register again. */
async function takeOverOnB(b: Node, h: string, onBetween?: () => Promise<void>): Promise<void> {
  expect((await b.post("/register", REG)).json).toMatchObject({ code: "NAME_PENDING" });
  vi.setSystemTime(Date.now() + NAME_PENDING_RETRY_REPLICA_MS + 1);
  if (onBetween) await onBetween();
  expect((await b.post("/register", REG)).json).toEqual({ id: h });
}

const peerDowns = async (n: Node, id: string) =>
  ((await n.post("/poll-messages", { id })).json.messages as Message[]).filter((m) => m.mode === "peer_down");

/** Watch every broker's view of `boss` for `ms`; returns what each one saw (pid sequence, de-duplicated). */
async function observe(nodes: Node[], ms: number, exclude: string[]): Promise<Map<string, number[]>> {
  const seen = new Map<string, number[]>();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    for (const n of nodes) {
      const l = (await n.peers(exclude[nodes.indexOf(n)])).filter((p) => p.name === "boss");
      expect(l.length).toBeLessThanOrEqual(1); // the name is unique in every broker's view
      const pid = l[0]?.pid ?? 0;
      const s = seen.get(n.id) ?? [];
      if (s[s.length - 1] !== pid) s.push(pid);
      seen.set(n.id, s);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return seen;
}

describe("mesh of 3 brokers: names stay unique and inherited ids follow (形103)", () => {
  vi.setConfig({ testTimeout: 20000 });
  afterEach(() => vi.useRealTimers());

  async function setup() {
    const [a, b, c] = (await meshNodes(["broker-a", "broker-b", "broker-c"])) as [Node, Node, Node];
    const h = await a.join("boss", 101);
    const v = await a.join("v", 102);
    const w = await c.join("w", 201);
    const x = await b.join("x", 202);
    await until(async () => (await c.peers(w)).length === 3 && (await b.peers(x)).length === 3, "all peers visible on B and C");
    return { a, b, c, h, v, w, x };
  }

  test("takeover on B of an id held by A: C follows with no peer_down, no flip-back to A's process, one holder of the name", async () => {
    const { a, b, c, h, v, w, x } = await setup();
    expect((await c.post("/watch", { id: w, target: h })).json).toMatchObject({ ok: true });
    expect((await c.post("/send-message", { to: h, from_id: w, from_name: "w", text: "queued on C" })).json).toMatchObject({ ok: true });

    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    await takeOverOnB(b, h, async () => {
      await a.post("/heartbeat", { id: v });
      await c.post("/heartbeat", { id: w });
      await b.post("/heartbeat", { id: x });
    });
    const seen = await observe([a, b, c], INTERVAL * 12, [v, x, w]);
    // each broker ends on B's process (301); none shows 101 again after 301 (no flip-flop)
    for (const [id, s] of seen) {
      const last = s.lastIndexOf(301);
      expect(last, `${id} saw ${JSON.stringify(s)}`).toBe(s.length - 1);
      expect(s.indexOf(101), `${id} saw ${JSON.stringify(s)}`).toBeLessThan(0 + (s.indexOf(301) < 0 ? 1 : 1e9));
    }
    expect(await peerDowns(c, w)).toEqual([]);
    // the message queued on C (to h) reaches B's process; a new one from C does too
    expect((await c.post("/send-message", { to: h, from_id: w, from_name: "w", text: "after" })).json).toMatchObject({ ok: true });
    const got = await until(async () => {
      const r = await b.post("/poll-messages", { id: h });
      return r.json.messages.length >= 2 ? (r.json.messages as Message[]) : false;
    }, "h on B receives both");
    expect(got.map((m) => m.text).sort()).toEqual(["after", "queued on C"]);
    // the watch moved to h: h leaving gives w one peer_down
    await b.post("/unregister", { id: h });
    const downs = await until(async () => {
      const d = await peerDowns(c, w);
      return d.length ? d : false;
    }, "peer_down for h on C");
    expect(downs).toHaveLength(1);
  });

  test("messages queued on A (via C) before the takeover on B reach B's process", async () => {
    const { a, b, c, h, v, w } = await setup();
    expect((await c.post("/send-message", { to: h, from_id: w, from_name: "w", text: "m1" })).json).toMatchObject({ ok: true });
    expect((await a.post("/send-message", { to: h, from_id: v, from_name: "v", text: "m2" })).json).toMatchObject({ ok: true });
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    await takeOverOnB(b, h, async () => {
      await a.post("/heartbeat", { id: v });
      await c.post("/heartbeat", { id: w });
    });
    const got = await until(async () => {
      const r = await b.post("/poll-messages", { id: h });
      return r.json.messages.length >= 2 ? (r.json.messages as Message[]) : false;
    }, "h on B receives both");
    expect(got.map((m) => m.text).sort()).toEqual(["m1", "m2"]);
    expect(await peerDowns(c, w)).toEqual([]);
  });

  test("C is down during the takeover on B and comes back: C ends on B's process, no peer_down", async () => {
    const { a, b, c, h, v, w } = await setup();
    expect((await c.post("/watch", { id: w, target: h })).json).toMatchObject({ ok: true });
    await c.stop();
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    await takeOverOnB(b, h, async () => {
      await a.post("/heartbeat", { id: v });
    });
    await new Promise((r) => setTimeout(r, INTERVAL * 4));
    await c.start();
    const seen = await observe([a, b, c], INTERVAL * 12, [v, "", ""]);
    for (const [id, s] of seen) expect(s[s.length - 1], `${id} saw ${JSON.stringify(s)}`).toBe(301);
    expect(await peerDowns(c, w)).toEqual([]);
    expect((await c.post("/send-message", { to: h, from_id: w, from_name: "w", text: "to new" })).json).toMatchObject({ ok: true });
    const got = await until(async () => {
      const r = await b.post("/poll-messages", { id: h });
      return r.json.messages.length ? (r.json.messages as Message[]) : false;
    }, "h on B receives");
    expect(got.map((m) => m.text)).toEqual(["to new"]);
  });

  test("A is down during the takeover on B and comes back: all three end on B's process", async () => {
    const { a, b, c, h, w, x } = await setup();
    await until(async () => (await c.peers(w)).length === 3, "C holds all");
    await a.stop();
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    await takeOverOnB(b, h, async () => {
      await c.post("/heartbeat", { id: w });
      await b.post("/heartbeat", { id: x });
    });
    await new Promise((r) => setTimeout(r, INTERVAL * 4));
    await a.start();
    const seen = await observe([a, b, c], INTERVAL * 12, ["", x, w]);
    for (const [id, s] of seen) expect(s[s.length - 1], `${id} saw ${JSON.stringify(s)}`).toBe(301);
    expect(await peerDowns(c, w)).toEqual([]);
  });

  test("B is stopped and restarted after its takeover: A and C keep B's process", async () => {
    const { a, b, c, h, v, w } = await setup();
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    await takeOverOnB(b, h, async () => {
      await a.post("/heartbeat", { id: v });
      await c.post("/heartbeat", { id: w });
    });
    await observe([a, c], INTERVAL * 6, [v, w]);
    await b.stop();
    await b.start();
    const seen = await observe([a, b, c], INTERVAL * 12, [v, "", w]);
    for (const [id, s] of seen) expect(s[s.length - 1], `${id} saw ${JSON.stringify(s)}`).toBe(301);
  });
});
