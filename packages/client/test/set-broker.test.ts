/**
 * get_broker / set_broker at the library level, against in-memory brokers (no socket, no process).
 * The HTTP client is replaced through the `brokerClient` test seam; time is real but the loops are
 * stopped by closing the client.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrokerClient } from "../../core/src/broker.js";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import type { MessengerClient } from "../../core/src/messenger.js";
import { readSavedBroker, writeSavedBroker } from "../../core/src/saved-broker.js";
import { listenFree } from "./helpers.js";

interface Stored {
  id: string;
  name: string;
  summary: string;
  protocols: unknown;
}

/** One in-memory broker: peers, queued messages, a call log. */
class FakeBroker {
  up = true;
  peers = new Map<string, Stored>();
  messages: { id: number; to: string; text: string; acked: boolean; delivered: boolean }[] = [];
  calls: string[] = [];
  rejectRegister = false;
  private seq = 0;
  constructor(
    readonly url: string,
    readonly id: string,
    readonly mesh = false,
    readonly version = "0.11.0"
  ) {}

  queue(to: string, text: string): number {
    const id = ++this.seq + 100;
    this.messages.push({ id, to, text, acked: false, delivered: false });
    return id;
  }

  health() {
    return this.up ? { status: "ok" as const, version: this.version, id: this.id, port: 7901, peers: this.peers.size, ...(this.mesh ? { mesh: true as const } : {}) } : null;
  }

  handle(path: string, body: any): any {
    if (!this.up) throw new Error("connection refused");
    this.calls.push(path);
    switch (path) {
      case "/register": {
        if (this.rejectRegister) throw new Error("Broker error (/register): 500 nope");
        const id = `${this.id}-p${this.peers.size + 1}`;
        this.peers.set(id, { id, name: body.name, summary: body.summary, protocols: body.protocols });
        return { id, ok: true };
      }
      case "/unregister":
        this.peers.delete(body.id);
        return { ok: true };
      case "/heartbeat":
        return this.peers.has(body.id) ? { ok: true } : { ok: false, error: "unknown peer" };
      case "/poll-messages": {
        const out = this.messages.filter((m) => m.to === body.id && !m.delivered && !m.acked);
        for (const m of out) m.delivered = true;
        return {
          messages: out.map((m) => ({ id: m.id, from_id: "other", from_name: "other", to_id: m.to, text: m.text, mode: "pull", sent_at: "2026-10-28T00:00:00Z", delivered: 1, acknowledged: 0 })),
        };
      }
      case "/get-buffered-messages":
        return { messages: [] };
      case "/acknowledge-messages":
        for (const m of this.messages) if (m.to === body.id && body.message_ids.includes(m.id)) m.acked = true;
        return { ok: true };
      case "/list-peers":
        return [...this.peers.values()].map((p) => ({ id: p.id, name: p.name, hostname: "h", pid: 1, cwd: "/", git_root: null, tty: null, summary: p.summary, registered_at: "", last_seen: "" }));
      case "/set-protocol":
        return { ok: true };
      default:
        return { ok: true };
    }
  }
}

function netClient(brokers: FakeBroker[]): BrokerClient {
  let url = "";
  const find = (u: string) => brokers.find((b) => b.url === u);
  return {
    setUrl: (u: string) => void (url = u.replace(/\/$/, "")),
    getUrl: () => url,
    async post(path: string, body: any) {
      const b = find(url);
      if (!b) throw new Error("broker not resolved");
      return b.handle(path, body);
    },
    async health(u = url) {
      return find(u)?.health() ?? null;
    },
  } as unknown as BrokerClient;
}

const dirs: string[] = [];
const clients: MessengerClient[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (clients.length) await clients.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  while (stops.length) await stops.pop()!();
});

const A = () => new FakeBroker("http://10.0.0.1:7901", "A", true);
const B = () => new FakeBroker("http://10.0.0.2:7901", "B", true);

async function start(brokers: FakeBroker[], env: Record<string, string> = {}, opts: { brokers?: string[]; startup?: { pin?: string | null }; autoStartBroker?: boolean } = {}, saved?: string) {
  const dir = mkdtempSync(join(tmpdir(), "am-setbroker-"));
  dirs.push(dir);
  const logs: string[] = [];
  const cfg = loadConfig({
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "config.json"),
    AGENT_MESSENGER_CLIENT_STATE: join(dir, "client.json"),
    AGENT_MESSENGER_GRACE_MS: "300",
    ...env,
  });
  if (saved) writeSavedBroker(cfg, saved);
  const client = createMessengerClient({ config: cfg, log: (m) => logs.push(m), name: "alice", summary: "working", brokerClient: netClient(brokers), ...opts });
  clients.push(client);
  await client.connect();
  return { client, cfg, logs, dir };
}

