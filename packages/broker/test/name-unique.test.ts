import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HEARTBEAT_TIMEOUT_MS, NAME_PENDING, NAME_PENDING_RETRY_MS, NAME_TAKEN } from "@unagents/messenger-protocol";
import { BrokerHandlers, NAME_PENDING_RETRY_REPLICA_MS } from "../src/handlers.js";
import { BrokerState } from "../src/state.js";

const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];

function make() {
  mkdirSync(ROOT, { recursive: true });
  const dir = mkdtempSync(join(ROOT, "name-"));
  dirs.push(dir);
  return new BrokerHandlers(new BrokerState(join(dir, "broker.json")), { id: "me" });
}

afterEach(() => {
  vi.useRealTimers();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("name uniqueness, broker side (design 00 chapter 7)", () => {
  test("constants", () => {
    expect(NAME_PENDING).toBe("NAME_PENDING");
    expect(NAME_TAKEN).toBe("NAME_TAKEN");
    expect(NAME_PENDING_RETRY_MS).toBe(20000);
  });

  test("register: a live holder gives NAME_PENDING; its heartbeat makes the retry NAME_TAKEN", () => {
    vi.useFakeTimers();
    const h = make();
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
    h.streamOpened(a.id); // a live holder: its /events stream is open (a silent one is taken over fast)
    const r1 = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" }) as any;
    expect(r1).toMatchObject({ ok: false, code: NAME_PENDING, retry_after_ms: NAME_PENDING_RETRY_MS });
    expect(r1.id).toBeUndefined();
    vi.advanceTimersByTime(15000);
    expect(h.heartbeat({ id: a.id }).ok).toBe(true);
    vi.advanceTimersByTime(5000);
    const r2 = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" }) as any;
    expect(r2).toMatchObject({ ok: false, code: NAME_TAKEN });
    expect(h.listPeers({ scope: "all" } as any).map((p) => p.id)).toEqual([a.id]);
  });

  test("register: no heartbeat until the retry = the previous id is handed over with the new values", () => {
    vi.useFakeTimers();
    const h = make();
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
    expect((h.register({ pid: 2, hostname: "h2", cwd: "/b", name: "x" }) as any).code).toBe(NAME_PENDING);
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    const r = h.register({ pid: 2, hostname: "h2", cwd: "/b", name: "x" }) as any;
    expect(r).toEqual({ id: a.id });
    const peers = h.listPeers({ scope: "all" } as any);
    expect(peers).toHaveLength(1);
    expect(peers[0]).toMatchObject({ id: a.id, name: "x", pid: 2, hostname: "h2", cwd: "/b" });
  });

  test("taking over replaces the previous holder's protocols and summary with the requester's", () => {
    vi.useFakeTimers();
    const h = make();
    const old = { name: "old-proto", version: "1.0.0", hash: "a".repeat(64) };
    const neu = { name: "new-proto", version: "1.0.0", hash: "b".repeat(64) };
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x", summary: "old", protocols: [old] }) as any;
    h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x", summary: "new", protocols: [neu] });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x", summary: "new", protocols: [neu] })).toEqual({ id: a.id });
    const peers = (h as unknown as { state: BrokerState }).state.peers;
    expect(peers.get(a.id)).toMatchObject({ summary: "new", protocols: [neu] });
    // a retry without protocols leaves none of the previous holder's
    const c = h.register({ pid: 3, hostname: "h", cwd: "/c", name: "y", summary: "c-old", protocols: [old] }) as any;
    h.register({ pid: 4, hostname: "h", cwd: "/d", name: "y" });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.register({ pid: 4, hostname: "h", cwd: "/d", name: "y" })).toEqual({ id: c.id });
    expect(peers.get(c.id)!.summary).toBe("");
    expect(peers.get(c.id)!.protocols).toBeUndefined();
    // set-name: the requester's own summary and protocols, not the holder's
    const d = h.register({ pid: 5, hostname: "h", cwd: "/e", name: "z", summary: "d-old", protocols: [old] }) as any;
    const e = h.register({ pid: 6, hostname: "h", cwd: "/f", name: "e", summary: "e-own" }) as any;
    expect(h.setName({ id: e.id, name: "z" })).toMatchObject({ code: NAME_PENDING });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.setName({ id: e.id, name: "z" })).toEqual({ ok: true, id: d.id });
    expect(peers.get(d.id)!.summary).toBe("e-own");
    expect(peers.get(d.id)!.protocols).toBeUndefined();
  });

  test("a retry sooner than retry_after_ms is still pending", () => {
    vi.useFakeTimers();
    const h = make();
    h.streamOpened((h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any).id);
    h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" });
    vi.advanceTimersByTime(5000);
    const r = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" }) as any;
    expect(r).toMatchObject({ code: NAME_PENDING, retry_after_ms: NAME_PENDING_RETRY_MS - 5000 });
  });

  test("a dead holder or a new name does not wait; the same process re-registering does not wait", () => {
    const h = make();
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
    expect((h.register({ pid: 2, hostname: "h", cwd: "/b", name: "y" }) as any).id).toBeTruthy();
    expect((h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any).id).toBeTruthy();
    expect((h.register({ pid: 3, hostname: "h", cwd: "/c" }) as any).id).toBeTruthy();
    expect(a.id).toBeTruthy();
  });

  test("set-name: pending, then take over (the requester's id is replaced by the holder's)", () => {
    vi.useFakeTimers();
    const h = make();
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
    const b = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "b" }) as any;
    expect(h.setName({ id: b.id, name: "x" })).toMatchObject({ ok: false, code: NAME_PENDING });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.setName({ id: b.id, name: "x" })).toEqual({ ok: true, id: a.id });
    const peers = h.listPeers({ scope: "all" } as any);
    expect(peers).toHaveLength(1);
    expect(peers[0]).toMatchObject({ id: a.id, name: "x", pid: 2, cwd: "/b" });
  });

  test("set-name takeover: the requester's unacked messages and watches move to the inherited id, no peer_down for its old id, its old stream closes", () => {
    vi.useFakeTimers();
    mkdirSync(ROOT, { recursive: true });
    const dir = mkdtempSync(join(ROOT, "name-"));
    dirs.push(dir);
    const state = new BrokerState(join(dir, "broker.json"));
    const removed: string[] = [];
    const h = new BrokerHandlers(state, { id: "me", onPeerRemoved: (id) => removed.push(id) });
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
    const b = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "b" }) as any;
    const w = h.register({ pid: 3, hostname: "h", cwd: "/w", name: "w" }) as any;
    const v = h.register({ pid: 4, hostname: "h", cwd: "/v", name: "v" }) as any;
    h.watch({ id: w.id, target: b.id }); // watches the requester
    h.watch({ id: v.id, target: a.id }); // watches the previous holder
    h.watch({ id: b.id, target: v.id }); // the requester watches
    const queued = h.sendMessage({ from_id: w.id, from_name: "w", to: b.id, text: "queued" }) as any;
    const delivered = h.sendMessage({ from_id: w.id, from_name: "w", to: b.id, text: "unacked" }) as any;
    h.pollMessages({ id: b.id }); // the second one counts as delivered now, both unacked
    const acked = h.sendMessage({ from_id: w.id, from_name: "w", to: b.id, text: "acked" }) as any;
    h.pollMessages({ id: b.id });
    h.acknowledgeMessages({ id: b.id, message_ids: [acked.message_id] });
    expect(h.setName({ id: b.id, name: "x" })).toMatchObject({ code: NAME_PENDING });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.setName({ id: b.id, name: "x" })).toEqual({ ok: true, id: a.id });
    expect(removed).toEqual([a.id, b.id]); // the previous holder's stream of a.id (形80), then the requester's old id
    // unacked messages now wait for the inherited id, to be told again on its stream
    const moved = state.messages.filter((m) => m.to_id === a.id);
    expect(moved.map((m) => m.id).sort()).toEqual([queued.message_id, delivered.message_id].sort());
    expect(moved.every((m) => m.delivered === 0)).toBe(true);
    expect(state.messages.some((m) => m.to_id === b.id && m.acknowledged === 0)).toBe(false);
    // no peer_down to anyone
    expect(state.messages.some((m) => m.mode === "peer_down")).toBe(false);
    // watches: on the requester -> on the inherited id; on the previous holder stay; the requester's own -> inherited id
    expect(state.watches).toEqual(
      expect.arrayContaining([
        { watcher_id: w.id, target_id: a.id },
        { watcher_id: v.id, target_id: a.id },
        { watcher_id: a.id, target_id: v.id },
      ])
    );
    expect(state.watches).toHaveLength(3);
  });

  test("set-name takeover: watches the previous holder made are dropped; the new process gets no peer_down for them", () => {
    vi.useFakeTimers();
    mkdirSync(ROOT, { recursive: true });
    const dir = mkdtempSync(join(ROOT, "name-"));
    dirs.push(dir);
    const state = new BrokerState(join(dir, "broker.json"));
    const h = new BrokerHandlers(state, { id: "me" });
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
    const b = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "b" }) as any;
    const w = h.register({ pid: 3, hostname: "h", cwd: "/w", name: "w" }) as any;
    const v = h.register({ pid: 4, hostname: "h", cwd: "/v", name: "v" }) as any;
    h.watch({ id: a.id, target: w.id }); // the previous holder watches w
    h.watch({ id: a.id, target: b.id }); // the previous holder watches the requester
    h.watch({ id: v.id, target: a.id }); // v watches the previous holder
    h.watch({ id: b.id, target: v.id }); // the requester watches v
    expect(h.setName({ id: b.id, name: "x" })).toMatchObject({ code: NAME_PENDING });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.setName({ id: b.id, name: "x" })).toEqual({ ok: true, id: a.id });
    expect(state.watches).toEqual([
      { watcher_id: v.id, target_id: a.id },
      { watcher_id: a.id, target_id: v.id },
    ]);
    // w leaves: the new process under the inherited id was not watching it
    expect(h.unregister({ id: w.id } as any)).toBeTruthy();
    expect(state.messages.some((m) => m.mode === "peer_down")).toBe(false);
  });

  test("set-name: the holder's heartbeat gives NAME_TAKEN; setting one's own name does not wait", () => {
    vi.useFakeTimers();
    const h = make();
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
    const b = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "b" }) as any;
    expect(h.setName({ id: b.id, name: "x" })).toMatchObject({ code: NAME_PENDING });
    h.heartbeat({ id: a.id });
    expect(h.setName({ id: b.id, name: "x" })).toMatchObject({ ok: false, code: NAME_TAKEN });
    expect(h.setName({ id: a.id, name: "x" })).toEqual({ ok: true });
  });

  test("a mesh replica counts; the holder's heartbeat time its origin syncs drops the mark (形89)", () => {
    vi.useFakeTimers();
    const h = make();
    const now = new Date().toISOString();
    const replica = { id: "r1", name: "x", pid: 7, hostname: "o", cwd: "/r", git_root: null, tty: null, summary: "", registered_at: now, last_seen: now };
    h.meshApplyPeers("other", [replica as any]);
    expect(h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" })).toMatchObject({ code: NAME_PENDING, retry_after_ms: NAME_PENDING_RETRY_REPLICA_MS });
    // a sync alone (heartbeat time not after the mark) does not drop it
    vi.advanceTimersByTime(1000);
    h.meshApplyPeers("other", [replica as any]);
    expect(h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" })).toMatchObject({ code: NAME_PENDING });
    h.meshApplyPeers("other", [{ ...replica, last_seen: new Date().toISOString() } as any]);
    expect((h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" }) as any).code).toBe(NAME_TAKEN);
  });

  test("a replica taken over here stays a direct peer when its origin syncs the same id again", () => {
    vi.useFakeTimers();
    const h = make();
    const now = new Date().toISOString();
    const replica = { id: "r1", name: "x", pid: 7, hostname: "o", cwd: "/r", git_root: null, tty: null, summary: "", registered_at: now, last_seen: now };
    h.meshApplyPeers("other", [replica as any]);
    expect((h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" }) as any).code).toBe(NAME_PENDING);
    vi.advanceTimersByTime(NAME_PENDING_RETRY_REPLICA_MS);
    expect(h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" })).toEqual({ id: "r1" });
    h.meshApplyPeers("other", [replica as any]);
    const peers = (h as unknown as { state: BrokerState }).state.peers;
    // the origin's copy did not come back: the only holder of the name is the taken-over direct peer
    expect([...peers.values()].filter((p) => p.name === "x").map((p) => ({ id: p.id, pid: p.pid, origin: p.origin }))).toEqual([{ id: "r1", pid: 2, origin: undefined }]);
    expect(peers.get("r1")).toMatchObject({ pid: 2, hostname: "h", cwd: "/b" });
    expect(peers.get("r1")!.origin).toBeUndefined();
    expect(h.heartbeat({ id: "r1" })).toMatchObject({ ok: true });
  });

  function withState() {
    mkdirSync(ROOT, { recursive: true });
    const dir = mkdtempSync(join(ROOT, "name-"));
    dirs.push(dir);
    const state = new BrokerState(join(dir, "broker.json"));
    return { state, h: new BrokerHandlers(state, { id: "me" }) };
  }

  test("形81: takeover (register and set-name) re-announces the previous holder's unacked messages", () => {
    vi.useFakeTimers();
    for (const via of ["register", "set-name"] as const) {
      const { state, h } = withState();
      const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
      const s = h.register({ pid: 9, hostname: "h", cwd: "/s", name: "s" }) as any;
      h.sendMessage({ from_id: s.id, to: a.id, text: "hi" } as any);
      for (const m of h.undeliveredFor(a.id)) h.markDelivered(m);
      expect(h.undeliveredFor(a.id)).toHaveLength(0);
      if (via === "register") {
        h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" });
        vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
        expect(h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" })).toEqual({ id: a.id });
      } else {
        const b = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "b" }) as any;
        h.setName({ id: b.id, name: "x" });
        vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
        expect(h.setName({ id: b.id, name: "x" })).toEqual({ ok: true, id: a.id });
      }
      expect(h.undeliveredFor(a.id).map((m) => m.text)).toEqual(["hi"]);
      expect(state.messages.filter((m) => m.to_id === a.id)).toHaveLength(1);
    }
  });

  test("形83: register takeover keeps watches on the holder and drops the holder's own watches", () => {
    vi.useFakeTimers();
    const { state, h } = withState();
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
    const w = h.register({ pid: 3, hostname: "h", cwd: "/w", name: "w" }) as any;
    const v = h.register({ pid: 4, hostname: "h", cwd: "/v", name: "v" }) as any;
    h.watch({ id: a.id, target: w.id });
    h.watch({ id: v.id, target: a.id });
    h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" })).toEqual({ id: a.id });
    expect(state.watches).toEqual([{ watcher_id: v.id, target_id: a.id }]);
    h.unregister({ id: w.id } as any);
    expect(state.messages.some((m) => m.mode === "peer_down")).toBe(false);
  });

  test("形85: a holder past the heartbeat timeout is dropped like the sweep; the request gets a new id", () => {
    vi.useFakeTimers();
    const { state, h } = withState();
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any;
    const v = h.register({ pid: 4, hostname: "h", cwd: "/v", name: "v" }) as any;
    h.watch({ id: v.id, target: a.id });
    vi.advanceTimersByTime(HEARTBEAT_TIMEOUT_MS + 1000);
    h.heartbeat({ id: v.id });
    const r = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" }) as any;
    expect(r.id).toBeDefined();
    expect(r.id).not.toBe(a.id);
    expect(state.peers.has(a.id)).toBe(false);
    expect([...state.peers.values()].filter((p) => p.name === "x")).toHaveLength(1);
    expect(state.messages.filter((m) => m.mode === "peer_down" && m.to_id === v.id)).toHaveLength(1);
  });

  test("形86: a mark older than twice retry_after_ms is dropped on the next check; retry_after_ms stays positive", () => {
    vi.useFakeTimers();
    const { h } = withState();
    h.streamOpened((h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as any).id);
    expect(h.register({ pid: 2, hostname: "h", cwd: "/b", name: "x" })).toMatchObject({ code: NAME_PENDING });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS + 1);
    // another request while the first request's mark (past its wait, not retried) is still there: positive wait
    const r1 = h.register({ pid: 3, hostname: "h", cwd: "/c", name: "x" }) as any;
    expect(r1.code).toBe(NAME_PENDING);
    expect(r1.retry_after_ms).toBeGreaterThan(0);
    // it waits out the mark's life (twice retry_after_ms from the mark), not 1 ms over and over
    expect(r1.retry_after_ms).toBe(NAME_PENDING_RETRY_MS - 1);
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    // the first request never retried: past twice the wait its mark is gone, the next request gets a fresh full wait
    const r2 = h.register({ pid: 3, hostname: "h", cwd: "/c", name: "x" }) as any;
    expect(r2).toMatchObject({ code: NAME_PENDING, retry_after_ms: NAME_PENDING_RETRY_MS });
  });

  test("形82: heartbeat and /events with another process's pid@hostname are unknown peer; without them, id only", () => {
    vi.useFakeTimers();
    const { h } = withState();
    const a = h.register({ pid: 1, hostname: "h1", cwd: "/a", name: "x" }) as any;
    h.register({ pid: 2, hostname: "h2", cwd: "/b", name: "x" });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.register({ pid: 2, hostname: "h2", cwd: "/b", name: "x" })).toEqual({ id: a.id });
    // the previous process (pid 1 @ h1) still holds the id
    expect(h.heartbeat({ id: a.id, pid: 1, hostname: "h1" })).toEqual({ ok: false, error: "unknown peer (re-register)" });
    expect(h.streamOpened(a.id, 1, "h1")).toBe(false);
    expect(h.heartbeat({ id: a.id, pid: 2, hostname: "h2" })).toMatchObject({ ok: true });
    expect(h.streamOpened(a.id, 2, "h2")).toBe(true);
    // an old client without pid / hostname: id only, as before
    expect(h.heartbeat({ id: a.id })).toMatchObject({ ok: true });
    expect(h.streamOpened(a.id)).toBe(true);
    // the previous process registers again: NAME_PENDING, the new holder is alive -> NAME_TAKEN (形72 stops it)
    expect(h.register({ pid: 1, hostname: "h1", cwd: "/a", name: "x" })).toMatchObject({ code: NAME_PENDING });
    h.heartbeat({ id: a.id, pid: 2, hostname: "h2" });
    expect(h.register({ pid: 1, hostname: "h1", cwd: "/a", name: "x" })).toMatchObject({ code: NAME_TAKEN });
  });
});

describe("takeover records (design 形97)", () => {
  function makeAt(dir: string, meshPeerTtlMs?: number) {
    return new BrokerHandlers(new BrokerState(join(dir, "broker.json")), { id: "me", ...(meshPeerTtlMs ? { meshPeerTtlMs } : {}) });
  }
  function takeOver(h: BrokerHandlers) {
    const a = h.register({ pid: 1, hostname: "h", cwd: "/a", name: "x" }) as { id: string };
    const b = h.register({ pid: 2, hostname: "h", cwd: "/b", name: "y" }) as { id: string };
    expect(h.setName({ id: b.id, name: "x" })).toMatchObject({ code: NAME_PENDING });
    vi.advanceTimersByTime(NAME_PENDING_RETRY_MS);
    expect(h.setName({ id: b.id, name: "x" })).toEqual({ ok: true, id: a.id });
    return { a: a.id, b: b.id };
  }
  function newDir() {
    mkdirSync(ROOT, { recursive: true });
    const dir = mkdtempSync(join(ROOT, "taken-"));
    dirs.push(dir);
    return dir;
  }

  test("(1) moved and taken_at survive a broker restart", () => {
    vi.useFakeTimers();
    const dir = newDir();
    const h = makeAt(dir);
    const { a, b } = takeOver(h);
    (h as unknown as { state: BrokerState }).state.saveNow();
    const st = new BrokerState(join(dir, "broker.json"));
    st.load();
    const t = new BrokerHandlers(st, { id: "me" }).meshTakeovers();
    expect(t.moved).toEqual([{ from: b, to: a, at: expect.any(String) }]);
    expect(Object.keys(t.taken_at ?? {})).toEqual([a]);
  });

  test("(3)(4) kept for the longer of 10 min and meshPeerTtlMs, pruned by the sweep without mesh", () => {
    vi.useFakeTimers();
    const h = makeAt(newDir());
    takeOver(h);
    const hb = () => (h as unknown as { state: BrokerState }).state.peers.forEach((p) => h.heartbeat({ id: p.id }));
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(55_000);
      hb();
    }
    h.cleanStalePeers();
    const st = (h as unknown as { state: BrokerState }).state;
    expect(st.moves).toHaveLength(1);
    expect(st.takenAt.size).toBe(1);
    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(55_000);
      hb();
    }
    h.cleanStalePeers();
    expect(st.moves).toEqual([]);
    expect(st.takenAt.size).toBe(0);

    const long = makeAt(newDir(), 30 * 60_000);
    takeOver(long);
    const ls = (long as unknown as { state: BrokerState }).state;
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(55_000);
      ls.peers.forEach((p) => long.heartbeat({ id: p.id }));
    }
    long.cleanStalePeers();
    expect(ls.moves).toHaveLength(1);
    expect(long.meshTakeovers().moved).toHaveLength(1);
  });
});
