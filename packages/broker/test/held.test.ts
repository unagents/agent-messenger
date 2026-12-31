import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { HEARTBEAT_TIMEOUT_MS, NAME_PENDING, NAME_PENDING_RETRY_MS } from "@unagents/messenger-protocol";
import { BrokerHandlers } from "../src/handlers.js";
import { relayUndelivered } from "../src/relay.js";
import { BrokerState } from "../src/state.js";

const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];

function make(opts: ConstructorParameters<typeof BrokerHandlers>[1] = {}, dir?: string) {
  mkdirSync(ROOT, { recursive: true });
  const d = dir ?? mkdtempSync(join(ROOT, "held-"));
  if (!dir) dirs.push(d);
  const state = new BrokerState(join(d, "broker.json"));
  return { h: new BrokerHandlers(state, { id: "me", ...opts }), state, dir: d };
}
const reg = (h: BrokerHandlers, pid: number, name?: string) => (h.register({ pid, hostname: "h", cwd: "/", ...(name ? { name } : {}) }) as any).id as string;
const send = (h: BrokerHandlers, to: string, text: string, mode?: "pull" | "push" | "ping") =>
  (h.sendMessage({ from_id: "snd", from_name: "sender", to, text, ...(mode ? { mode } : {}) }) as any);
const mine = (state: BrokerState, id: string) => state.messages.filter((m) => m.to_id === id);