describe("getBroker", () => {
  it("reports url, id, mesh, source and pin state", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    expect(await client.getBroker()).toEqual({ url: a.url, id: "A", version: "0.11.0", mesh: true, source: "env", pinned: false, saved: null, discovered: [] });
  });

  it("a plain 0.10 broker is mesh: false", async () => {
    const a = new FakeBroker("http://10.0.0.1:7901", "old", false, "0.10.0");
    const { client } = await start([a], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    expect(await client.getBroker()).toMatchObject({ id: "old", version: "0.10.0", mesh: false });
  });
});

describe("setBroker", () => {
  it("switches, keeps name / summary, pins over env, and leaves the old broker without us", async () => {
    const [a, b] = [A(), B()];
    const { client, logs } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    const oldId = client.peer.id!;
    const info = await client.setBroker("10.0.0.2");
    expect(info).toMatchObject({ url: b.url, id: "B", mesh: true, source: "set_broker", pinned: true });
    expect(a.peers.has(oldId)).toBe(false);
    expect(client.peer.id).not.toBe(oldId);
    expect([...b.peers.values()]).toMatchObject([{ name: "alice", summary: "working" }]);
    expect(a.calls).toContain("/unregister");
    expect(logs.some((l) => l.includes(`broker=${b.url} (via set_broker)`))).toBe(true);
  });

  it("unread messages of the old broker stay readable and are never acknowledged on the new one", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    const mid = a.queue(client.peer.id!, "left on A");
    await client.setBroker(b.url);
    // same numeric id on the other broker: must not be confused with the carried message
    const bMsg = b.queue(client.peer.id!, "arrived on B");
    expect(bMsg).toBe(mid);
    const got = await client.checkMessages();
    expect(got.map((m) => m.text)).toEqual(["left on A", "arrived on B"]);
    expect(a.messages.find((m) => m.id === mid)!.acked).toBe(true);
    expect(b.messages.find((m) => m.id === bMsg)!.acked).toBe(true);
    expect(await client.checkMessages()).toEqual([]);
  });

  it("an unreachable target changes nothing (BROKER_UNREACHABLE)", async () => {
    const [a, b] = [A(), B()];
    b.up = false;
    const { client } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    const id = client.peer.id!;
    await expect(client.setBroker(b.url)).rejects.toThrow(`BROKER_UNREACHABLE: Broker ${b.url} is not reachable; still connected to ${a.url}`);
    expect(client.peer.id).toBe(id);
    expect(a.peers.has(id)).toBe(true);
    expect((await client.getBroker()).pinned).toBe(false);
  });

  it("a register failure goes back to the old broker (BROKER_SWITCH_FAILED)", async () => {
    const [a, b] = [A(), B()];
    b.rejectRegister = true;
    const { client } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    await expect(client.setBroker(b.url)).rejects.toThrow(/^BROKER_SWITCH_FAILED: Could not register with http:\/\/10\.0\.0\.2:7901 \(.*nope.*\); back on http:\/\/10\.0\.0\.1:7901$/);
    const info = await client.getBroker();
    expect(info).toMatchObject({ url: a.url, pinned: false, source: "env" });
    expect(a.peers.has(client.peer.id!)).toBe(true);
    expect([...a.peers.values()][0]).toMatchObject({ name: "alice" });
  });

  it("an invalid URL is rejected before anything happens (INVALID_BROKER_URL)", async () => {
    const [a] = [A()];
    const { client } = await start([a], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    await expect(client.setBroker("https://10.0.0.2")).rejects.toThrow("INVALID_BROKER_URL: Invalid broker URL: https://10.0.0.2");
    expect(a.calls.filter((c) => c === "/unregister")).toEqual([]);
  });

  it("persist writes client.json; set_broker() with persist removes it", async () => {
    const [a, b] = [A(), B()];
    const { client, cfg } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    await client.setBroker(b.url, { persist: true });
    expect(readSavedBroker(cfg)).toBe(b.url);
    expect((await client.getBroker()).saved).toBe(b.url);
    expect(JSON.parse(readFileSync(cfg.clientFile, "utf8")).broker).toBe(b.url);
    await client.setBroker(undefined, { persist: true });
    expect(readSavedBroker(cfg)).toBeNull();
  });

  it("without url the pin is dropped and the broker is resolved again", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    await client.setBroker(b.url);
    expect((await client.getBroker()).pinned).toBe(true);
    const info = await client.setBroker();
    expect(info).toMatchObject({ url: a.url, source: "env", pinned: false });
    expect([...a.peers.values()]).toMatchObject([{ name: "alice" }]);
    expect(b.peers.size).toBe(0);
  });

  it("the same URL only changes the pin / persist, nothing is re-registered", async () => {
    const [a] = [A()];
    const { client, cfg } = await start([a], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    const id = client.peer.id;
    const info = await client.setBroker(a.url, { persist: true });
    expect(info).toMatchObject({ url: a.url, source: "set_broker", pinned: true, saved: a.url });
    expect(client.peer.id).toBe(id);
    expect(a.calls.filter((c) => c === "/register")).toHaveLength(1);
    expect(existsSync(cfg.clientFile)).toBe(true);
  });

  it("a SAVE_FAILED still leaves the switch done", async () => {
    const [a, b] = [A(), B()];
    const { client, dir } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1", AGENT_MESSENGER_CLIENT_STATE: "/dev/null/client.json" });
    void dir;
    await expect(client.setBroker(b.url, { persist: true })).rejects.toThrow(/^SAVE_FAILED: Switched to http:\/\/10\.0\.0\.2:7901, but could not save it: /);
    expect((await client.getBroker()).url).toBe(b.url);
  });

  it("a second switch while one runs is BROKER_SWITCH_BUSY", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    const first = client.setBroker(b.url);
    await expect(client.setBroker(a.url)).rejects.toThrow(/^BROKER_SWITCH_BUSY: Broker switch in progress; try again$/);
    await first;
  });

  it("works before connect: the choice is the first connection", async () => {
    const [a, b] = [A(), B()];
    const dir = mkdtempSync(join(tmpdir(), "am-setbroker-"));
    dirs.push(dir);
    const cfg = loadConfig({ AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: new URL(a.url).port, AGENT_MESSENGER_CONFIG: join(dir, "c.json"), AGENT_MESSENGER_CLIENT_STATE: join(dir, "s.json") });
    const client = createMessengerClient({ config: cfg, log: () => {}, name: "alice", brokerClient: netClient([a, b]) });
    clients.push(client);
    await client.setBroker(b.url);
    await client.connect();
    expect(a.peers.size).toBe(0);
    expect(b.peers.size).toBe(1);
  });
});

