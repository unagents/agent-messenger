import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PEER_DOWN_MODE, type Message, type PeerDownNotice } from "@unagents/messenger-protocol";
import { startBroker, type BrokerHandle } from "../src/index.js";
import { BrokerHandlers } from "../src/handlers.js";
import { BrokerState } from "../src/state.js";
const idOf = (r: { id: string } | { ok: false; code: string }): string => {
  if ("ok" in r) throw new Error(`register failed: ${r.code}`);
  return r.id;
};

const TOKEN = "watch-token";

const dirs: string[] = [];
const brokers: BrokerHandle[] = [];

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "messenger-watch-"));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** Handlers over a memory-only state. */
function bare() {
  const state = new BrokerState(join(tmp(), "broker.json"));
  state.scheduleSave = () => {};
  const handlers = new BrokerHandlers(state, { id: "broker-x" });
  const join_ = (name: string, pid: number) => idOf(handlers.register({ pid, hostname: "host-" + name, cwd: "/w", name }));
  const stale = (peerId: string) => {
    state.peers.get(peerId)!.last_seen = new Date(Date.now() - 120_000).toISOString();
  };
  const inbox = (peerId: string): Message[] => handlers.pollMessages({ id: peerId }).messages;
  return { state, handlers, join: join_, stale, inbox };
}