afterEach(() => {
  vi.useRealTimers();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("broker-held-messages (design msg-hold)", () => {
  test("unregister then register the same name: message returns with id, from_id, sent_at, text unchanged", () => {
    vi.useFakeTimers();
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    const r = send(h, "alice", "hello");
    const before = { ...state.messages[0]! };
    h.unregister({ id: a });
    expect(state.messages).toHaveLength(0);
    expect(state.held).toHaveLength(1);
    vi.advanceTimersByTime(20_000);
    const b = reg(h, 2, "alice");
    const got = mine(state, b);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: r.message_id, from_id: before.from_id, sent_at: before.sent_at, text: "hello", delivered: 0, acknowledged: 0, to_id: b });
    expect(state.held).toHaveLength(0);
    expect((h.pollMessages({ id: b }) as any).messages[0].id).toBe(r.message_id);
  });

  test("stale expiry (sweep) holds; re-register delivers", () => {
    vi.useFakeTimers();
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "x");
    vi.advanceTimersByTime(HEARTBEAT_TIMEOUT_MS + 1000);
    h.cleanStalePeers();
    expect(state.peers.has(a)).toBe(false);
    expect(state.held).toHaveLength(1);
    const b = reg(h, 2, "alice");
    expect(mine(state, b)).toHaveLength(1);
  });

  test("same pid+host re-register: same name gets them back, a different name does not", () => {
    const { h, state } = make();
    reg(h, 1, "alice");
    send(h, "alice", "x");
    const again = reg(h, 1, "alice");
    expect(mine(state, again)).toHaveLength(1);
    send(h, "alice", "y");
    const other = reg(h, 1, "bob");
    expect(mine(state, other)).toHaveLength(0);
    expect(state.held.map((x) => `${x.name}:${x.message.text}`)).toEqual(["alice:x", "alice:y"]);
  });

  test("delivered=1 unacked comes back as delivered=0", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "x");
    h.pollMessages({ id: a });
    expect(state.messages[0]!.delivered).toBe(1);
    h.unregister({ id: a });
    const b = reg(h, 2, "alice");
    expect(mine(state, b)[0]!.delivered).toBe(0);
  });

  test("a peer without a name, ping and peer_down are not held; push is", () => {
    const { h, state } = make();
    const anon = reg(h, 1);
    send(h, anon, "x");
    h.unregister({ id: anon });
    expect(state.held).toHaveLength(0);
    const a = reg(h, 2, "alice");
    send(h, "alice", "p", "ping");
    send(h, "alice", "short", "push");
    send(h, "alice", "pull1");
    state.messages.push({ id: 99, from_id: "x", from_name: "", to_id: a, text: "down", mode: "peer_down" as any, sent_at: "", delivered: 0, acknowledged: 0 });
    h.unregister({ id: a });
    expect(state.held.map((x) => x.message.text)).toEqual(["short", "pull1"]);
  });

  test("order by id; messages sent after re-register come later", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    for (const t of ["1", "2", "3"]) send(h, "alice", t);
    h.unregister({ id: a });
    const b = reg(h, 2, "alice");
    send(h, "alice", "4");
    expect(mine(state, b).map((m) => m.text)).toEqual(["1", "2", "3", "4"]);
    expect(state.messages.map((m) => m.id)).toEqual([...state.messages.map((m) => m.id)].sort((x, y) => x - y));
  });

  test("set_name to a held name delivers", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "x");
    h.unregister({ id: a });
    const c = reg(h, 3);
    expect(mine(state, c)).toHaveLength(0);
    h.setName({ id: c, name: "alice" });
    expect(mine(state, c)).toHaveLength(1);
  });

  test("another name's held messages are not delivered", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "x");
    h.unregister({ id: a });
    const b = reg(h, 2, "bob");
    expect(mine(state, b)).toHaveLength(0);
    expect(state.held).toHaveLength(1);
  });

  test("expiry: kept just before the TTL, dropped by the sweep after it", () => {
    vi.useFakeTimers();
    const { h, state } = make({ heldTtlMs: 60_000 });
    const a = reg(h, 1, "alice");
    send(h, "alice", "x");
    h.unregister({ id: a });
    vi.advanceTimersByTime(59_000);
    h.cleanStalePeers();
    expect(state.held).toHaveLength(1);
    vi.advanceTimersByTime(2_000);
    h.cleanStalePeers();
    expect(state.held).toHaveLength(0);
  });

  test("expiry tells a sender that is still registered (one notice, with the message id); an unknown sender gets none", () => {
    vi.useFakeTimers();
    const { h, state } = make({ heldTtlMs: 1000 });
    const a = reg(h, 1, "alice");
    const s = reg(h, 2, "sam");
    const r = h.sendMessage({ from_id: s, from_name: "sam", to: "alice", text: "x" }) as any;
    send(h, "alice", "from an unknown sender");
    h.unregister({ id: a });
    expect(state.held).toHaveLength(2);
    expect(mine(state, s)).toHaveLength(0);
    vi.advanceTimersByTime(2000);
    h.cleanStalePeers();
    expect(state.held).toHaveLength(0);
    expect(state.peers.has(s)).toBe(true);
    const got = mine(state, s);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ from_id: "broker", mode: "push" });
    expect(got[0]!.text).toContain(`宛先なし: alice 宛てに残していた未開封のメッセージ 1 件（message_id ${r.message_id}）`);
    expect(state.messages).toHaveLength(1);
    h.cleanStalePeers(); // a second sweep finds nothing left: no second notice
    expect(mine(state, s)).toHaveLength(1);
    expect(state.messages).toHaveLength(1);
  });

  test("over the limit: one notice per sender and name, message ids ascending", () => {
    const { h, state } = make({ heldMaxPerName: 1 });
    const a = reg(h, 1, "alice");
    const b = reg(h, 2, "bob");
    const s1 = reg(h, 3, "sam");
    const s2 = reg(h, 4, "tom");
    const from = (id: string, to: string, text: string) => (h.sendMessage({ from_id: id, from_name: "x", to, text }) as any).message_id as number;
    const r1 = from(s1, "alice", "1");
    const r2 = from(s2, "alice", "2");
    const r3 = from(s1, "alice", "3");
    const r4 = from(s1, "alice", "4");
    const r5 = from(s1, "bob", "5");
    const r6 = from(s1, "bob", "6");
    h.unregister({ id: a });
    expect(state.held.map((x) => x.message.id)).toEqual([r4]);
    expect(mine(state, s1).map((m) => [m.from_id, m.mode])).toEqual([["broker", "push"]]);
    expect(mine(state, s1)[0]!.text).toContain(`宛先なし: alice 宛てに残していた未開封のメッセージ 2 件（message_id ${r1}, ${r3}）`);
    expect(mine(state, s2)).toHaveLength(1);
    expect(mine(state, s2)[0]!.text).toContain(`宛先なし: alice 宛てに残していた未開封のメッセージ 1 件（message_id ${r2}）`);
    h.unregister({ id: b });
    expect(state.held.map((x) => x.message.id).sort((x, y) => x - y)).toEqual([r4, r6]);
    expect(mine(state, s1)).toHaveLength(2);
    expect(mine(state, s1)[1]!.text).toContain(`宛先なし: bob 宛てに残していた未開封のメッセージ 1 件（message_id ${r5}）`);
    expect(mine(state, s2)).toHaveLength(1);
  });

  test("limits by bytes and in total tell the sender as well", () => {
    const one = make({ heldMaxBytesPerName: 10 });
    const a = reg(one.h, 1, "alice");
    const s = reg(one.h, 2, "sam");
    const r1 = (one.h.sendMessage({ from_id: s, from_name: "sam", to: "alice", text: "aaaaaa" }) as any).message_id;
    one.h.sendMessage({ from_id: s, from_name: "sam", to: "alice", text: "bbbbbb" });
    one.h.unregister({ id: a });
    expect(one.state.held.map((x) => x.message.text)).toEqual(["bbbbbb"]);
    expect(mine(one.state, s)).toHaveLength(1);
    expect(mine(one.state, s)[0]!.text).toContain(`宛先なし: alice 宛てに残していた未開封のメッセージ 1 件（message_id ${r1}）`);

    const two = make({ heldMaxTotal: 1 });
    const a2 = reg(two.h, 1, "alice");
    const b2 = reg(two.h, 2, "bob");
    const s2 = reg(two.h, 3, "sam");
    const q1 = (two.h.sendMessage({ from_id: s2, from_name: "sam", to: "alice", text: "a1" }) as any).message_id;
    two.h.sendMessage({ from_id: s2, from_name: "sam", to: "bob", text: "b1" });
    two.h.unregister({ id: a2 });
    expect(mine(two.state, s2)).toHaveLength(0);
    two.h.unregister({ id: b2 });
    expect(two.state.held.map((x) => x.message.text)).toEqual(["b1"]);
    expect(mine(two.state, s2)).toHaveLength(1);
    expect(mine(two.state, s2)[0]!.text).toContain(`宛先なし: alice 宛てに残していた未開封のメッセージ 1 件（message_id ${q1}）`);
  });

  test("no chain: a held broker notice that expires, and a message whose sender is gone, give no notice", () => {
    vi.useFakeTimers();
    const { h, state } = make({ heldTtlMs: 1000 });
    const a = reg(h, 1, "alice");
    const s = reg(h, 2, "sam");
    h.sendMessage({ from_id: s, from_name: "sam", to: "alice", text: "x" });
    h.unregister({ id: a });
    vi.advanceTimersByTime(2000);
    h.cleanStalePeers();
    expect(mine(state, s).map((m) => m.from_id)).toEqual(["broker"]);
    h.unregister({ id: s }); // the notice itself is now held for "sam"
    expect(state.messages).toHaveLength(0);
    expect(state.held.map((x) => [x.name, x.message.from_id])).toEqual([["sam", "broker"]]);
    vi.advanceTimersByTime(2000);
    h.cleanStalePeers();
    expect(state.held).toHaveLength(0);
    expect(state.messages).toHaveLength(0);

    const a2 = reg(h, 3, "alice");
    const s2 = reg(h, 4, "sam");
    h.sendMessage({ from_id: s2, from_name: "sam", to: "alice", text: "y" });
    h.unregister({ id: a2 });
    h.unregister({ id: s2 });
    expect(state.held).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    h.cleanStalePeers();
    expect(state.held).toHaveLength(0);
    expect(state.messages).toHaveLength(0);
  });

  test("default TTL is 12 hours", () => {
    vi.useFakeTimers();
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "x");
    h.unregister({ id: a });
    vi.advanceTimersByTime(12 * 3600_000 - 1000);
    h.cleanStalePeers();
    expect(state.held).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    h.cleanStalePeers();
    expect(state.held).toHaveLength(0);
  });

  test("limit per name (count): smallest ids dropped first", () => {
    const { h, state } = make({ heldMaxPerName: 3 });
    const a = reg(h, 1, "alice");
    for (const t of ["1", "2", "3", "4", "5"]) send(h, "alice", t);
    h.unregister({ id: a });
    expect(state.held.map((x) => x.message.text)).toEqual(["3", "4", "5"]);
  });

  test("limit per name (bytes)", () => {
    const { h, state } = make({ heldMaxBytesPerName: 10 });
    const a = reg(h, 1, "alice");
    send(h, "alice", "aaaaaa");
    send(h, "alice", "bbbbbb");
    h.unregister({ id: a });
    expect(state.held.map((x) => x.message.text)).toEqual(["bbbbbb"]);
  });

  test("limit total", () => {
    const { h, state } = make({ heldMaxTotal: 2 });
    const a = reg(h, 1, "alice");
    const b = reg(h, 2, "bob");
    send(h, "alice", "a1");
    send(h, "bob", "b1");
    send(h, "alice", "a2");
    h.unregister({ id: a });
    h.unregister({ id: b });
    expect(state.held.map((x) => x.message.text).sort()).toEqual(["a2", "b1"]);
  });

  test("mesh: a replica that vanishes holds only delivered=0; a new copy of the name gets it", () => {
    const { h, state } = make();
    const now = new Date().toISOString();
    const remote = { id: "r1", name: "alice", pid: 5, hostname: "o", cwd: "/", git_root: null, tty: null, summary: "", registered_at: now, last_seen: now } as any;
    h.meshApplyPeers("brk-a", [remote]);
    send(h, "alice", "x");
    h.meshApplyPeers("brk-a", []);
    expect(state.held).toHaveLength(1);
    h.meshApplyPeers("brk-b", [{ ...remote, id: "r2" }]);
    expect(mine(state, "r2")).toHaveLength(1);
    expect(state.held).toHaveLength(0);
  });

  test("mesh: delivered=1 held is not handed to a replica", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "x");
    h.pollMessages({ id: a });
    h.unregister({ id: a });
    const now = new Date().toISOString();
    h.meshApplyPeers("brk-b", [{ id: "r2", name: "alice", pid: 5, hostname: "o", cwd: "/", git_root: null, tty: null, summary: "", registered_at: now, last_seen: now } as any]);
    expect(mine(state, "r2")).toHaveLength(0);
    expect(state.held).toHaveLength(1);
  });

  test("send to the old name stays 'Peer not found'", () => {
    const { h } = make();
    const a = reg(h, 1, "alice");
    h.unregister({ id: a });
    expect(send(h, "alice", "x").ok).toBe(false);
  });

  test("state file: held survives a restart; an old file without held loads", () => {
    const { h, state, dir } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "x");
    h.unregister({ id: a });
    state.saveNow();
    const { h: h2, state: s2 } = make({}, dir);
    s2.load();
    expect(s2.held).toHaveLength(1);
    const b = reg(h2, 2, "alice");
    expect(mine(s2, b)[0]).toMatchObject({ text: "x", from_id: "snd" });
    const { state: s3 } = make();
    s3.load();
    expect(s3.held).toEqual([]);
  });

  test("invariant: while a peer holds the name, held for it is empty", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "x");
    h.unregister({ id: a });
    reg(h, 2, "alice");
    expect(state.held.filter((x) => x.name === "alice")).toHaveLength(0);
  });
});