describe("pin and failure", () => {
  it("a pinned broker that stays down past the grace period is given up; the next resolution wins", async () => {
    const [a, b] = [A(), B()];
    const { client, logs } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1", AGENT_MESSENGER_HEARTBEAT_MS: "100" });
    await client.setBroker(b.url);
    b.up = false;
    const end = Date.now() + 8000;
    while (Date.now() < end && !(await client.getBroker()).url.startsWith(a.url)) await new Promise((r) => setTimeout(r, 100));
    const info = await client.getBroker();
    expect(info).toMatchObject({ url: a.url, pinned: false, source: "env" });
    expect(logs.some((l) => l.includes("pin dropped"))).toBe(true);
    // it does not hop back when B returns
    b.up = true;
    await new Promise((r) => setTimeout(r, 500));
    expect((await client.getBroker()).url).toBe(a.url);
  }, 15000);
});

/**
 * A FakeBroker with a real `/events` (like the real broker: hello, then a `message` event for every
 * message not yet delivered, and one for every message queued while connected). Listens on port 0.
 */
async function withEvents(id: string): Promise<{ fb: FakeBroker; stop: () => Promise<void>; cut: () => void }> {
  const streams = new Map<string, Set<ServerResponse>>();
  const line = (m: { id: number }) => `{"type":"message","message_id":${m.id},"mode":"pull","from_id":"other","from_name":"other"}\n`;
  const server = createHttpServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (!fb.up) {
      req.socket.destroy(); // down: like a refused connection
      return;
    }
    if (u.pathname !== "/events") {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    const peer = u.searchParams.get("id") ?? "";
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(`{"type":"hello","broker_id":"${id}","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":15000}\n`);
    for (const m of fb.messages) if (m.to === peer && !m.delivered && !m.acked) res.write(line(m));
    if (!streams.has(peer)) streams.set(peer, new Set());
    streams.get(peer)!.add(res);
    res.on("close", () => streams.get(peer)?.delete(res));
  });
  const port = await listenFree(server);
  const fb = new FakeBroker(`http://127.0.0.1:${port}`, id, true);
  const health = fb.health.bind(fb);
  fb.health = () => {
    const h = health();
    return h ? ({ ...h, features: ["events"] } as ReturnType<typeof health>) : null;
  };
  const queue = fb.queue.bind(fb);
  fb.queue = (to: string, text: string) => {
    const n = queue(to, text);
    for (const r of streams.get(to) ?? []) r.write(line({ id: n }));
    return n;
  };
  return {
    fb,
    cut: () => {
      for (const set of streams.values()) for (const r of set) r.destroy();
    },
    stop: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

describe("unread notices after a switch", () => {
  it("a carried message and a new message with the same numeric id both get a notice", async () => {
    const ea = await withEvents("A");
    const eb = await withEvents("B");
    stops.push(ea.stop, eb.stop);
    const [a, b] = [ea.fb, eb.fb];
    const notices: { latest: string; count: number }[] = [];
    const dir = mkdtempSync(join(tmpdir(), "am-setbroker-"));
    dirs.push(dir);
    const cfg = loadConfig({ AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: new URL(a.url).port, AGENT_MESSENGER_CONFIG: join(dir, "c.json"), AGENT_MESSENGER_CLIENT_STATE: join(dir, "s.json") });
    const notifier = {
      unread: async (latest: { text: string }, count: number) => (notices.push({ latest: latest.text, count }), true),
      ping: async () => {},
      push: async () => false,
    };
    const client = createMessengerClient({ config: cfg, log: () => {}, name: "alice", brokerClient: netClient([a, b]), notifier });
    clients.push(client);
    await client.connect();
    a.queue(client.peer.id!, "left on A");
    await client.setBroker(b.url);
    await new Promise((r) => setTimeout(r, 1300)); // the poll loop runs once per second
    expect(notices.at(-1)).toEqual({ latest: "left on A", count: 1 });
    b.queue(client.peer.id!, "arrived on B"); // same numeric id as the carried message
    await new Promise((r) => setTimeout(r, 1300));
    expect(notices.at(-1)).toEqual({ latest: "arrived on B", count: 2 });
  }, 10000);
});

// design 形123 (2)(3)(6): a broker named in code or before connect is not given up for another one
describe("named broker (形123)", () => {
  it("(2) options.brokers is tried before the saved choice (client.json names another live broker)", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], {}, { brokers: [a.url] }, b.url);
    expect(await client.getBroker()).toMatchObject({ url: a.url, source: "saved", saved: b.url });
    expect(b.calls).not.toContain("/register");
  });

  it("(2) options.brokers all unreachable: BROKER_UNREACHABLE, the saved broker is not taken", async () => {
    const [a, b] = [A(), B()];
    a.up = false;
    await expect(start([a, b], {}, { brokers: [a.url] }, b.url)).rejects.toMatchObject({ code: "BROKER_UNREACHABLE" });
    expect(b.calls).toEqual([]);
  });

  it("(2) without options.brokers the saved choice is used as before", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], {}, {}, b.url);
    expect((await client.getBroker()).url).toBe(b.url);
  });

  it("(3)(6) a pin from before connect ('host:port') stays past the grace period and reconnects to the same broker", async () => {
    const a = A();
    const eb = await withEvents("B");
    stops.push(eb.stop);
    const b = eb.fb;
    const { client, logs } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1", AGENT_MESSENGER_HEARTBEAT_MS: "100" }, { startup: { pin: b.url.replace("http://", "") } });
    expect(await client.getBroker()).toMatchObject({ url: b.url, pinned: true, source: "set_broker" });
    const registers = () => b.calls.filter((c) => c === "/register").length;
    const before = registers();
    b.up = false;
    eb.cut();
    await new Promise((r) => setTimeout(r, 1500)); // grace 300 ms, several re-resolves
    expect(await client.getBroker()).toMatchObject({ url: b.url, pinned: true });
    expect(a.calls).not.toContain("/register");
    expect(logs.some((l) => l.includes("pin dropped"))).toBe(false);
    expect(logs.some((l) => /re-?resolv/i.test(l))).toBe(true); // the grace period ended and the pinned URL was retried
    b.peers.clear(); // came back empty: the client registers again on the same broker
    b.up = true;
    const end = Date.now() + 8000;
    while (Date.now() < end && registers() === before) await new Promise((r) => setTimeout(r, 100));
    expect(registers()).toBeGreaterThan(before);
    expect(await client.getBroker()).toMatchObject({ url: b.url, pinned: true });
    expect(a.calls).not.toContain("/register");
  }, 15000);

  it("(9) a 127.0.0.1 pin from before connect with autoStartBroker: true: the retry after the grace period starts no local broker", async () => {
    const eb = await withEvents("B");
    stops.push(eb.stop);
    const b = eb.fb;
    const mdir = mkdtempSync(join(tmpdir(), "am-setbroker-marker-"));
    dirs.push(mdir);
    const marker = join(mdir, "started");
    const { client, logs } = await start([b], { AGENT_MESSENGER_HEARTBEAT_MS: "100", AGENT_MESSENGER_BROKER_CMD: `touch ${marker}` }, { startup: { pin: b.url }, autoStartBroker: true });
    expect(await client.getBroker()).toMatchObject({ url: b.url, pinned: true, source: "set_broker" });
    b.up = false;
    eb.cut();
    await new Promise((r) => setTimeout(r, 1500)); // grace 300 ms, several re-resolves
    expect(logs.some((l) => /re-?resolv/i.test(l))).toBe(true);
    expect(logs.some((l) => l.includes("Starting local broker"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(await client.getBroker()).toMatchObject({ url: b.url, pinned: true });
  }, 15000);

  it("(3) set_broker() without a URL after connect still drops the pin and resolves again", async () => {
    const a = A();
    const eb = await withEvents("B");
    stops.push(eb.stop);
    const { client } = await start([a, eb.fb], { AGENT_MESSENGER_HOST: "10.0.0.1" }, { startup: { pin: eb.fb.url } });
    expect(await client.setBroker()).toMatchObject({ url: a.url, pinned: false, source: "env" });
  });

  it("(6) set_broker('host:port') after connect is normalized to http://host:port", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], { AGENT_MESSENGER_HOST: "10.0.0.1" });
    expect(await client.setBroker("10.0.0.2:7901")).toMatchObject({ url: b.url, pinned: true });
  });

  it("set_broker() whose resolution is unreachable: the message says where the session still is", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], {}, { brokers: [a.url, b.url] });
    await client.setBroker(b.url);
    a.up = false;
    b.up = false;
    await expect(client.setBroker()).rejects.toThrow(/^BROKER_UNREACHABLE: .*; still connected to http:\/\/10\.0\.0\.2:7901$/);
    expect((await client.getBroker()).url).toBe(b.url);
  });
});

