import { afterEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Message, Peer } from "@unagents/messenger-protocol";
import { startBroker, type BrokerHandle } from "../src/index.js";

// Held messages across two mesh brokers (openspec hold-unacked-messages task 3.3 / design msg-hold 1.7, 6.4).

const TOKEN = "mesh-token";
const INTERVAL = 80;

const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];
const brokers: BrokerHandle[] = [];

function tmp(): string {
  mkdirSync(ROOT, { recursive: true });
  const d = mkdtempSync(join(ROOT, "mesh-held-"));
  dirs.push(d);
  return d;
}

// ports assigned to this work unit (brokers 7931-7934); used in turn, the tests run one after another
let nextPort = 0;
function freePort(): Promise<number> {
  return Promise.resolve(7931 + (nextPort++ % 4));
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

const poll = async (n: Node, id: string) => ((await n.post("/poll-messages", { id })).json.messages as Message[]);
const pollSome = (n: Node, id: string, what: string) =>
  until(async () => {
    const m = await poll(n, id);
    return m.length ? m : false;
  }, what);
const settle = () => new Promise((r) => setTimeout(r, INTERVAL * 5));

describe("mesh: held messages across two brokers (task 3.3)", () => {
  test("1+2: a leaves A and takes the name on B: only delivered=0 moves to B; delivered=1 stays on A and comes back on a direct re-register on A", async () => {
    const [a, b] = (await meshNodes(["broker-a", "broker-b"])) as [Node, Node];
    const pa = await a.join("a", 101);
    const s = await a.join("sender", 102);
    await b.join("filler", 201);
    // advance B's own message counter so A's ids and B's re-assigned ids differ
    const f = await b.join("filler2", 202);
    await until(async () => (await b.peers(f)).length >= 2, "A's peers visible on B");
    await b.post("/send-message", { to: "filler", from_id: f, from_name: "filler2", text: "f1" });
    await b.post("/send-message", { to: "filler", from_id: f, from_name: "filler2", text: "f2" });

    const m1 = (await a.post("/send-message", { to: "a", from_id: s, from_name: "sender", text: "seen" })).json;
    expect(await poll(a, pa)).toHaveLength(1); // m1 is delivered=1, not acknowledged
    const m2 = (await a.post("/send-message", { to: "a", from_id: s, from_name: "sender", text: "unseen" })).json;
    expect(m1.ok && m2.ok).toBe(true);

    // A's own sent_at of "unseen" (polling it on A would mark it delivered=1 and keep it from moving, so read A's saved state)
    const sentAtOnA = await until(async () => {
      try {
        const saved = JSON.parse(readFileSync(a.stateFile, "utf8")) as { messages: Message[] };
        return saved.messages.find((m) => m.id === m2.message_id)?.sent_at ?? false;
      } catch {
        return false;
      }
    }, "A's saved state has the unseen message");

    await a.post("/unregister", { id: pa });
    await until(async () => (await b.peers()).every((p) => p.name !== "a"), "a gone from B's list");
    const pb = await b.join("a", 301);
    expect(pb).toBeTruthy();

    const moved = await pollSome(b, pb, "the delivered=0 message reaches a on B");
    expect(moved.map((m) => m.text)).toEqual(["unseen"]);
    await settle();
    expect(await poll(b, pb)).toEqual([]); // delivered=1 did not follow (the "seen" message is not on B)
    // what the forwarding kept and changed (recorded): sender id, name, sent_at and text are kept; the id is B's own
    expect(moved[0]).toMatchObject({ from_id: s, from_name: "sender", text: "unseen", to_id: pb });
    expect(moved[0]!.sent_at).toBe(sentAtOnA); // the send time from A is kept as is
    expect(moved[0]!.id).not.toBe(m2.message_id);

    // a leaves B too and registers directly on A: the delivered=1 message comes back (same id), the forwarded one does not
    await b.post("/unregister", { id: pb });
    await until(async () => (await a.peers()).every((p) => p.name !== "a"), "replica of a gone from A");
    const pa2 = await a.join("a", 103);
    const back = await poll(a, pa2);
    expect(back.map((m) => m.text)).toEqual(["seen"]);
    expect(back[0]).toMatchObject({ id: m1.message_id, from_id: s, from_name: "sender", delivered: 1, to_id: pa2 });
  });

  test("3: a replica vanishes from the origin's list: the unforwarded message stays under the name and returns when the name reappears", async () => {
    const [a, b] = (await meshNodes(["broker-a", "broker-b"])) as [Node, Node];
    const pb = await b.join("a", 201);
    const s = await a.join("sender", 101);
    await until(async () => (await a.peers(s)).some((p) => p.name === "a"), "replica of a on A");
    await b.stop();
    const sent = (await a.post("/send-message", { to: "a", from_id: s, from_name: "sender", text: "queued" })).json;
    expect(sent).toMatchObject({ ok: true, to_id: pb });
    await a.stop();
    // A returns with a tiny ttl and B stays away: the replica expires, the message is kept by name
    a.handle = await startBroker({
      port: a.port, bind: "127.0.0.1", token: TOKEN, id: "broker-a", stateFile: a.stateFile, discovery: false,
      mesh: true, meshIntervalMs: INTERVAL, meshPeerTtlMs: 150, meshBrokers: a.members, cleanIntervalMs: INTERVAL,
    });
    brokers.push(a.handle);
    await until(async () => (await a.peers()).every((p) => p.name !== "a"), "replica of a expired on A");
    await settle(); // the sweep (every INTERVAL) moves the expired replica's message to the held store

    await b.start(); // same port and state: a keeps its id
    const got = await pollSome(b, pb, "the held message reaches a on B");
    expect(got.map((m) => m.text)).toEqual(["queued"]);
    expect(got[0]).toMatchObject({ from_id: s, from_name: "sender", to_id: pb });
    await settle();
    expect(await poll(b, pb)).toEqual([]);
  });

  test("4: ids are re-assigned on forwarding but the receiver gets each message once (also when the same one is offered twice)", async () => {
    const [a, b] = (await meshNodes(["broker-a", "broker-b"])) as [Node, Node];
    const pa = await a.join("a", 101);
    const s = await a.join("sender", 102);
    await until(async () => (await b.peers()).length === 2, "A's peers visible on B");
    await a.post("/send-message", { to: "a", from_id: s, from_name: "sender", text: "one" });
    await a.post("/send-message", { to: "a", from_id: s, from_name: "sender", text: "two" });
    await a.post("/unregister", { id: pa });
    await until(async () => (await b.peers()).every((p) => p.name !== "a"), "a gone from B's list");
    const pb = await b.join("a", 301);
    const first = await until(async () => {
      const m = await poll(b, pb);
      return m.length >= 2 ? m : false;
    }, "both messages on B");
    await settle();
    const rest = await poll(b, pb);
    expect([...first, ...rest].map((m) => m.text).sort()).toEqual(["one", "two"]);
    // a replay of the forwarding (same origin id) is stored once
    const replay: Message = { id: 9999, from_id: s, from_name: "sender", to_id: pb, text: "replay", mode: "pull", sent_at: new Date().toISOString(), delivered: 0, acknowledged: 0 };
    await b.post("/mesh/sync", { from: "broker-a", peers: [], messages: [replay] });
    await b.post("/mesh/sync", { from: "broker-a", peers: [], messages: [replay] });
    expect((await poll(b, pb)).map((m) => m.text)).toEqual(["replay"]);
    // nothing is left behind on A to be delivered a second time
    await b.post("/unregister", { id: pb });
    await until(async () => (await a.peers()).every((p) => p.name !== "a"), "replica of a gone from A");
    const pa2 = await a.join("a", 103);
    expect(await poll(a, pa2)).toEqual([]);
  });
});