describe("broker-held-messages over a real broker (HTTP)", () => {
  test("unregister, restart the broker, register again with the same name: the unread arrives (also via /poll-messages)", async () => {
    const { startBroker } = await import("../src/index.js");
    mkdirSync(ROOT, { recursive: true });
    const dir = mkdtempSync(join(ROOT, "real-"));
    dirs.push(dir);
    const stateFile = join(dir, "broker.json");
    const boot = async () => {
      const b = await startBroker({ port: 0, bind: "127.0.0.1", token: "", id: "t", stateFile, discovery: false });
      const post = async (path: string, body: unknown) =>
        (await (await fetch(`http://127.0.0.1:${b.port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
      return { b, post };
    };
    const one = await boot();
    const a = await one.post("/register", { pid: 1, hostname: "h", cwd: "/", name: "alice" });
    const sent = await one.post("/send-message", { from_id: "snd", from_name: "sender", to: "alice", text: "hello" });
    await one.post("/unregister", { id: a.id });
    expect((await one.post("/send-message", { from_id: "snd", to: "alice", text: "z" })).ok).toBe(false);
    await one.b.close();
    const two = await boot();
    try {
      const b = await two.post("/register", { pid: 2, hostname: "h", cwd: "/", name: "alice" });
      const polled = await two.post("/poll-messages", { id: b.id });
      expect(polled.messages).toHaveLength(1);
      expect(polled.messages[0]).toMatchObject({ id: sent.message_id, from_id: "snd", from_name: "sender", text: "hello" });
    } finally {
      await two.b.close();
    }
  });
  test("the sender re-registering (new id) or leaving does not change id, from_id, sent_at, text of a held message", () => {
    vi.useFakeTimers();
    const { h, state } = make();
    const alice = reg(h, 1, "alice");
    const s1 = reg(h, 10, "sender");
    const r = h.sendMessage({ from_id: s1, from_name: "sender", to: "alice", text: "hi" }) as any;
    const before = { ...state.messages[0]! };
    h.unregister({ id: alice });
    expect(state.held).toHaveLength(1);
    // the sender registers again (same pid: a new id) and then its old id is gone
    const s2 = reg(h, 10, "sender");
    expect(s2).not.toBe(s1);
    vi.advanceTimersByTime(HEARTBEAT_TIMEOUT_MS + 1000);
    h.cleanStalePeers();
    const b = reg(h, 2, "alice");
    const got = mine(state, b);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: r.message_id, from_id: s1, sent_at: before.sent_at, text: "hi" });
    expect((h.pollMessages({ id: b }) as any).messages[0]).toMatchObject({ id: r.message_id, from_id: s1, sent_at: before.sent_at, text: "hi" });
  });
});

describe("broker-held-messages during NAME_PENDING (tasks 2.4)", () => {
  test("the old holder expires between the NAME_PENDING and the retry: the retry's register gets the held message, id kept", () => {
    vi.useFakeTimers();
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    h.streamOpened(a); // a live holder: its /events stream is open (not taken over fast)
    const r = send(h, "alice", "hello");
    const before = { ...state.messages[0]! };
    const pending = h.register({ pid: 2, hostname: "h", cwd: "/", name: "alice" }) as any;
    expect(pending).toMatchObject({ ok: false, code: NAME_PENDING });
    expect(state.held).toHaveLength(0); // the holder is still there: nothing is held yet
    // no heartbeat: the holder expires before the retry
    vi.advanceTimersByTime(HEARTBEAT_TIMEOUT_MS + 1000);
    h.cleanStalePeers();
    expect(state.peers.has(a)).toBe(false);
    expect(state.held).toHaveLength(1);
    const b = (h.register({ pid: 2, hostname: "h", cwd: "/", name: "alice" }) as any).id as string;
    expect(b).toBeDefined();
    expect(b).not.toBe(a);
    const got = mine(state, b);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: r.message_id, from_id: before.from_id, sent_at: before.sent_at, text: "hello", delivered: 0, acknowledged: 0 });
    expect(state.held.filter((x) => x.name === "alice")).toHaveLength(0);
  });

  test("the retry takes the holder's registration over: the id is kept, so the message is still on it and nothing is held", () => {
    vi.useFakeTimers();
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    const r = send(h, "alice", "hello");
    expect((h.register({ pid: 2, hostname: "h2", cwd: "/", name: "alice" }) as any).code).toBe(NAME_PENDING);
    expect(state.held).toHaveLength(0);
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.register({ pid: 2, hostname: "h2", cwd: "/", name: "alice" })).toEqual({ id: a });
    const got = mine(state, a);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: r.message_id, to_id: a, text: "hello" });
    expect(state.held).toHaveLength(0);
  });

  test("while a peer holds the name directly, held for it stays empty (pending, taken over, expired and re-registered)", () => {
    vi.useFakeTimers();
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    h.streamOpened(a);
    send(h, "alice", "x");
    h.register({ pid: 2, hostname: "h", cwd: "/", name: "alice" });
    expect(state.held.filter((x) => x.name === "alice")).toHaveLength(0);
    vi.advanceTimersByTime(HEARTBEAT_TIMEOUT_MS + 1000);
    h.cleanStalePeers();
    expect(state.held.filter((x) => x.name === "alice")).toHaveLength(1);
    const b = (h.register({ pid: 2, hostname: "h", cwd: "/", name: "alice" }) as any).id as string;
    expect([...state.peers.values()].some((p) => p.name === "alice" && p.id === b)).toBe(true);
    expect(state.held.filter((x) => x.name === "alice")).toHaveLength(0);
  });
});

describe("/relay-messages does not send held (tasks 2.6)", () => {
  test("relayUndelivered posts only the undelivered messages of live peers; held stays where it is", async () => {
    const bodies: any[] = [];
    const stub = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        bodies.push({ url: req.url, body: JSON.parse(body) });
        res.setHeader("content-type", "application/json");
        res.end('{"ok":true,"delivered":0,"queued":1,"dropped":0}');
      });
    });
    await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
    try {
      const { h, state } = make();
      const a = reg(h, 1, "alice");
      const c = reg(h, 3, "carol");
      send(h, "alice", "to the gone one");
      h.unregister({ id: a }); // alice's message is held
      send(h, "carol", "to carol");
      expect(state.held).toHaveLength(1);
      const r = await relayUndelivered(state, `http://127.0.0.1:${(stub.address() as { port: number }).port}`, "");
      expect(r).toEqual({ sent: 1, dropped: 0 });
      expect(bodies).toHaveLength(1);
      expect(bodies[0].url).toBe("/relay-messages");
      expect(bodies[0].body.messages.map((m: any) => m.text)).toEqual(["to carol"]);
      expect(state.held).toHaveLength(1);
      expect(state.held[0]).toMatchObject({ name: "alice", message: { text: "to the gone one" } });
      expect(mine(state, c)).toHaveLength(0);
    } finally {
      await new Promise((r) => stub.close(r));
    }
  });
});