// Issue #35: policy for a named broker that does not answer. strict (default) = as before; preferred = go on when
// no named broker answers. Startup and running are checked separately, each with its strict counterpart.
describe("broker policy (Issue #35)", () => {
  const HB = { AGENT_MESSENGER_HOST: "10.0.0.1", AGENT_MESSENGER_HEARTBEAT_MS: "100" };
  const PREF = { ...HB, AGENT_MESSENGER_BROKER_POLICY: "preferred" };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (f: () => Promise<boolean>, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await f()) return true;
      await wait(100);
    }
    return false;
  };

  it("startup, strict: env broker down, a live saved broker: BROKER_UNREACHABLE, the saved broker is not taken", async () => {
    const [a, b] = [A(), B()];
    a.up = false;
    await expect(start([a, b], HB, {}, b.url)).rejects.toMatchObject({ code: "BROKER_UNREACHABLE" });
    expect(b.calls).not.toContain("/register");
  });

  it("startup, preferred: env broker down, a live saved broker: the saved broker is taken", async () => {
    const [a, b] = [A(), B()];
    a.up = false;
    const { client } = await start([a, b], PREF, {}, b.url);
    expect((await client.getBroker()).url).toBe(b.url);
  });

  it("running, strict: the env broker stops: the client stays on it past the grace period", async () => {
    const [a, b] = [A(), B()];
    const { client, logs } = await start([a, b], HB, {}, b.url);
    a.up = false;
    await wait(1500); // grace 300 ms, several re-resolves
    expect(logs.some((l) => /re-?resolv/i.test(l))).toBe(true);
    expect((await client.getBroker()).url).toBe(a.url);
    expect(b.calls).not.toContain("/register");
  }, 15000);

  it("running, preferred: the env broker stops: the client moves on after the grace period and does not hop back by itself", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], PREF, {}, b.url);
    expect((await client.getBroker()).url).toBe(a.url);
    a.up = false;
    expect(await until(async () => (await client.getBroker()).url === b.url)).toBe(true);
    expect(b.calls).toContain("/register");
    const registersA = a.calls.filter((c) => c === "/register").length;
    a.up = true; // the named broker is back: no switch while the current one works
    await wait(800);
    expect((await client.getBroker()).url).toBe(b.url);
    expect(a.calls.filter((c) => c === "/register").length).toBe(registersA);
  }, 15000);

  it("running, preferred: a pin from before connect that stops is gone around (env broker alive)", async () => {
    const a = A();
    const eb = await withEvents("B"); // a pin from before connect needs /events on the pinned broker
    stops.push(eb.stop);
    const b = eb.fb;
    const { client } = await start([a, b], PREF, { startup: { pin: b.url } });
    expect((await client.getBroker()).url).toBe(b.url);
    b.up = false;
    eb.cut();
    expect(await until(async () => (await client.getBroker()).url === a.url)).toBe(true);
    expect(a.calls).toContain("/register");
  }, 15000);

  it("running, preferred: options.brokers all down: discovery off, autoStartBroker false: no local broker is started", async () => {
    const a = A();
    const mdir = mkdtempSync(join(tmpdir(), "am-policy-marker-"));
    dirs.push(mdir);
    const marker = join(mdir, "started");
    const { logs } = await start([a], { AGENT_MESSENGER_HEARTBEAT_MS: "100", AGENT_MESSENGER_BROKER_POLICY: "preferred", AGENT_MESSENGER_PORT: "47935", AGENT_MESSENGER_BROKER_CMD: `touch ${marker}` }, { brokers: [a.url] });
    a.up = false;
    await wait(1500);
    expect(logs.some((l) => /re-?resolv/i.test(l))).toBe(true);
    expect(logs.some((l) => l.includes("Starting local broker"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
  }, 15000);

  it("running, preferred with autoStartBroker true: no named broker answers: the local broker command is run", async () => {
    const a = A();
    const mdir = mkdtempSync(join(tmpdir(), "am-policy-marker-"));
    dirs.push(mdir);
    const marker = join(mdir, "started");
    const env = { AGENT_MESSENGER_HEARTBEAT_MS: "100", AGENT_MESSENGER_PORT: "47936", AGENT_MESSENGER_BROKER_CMD: `touch ${marker}` };
    await start([a], { ...env, AGENT_MESSENGER_BROKER_POLICY: "preferred" }, { brokers: [a.url], autoStartBroker: true });
    a.up = false;
    expect(await until(async () => existsSync(marker), 10000)).toBe(true);
  }, 20000);

  it("running, strict with autoStartBroker true: options.brokers down: the local broker command is not run", async () => {
    const a = A();
    const mdir = mkdtempSync(join(tmpdir(), "am-policy-marker-"));
    dirs.push(mdir);
    const marker = join(mdir, "started");
    await start([a], { AGENT_MESSENGER_HEARTBEAT_MS: "100", AGENT_MESSENGER_PORT: "47937", AGENT_MESSENGER_BROKER_CMD: `touch ${marker}` }, { brokers: [a.url], autoStartBroker: true });
    a.up = false;
    await wait(1500);
    expect(existsSync(marker)).toBe(false);
  }, 15000);

  it("running, preferred: the env broker answers /health with 401: not gone around", async () => {
    const [a, b] = [A(), B()];
    const net = netClient([a, b]);
    let refuse = false;
    const bc = {
      ...net,
      probe: async (u: string) => {
        if (refuse && u === a.url) return { kind: "unauthorized", status: 401 };
        const h = await net.health(u);
        return h ? { kind: "ok", health: h } : { kind: "unreachable" };
      },
    };
    const { client } = await start([a, b], PREF, { brokerClient: bc } as never, b.url);
    expect((await client.getBroker()).url).toBe(a.url);
    refuse = true;
    a.up = false; // posts fail, /health says 401
    await wait(1500);
    expect((await client.getBroker()).url).toBe(a.url);
    expect(b.calls).not.toContain("/register");
  }, 15000);

  it("preferred: after close() nothing is resolved or registered any more", async () => {
    const [a, b] = [A(), B()];
    const { client } = await start([a, b], PREF, {}, b.url);
    await client.close();
    a.up = false;
    await wait(1000);
    expect(b.calls).not.toContain("/register");
  }, 15000);
});