describe("wait ledger (/watch, /unwatch)", () => {
  test("watch by name and by id; the same pair is held once; unwatch removes it", () => {
    const { state, handlers, join } = bare();
    const a = join("alpha", 1);
    const b = join("beta", 2);
    expect(handlers.watch({ id: a, target: "beta" })).toEqual({ ok: true, target_id: b, target_name: "beta" });
    expect(handlers.watch({ id: a, target: b })).toEqual({ ok: true, target_id: b, target_name: "beta" });
    expect(state.watches).toEqual([{ watcher_id: a, target_id: b }]);
    expect(handlers.unwatch({ id: a, target: "beta" })).toEqual({ ok: true, removed: 1 });
    expect(state.watches).toEqual([]);
    expect(handlers.unwatch({ id: a, target: b })).toEqual({ ok: true, removed: 0 });
  });

  test("an unknown or ambiguous target is the same error as /send-message", () => {
    const { handlers, join } = bare();
    const a = join("alpha", 1);
    join("twin", 2);
    // 0.14.0: a second live "twin" can no longer register here (name uniqueness); it comes as a mesh replica
    const now = new Date().toISOString();
    handlers.meshApplyPeers("other", [{ id: "twin3", name: "twin", pid: 3, hostname: "o", cwd: "/", git_root: null, tty: null, summary: "", registered_at: now, last_seen: now } as any]);
    const missing = handlers.watch({ id: a, target: "nobody" });
    expect(missing).toEqual(handlers.sendMessage({ from_id: a, to: "nobody", text: "x" }));
    expect(missing.ok).toBe(false);
    const ambiguous = handlers.watch({ id: a, target: "twin" });
    expect(ambiguous).toEqual(handlers.sendMessage({ from_id: a, to: "twin", text: "x" }));
    expect(ambiguous.ok).toBe(false);
  });

  test("(a) a reply from the target drops the entry without a notice; a ping does not", () => {
    const { state, handlers, join, inbox } = bare();
    const a = join("alpha", 1);
    const b = join("beta", 2);
    handlers.watch({ id: a, target: b });
    handlers.sendMessage({ from_id: b, from_name: "beta", to: a, text: "", mode: "ping" });
    expect(state.watches).toHaveLength(1);
    handlers.sendMessage({ from_id: b, from_name: "beta", to: a, text: "done" });
    expect(state.watches).toEqual([]);
    handlers.unregister({ id: b });
    expect(inbox(a).filter((m) => m.mode === PEER_DOWN_MODE)).toEqual([]);
  });

  test("(b) unwatch, then the target leaves: no notice", () => {
    const { handlers, join, inbox } = bare();
    const a = join("alpha", 1);
    const b = join("beta", 2);
    handlers.watch({ id: a, target: b });
    handlers.unwatch({ id: a, target: b });
    handlers.unregister({ id: b });
    expect(inbox(a)).toEqual([]);
  });

  test("(c) the watcher leaves: the entry is dropped silently", () => {
    const { state, handlers, join } = bare();
    const a = join("alpha", 1);
    const b = join("beta", 2);
    handlers.watch({ id: a, target: b });
    handlers.unregister({ id: a });
    expect(state.watches).toEqual([]);
    expect(state.messages).toEqual([]);
  });

  test("(d) the target unregisters: one peer_down notice with reason \"unregistered\"", () => {
    const { state, handlers, join, inbox } = bare();
    const a = join("alpha", 1);
    const b = join("beta", 2);
    handlers.watch({ id: a, target: "beta" });
    handlers.watch({ id: a, target: "beta" });
    const lastSeen = state.peers.get(b)!.last_seen;
    handlers.unregister({ id: b });
    expect(state.watches).toEqual([]);
    const got = inbox(a);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ mode: "peer_down", from_id: b, from_name: "beta", to_id: a, delivered: 1 });
    const notice = JSON.parse(got[0]!.text) as PeerDownNotice;
    expect(notice).toEqual({ reason: "unregistered", target_id: b, target_name: "beta", last_seen: lastSeen });
    // the same name registering again is a new peer: the ledger is not restored
    join("beta", 2);
    expect(state.watches).toEqual([]);
  });

  test("(d) the target times out (cleanStalePeers): reason \"timeout\"", () => {
    const { state, handlers, join, stale, inbox } = bare();
    const a = join("alpha", 1);
    const b = join("beta", 2);
    handlers.watch({ id: a, target: b });
    stale(b);
    handlers.cleanStalePeers();
    expect(state.watches).toEqual([]);
    const got = inbox(a);
    expect(got).toHaveLength(1);
    expect((JSON.parse(got[0]!.text) as PeerDownNotice).reason).toBe("timeout");
  });

  test("(d) both sides stale at once: the watcher gets nothing (it is gone too)", () => {
    const { state, handlers, join, stale } = bare();
    const a = join("alpha", 1);
    const b = join("beta", 2);
    handlers.watch({ id: a, target: b });
    stale(a);
    stale(b);
    handlers.cleanStalePeers();
    expect(state.watches).toEqual([]);
    expect(state.messages).toEqual([]);
  });

  test("(d) mesh: a replicated target dropped by its origin's sync notifies the local watcher", () => {
    const { state, handlers, join, inbox } = bare();
    const a = join("alpha", 1);
    const now = new Date().toISOString();
    const remote = { id: "remote01", name: "far", pid: 9, hostname: "h2", cwd: "/", git_root: null, tty: null, summary: "", registered_at: now, last_seen: now };
    handlers.meshApplyPeers("broker-y", [remote]);
    expect(handlers.watch({ id: a, target: "far" })).toEqual({ ok: true, target_id: "remote01", target_name: "far" });
    handlers.meshApplyPeers("broker-y", []);
    expect(state.watches).toEqual([]);
    const got = inbox(a);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ mode: "peer_down", from_id: "remote01", from_name: "far" });
  });

  test("(a) mesh: a reply forwarded from another broker (meshAccept) drops the entry without a notice", () => {
    const { state, handlers, join, inbox } = bare();
    const a = join("alpha", 1);
    const now = new Date().toISOString();
    const remote = { id: "remote01", name: "far", pid: 9, hostname: "h2", cwd: "/", git_root: null, tty: null, summary: "", registered_at: now, last_seen: now };
    handlers.meshApplyPeers("broker-y", [remote]);
    handlers.watch({ id: a, target: "far" });
    const fwd: Message = { id: 41, from_id: "remote01", from_name: "far", to_id: a, text: "answer", mode: "pull", sent_at: now, delivered: 0, acknowledged: 0 };
    expect(handlers.meshAccept("broker-y", [fwd])).toEqual([41]);
    expect(state.watches).toEqual([]);
    handlers.meshApplyPeers("broker-y", []);
    expect(inbox(a).map((m) => m.mode)).toEqual(["pull"]);
  });

  test("(d) re-registration with the same pid and hostname gives the watcher an \"unregistered\" notice", () => {
    const { state, handlers, join, inbox } = bare();
    const a = join("alpha", 1);
    const b = join("beta", 2);
    handlers.watch({ id: a, target: b });
    const b2 = join("beta", 2);
    expect(b2).not.toBe(b);
    expect(state.watches).toEqual([]);
    const got = inbox(a);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ mode: "peer_down", from_id: b });
    expect((JSON.parse(got[0]!.text) as PeerDownNotice).reason).toBe("unregistered");
  });

  test("a peer cannot watch itself; a message to itself leaves its other entries alone", () => {
    const { state, handlers, join, inbox } = bare();
    const a = join("alpha", 1);
    const b = join("beta", 2);
    expect(handlers.watch({ id: a, target: a })).toEqual({ ok: false, error: "cannot watch yourself" });
    expect(handlers.watch({ id: a, target: "alpha" })).toEqual({ ok: false, error: "cannot watch yourself" });
    expect(state.watches).toEqual([]);
    handlers.watch({ id: a, target: b });
    expect(handlers.sendMessage({ from_id: a, from_name: "alpha", to: a, text: "note" }).ok).toBe(true);
    expect(state.watches).toEqual([{ watcher_id: a, target_id: b }]);
    expect(inbox(a).map((m) => m.text)).toEqual(["note"]);
  });

  test("load drops saved pairs whose watcher or target is not a peer", () => {
    const file = join(tmp(), "broker.json");
    const s1 = new BrokerState(file);
    s1.scheduleSave = () => {};
    const h1 = new BrokerHandlers(s1, {});
    const a = idOf(h1.register({ pid: 1, hostname: "h", cwd: "/", name: "alpha" }));
    const b = idOf(h1.register({ pid: 2, hostname: "h", cwd: "/", name: "beta" }));
    h1.watch({ id: a, target: b });
    s1.watches.push({ watcher_id: "gone0001", target_id: b }, { watcher_id: a, target_id: "gone0002" });
    s1.saveNow();
    const s2 = new BrokerState(file);
    s2.load();
    expect(s2.watches).toEqual([{ watcher_id: a, target_id: b }]);
  });

  test("ledger survives a restart (saved with the state file)", () => {
    const file = join(tmp(), "broker.json");
    const s1 = new BrokerState(file);
    s1.scheduleSave = () => {};
    const h1 = new BrokerHandlers(s1, {});
    const a = idOf(h1.register({ pid: 1, hostname: "h", cwd: "/", name: "alpha" }));
    const b = idOf(h1.register({ pid: 2, hostname: "h", cwd: "/", name: "beta" }));
    h1.watch({ id: a, target: b });
    s1.saveNow();
    const s2 = new BrokerState(file);
    s2.load();
    expect(s2.watches).toEqual([{ watcher_id: a, target_id: b }]);
  });

  test("HTTP: /watch and /unwatch need the token and answer like the other POST routes", async () => {
    const b = await startBroker({ port: 0, bind: "127.0.0.1", token: TOKEN, id: "watch-broker", stateFile: join(tmp(), "broker.json"), discovery: false });
    brokers.push(b);
    const url = `http://127.0.0.1:${b.port}`;
    const post = async (path: string, body: unknown, token: string | null = TOKEN) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as any };
    };
    const a = (await post("/register", { pid: 1, hostname: "h", cwd: "/", name: "alpha" })).body.id;
    const t = (await post("/register", { pid: 2, hostname: "h", cwd: "/", name: "beta" })).body.id;
    expect((await post("/watch", { id: a, target: "beta" }, null)).status).toBe(401);
    expect((await post("/watch", { id: a, target: "beta" })).body).toEqual({ ok: true, target_id: t, target_name: "beta" });
    expect((await post("/watch", { id: a, target: "ghost" })).body.ok).toBe(false);
    expect((await post("/unwatch", { id: a, target: t })).body).toEqual({ ok: true, removed: 1 });
    await post("/watch", { id: a, target: t });
    await post("/unregister", { id: t });
    const polled = (await post("/poll-messages", { id: a })).body.messages as Message[];
    expect(polled.map((m) => m.mode)).toEqual(["peer_down"]);
  });
});
