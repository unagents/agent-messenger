import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request, type ClientRequest, type IncomingMessage, type Server } from "node:http";
import { HEARTBEAT_TIMEOUT_MS, PEER_DOWN_MODE, type PeerDownNotice } from "@unagents/messenger-protocol";
import { BrokerHandlers } from "../src/handlers.js";
import { BrokerState } from "../src/state.js";
import { EventHub } from "../src/events.js";
const idOf = (r: { id: string } | { ok: false; code: string }): string => {
  if ("ok" in r) throw new Error(`register failed: ${r.code}`);
  return r.id;
};

const dirs: string[] = [];
const servers: Server[] = [];
const reqs: ClientRequest[] = [];

afterEach(async () => {
  while (reqs.length) reqs.pop()!.destroy();
  while (servers.length) {
    const s = servers.pop()!;
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  vi.useRealTimers();
});

/** Handlers + EventHub behind a bare /events server; Date is faked so the sweep can be run "later". */
async function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const d = mkdtempSync(join(tmpdir(), "messenger-flag-"));
  dirs.push(d);
  const state = new BrokerState(join(d, "b.json"));
  state.scheduleSave = () => {};
  const handlers = new BrokerHandlers(state, { id: "broker-x" });
  const hub = new EventHub({ id: "broker-x", version: "test", keepaliveMs: 60_000 });
  hub.attach(handlers);
  const server = createServer((req, res) => {
    const id = new URL(req.url!, "http://x").searchParams.get("id") ?? "";
    if (!handlers.streamOpened(id)) {
      res.writeHead(404).end();
      return;
    }
    hub.open(id, res);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const join_ = (name: string, pid: number) => idOf(handlers.register({ pid, hostname: "h", cwd: "/w", name }));
  /** Open /events for `id`; resolves once the first bytes (hello) arrived. */
  const open = (id: string) =>
    new Promise<{ req: ClientRequest; res: IncomingMessage; closed: Promise<void> }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: `/events?id=${id}` }, (res) => {
        const closed = new Promise<void>((r) => res.on("close", () => r()));
        res.once("data", () => resolve({ req, res, closed }));
      });
      reqs.push(req);
      req.on("error", () => {});
      req.on("error", reject);
      req.end();
    });
  const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const peerDowns = (watcher: string) =>
    state.messages.filter((m) => m.to_id === watcher && m.mode === PEER_DOWN_MODE).map((m) => JSON.parse(m.text) as PeerDownNotice);
  return { state, handlers, open, join: join_, advance, peerDowns };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};

describe("disconnect flag (/events closed)", () => {
  test("close sets the flag; the peer stays listed; no peer_down", async () => {
    const { state, handlers, open, join, peerDowns } = await setup();
    const a = join("alpha", 1);
    const w = join("watcher", 2);
    handlers.watch({ id: w, target: a });
    const s = await open(a);
    expect(handlers.disconnectedSince(a)).toBeUndefined();
    s.req.destroy();
    await until(() => handlers.disconnectedSince(a) !== undefined);
    expect(handlers.disconnectedSince(a)).toBe(Date.now());
    handlers.cleanStalePeers();
    expect(state.peers.has(a)).toBe(true);
    expect(handlers.listPeers({ scope: "all" } as never).map((p) => p.id)).toContain(a);
    expect(peerDowns(w)).toEqual([]);
  });

  test("reconnect within 60 s clears the flag; with heartbeats the peer is never dropped", async () => {
    const { state, handlers, open, join, advance, peerDowns } = await setup();
    const a = join("alpha", 1);
    const w = join("watcher", 2);
    handlers.watch({ id: w, target: a });
    const s1 = await open(a);
    s1.req.destroy();
    await until(() => handlers.disconnectedSince(a) !== undefined);
    advance(HEARTBEAT_TIMEOUT_MS - 1_000);
    await open(a);
    expect(handlers.disconnectedSince(a)).toBeUndefined();
    for (let i = 0; i < 10; i++) {
      advance(30_000);
      handlers.heartbeat({ id: a });
      handlers.heartbeat({ id: w });
      handlers.cleanStalePeers();
    }
    expect(state.peers.has(a)).toBe(true);
    expect(peerDowns(w)).toEqual([]);
  });

  test.each([false, true])("no reconnect for 60 s: the sweep drops the peer, one peer_down(timeout) (heartbeats: %s)", async (beats) => {
    const { state, handlers, open, join, advance, peerDowns } = await setup();
    const a = join("alpha", 1);
    const w = join("watcher", 2);
    handlers.watch({ id: w, target: a });
    const s = await open(a);
    s.req.destroy();
    await until(() => handlers.disconnectedSince(a) !== undefined);
    advance(30_000);
    if (beats) handlers.heartbeat({ id: a });
    handlers.heartbeat({ id: w });
    handlers.cleanStalePeers();
    expect(state.peers.has(a)).toBe(true);
    expect(peerDowns(w)).toEqual([]);
    advance(30_000);
    if (beats) handlers.heartbeat({ id: a });
    handlers.heartbeat({ id: w });
    handlers.cleanStalePeers();
    expect(state.peers.has(a)).toBe(false);
    expect(handlers.disconnectedSince(a)).toBeUndefined();
    advance(30_000);
    handlers.heartbeat({ id: w });
    handlers.cleanStalePeers();
    expect(peerDowns(w)).toEqual([expect.objectContaining({ reason: "timeout", target_id: a })]);
  });

  test("the old stream closed by the same peer's reconnect sets no flag", async () => {
    const { handlers, open, join } = await setup();
    const a = join("alpha", 1);
    const s1 = await open(a);
    await open(a);
    await s1.closed;
    await new Promise((r) => setTimeout(r, 50));
    expect(handlers.disconnectedSince(a)).toBeUndefined();
  });

  test("a peer that never opens /events gets no flag and is judged by last_seen only", async () => {
    const { state, handlers, join, advance, peerDowns } = await setup();
    const a = join("alpha", 1);
    const w = join("watcher", 2);
    handlers.watch({ id: w, target: a });
    for (let i = 0; i < 4; i++) {
      advance(30_000);
      handlers.heartbeat({ id: a });
      handlers.heartbeat({ id: w });
      handlers.cleanStalePeers();
    }
    expect(handlers.disconnectedSince(a)).toBeUndefined();
    expect(state.peers.has(a)).toBe(true);
    advance(HEARTBEAT_TIMEOUT_MS + 1_000);
    handlers.heartbeat({ id: w });
    handlers.cleanStalePeers();
    expect(state.peers.has(a)).toBe(false);
    expect(peerDowns(w)).toEqual([expect.objectContaining({ reason: "timeout", target_id: a })]);
  });

  test("a flagged peer that unregisters: one peer_down(unregistered), no flag left, no later timeout", async () => {
    const { handlers, open, join, advance, peerDowns } = await setup();
    const a = join("alpha", 1);
    const w = join("watcher", 2);
    handlers.watch({ id: w, target: a });
    const s = await open(a);
    s.req.destroy();
    await until(() => handlers.disconnectedSince(a) !== undefined);
    handlers.unregister({ id: a });
    expect(handlers.disconnectedSince(a)).toBeUndefined();
    advance(HEARTBEAT_TIMEOUT_MS + 30_000);
    handlers.heartbeat({ id: w });
    handlers.cleanStalePeers();
    expect(peerDowns(w)).toEqual([expect.objectContaining({ reason: "unregistered", target_id: a })]);
  });
});
