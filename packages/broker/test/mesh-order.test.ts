import { afterEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MeshSyncRequest, Peer } from "@unagents/messenger-protocol";
import { BrokerHandlers, type MeshSnapped } from "../src/handlers.js";
import { Mesh } from "../src/mesh.js";
import { BrokerState } from "../src/state.js";

// Issue #10: a `/mesh/sync` request is built (peer list included) when the round starts, but a connect issued just
// before the other broker listens can complete ~90ms late. The other broker has meanwhile taken a newer list from the
// answer to its own request; the late, older list then replaced it and the replica was dropped as "timeout"
// (peer_down to its watchers). These tests fix the order of arrival instead of waiting for the race.

const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];
const servers: Server[] = [];

function make(id: string) {
  mkdirSync(ROOT, { recursive: true });
  const d = mkdtempSync(join(ROOT, "mesh-order-"));
  dirs.push(d);
  const state = new BrokerState(join(d, "broker.json"));
  return { h: new BrokerHandlers(state, { id }), state };
}
const reg = (h: BrokerHandlers, pid: number, name: string) => (h.register({ pid, hostname: "h", cwd: "/", name }) as any).id as string;
/** What `Mesh.syncWith` sends: the sender's list as of now, stamped. */
const request = (from: string, h: BrokerHandlers): MeshSyncRequest & MeshSnapped => ({ from, peers: h.meshLocalPeers(), messages: [], ...h.meshSnap() });
const noticesFor = (state: BrokerState, id: string) => state.messages.filter((m) => m.to_id === id);

afterEach(async () => {
  while (servers.length) await new Promise((r) => servers.pop()!.close(r));
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("mesh: an older peer list never replaces a newer one (issue #10)", () => {
  test("a request built before the peer registered arrives after a newer list: the replica and its watch stay", () => {
    const a = make("a");
    const b = make("b");
    const w = reg(b.h, 201, "w");
    const late = request("a", a.h); // built while A had no peer; still on its way
    const p = reg(a.h, 101, "p");
    b.h.meshSync(request("a", a.h)); // the newer list gets there first
    expect(b.state.peers.get(p)?.origin).toBe("a");
    expect(b.h.watch({ id: w, target: p })).toMatchObject({ ok: true });

    const answer = b.h.meshSync(late);

    expect(b.state.peers.get(p)?.origin).toBe("a");
    expect(noticesFor(b.state, w)).toEqual([]);
    // the late request is still answered with B's current list
    expect(answer.peers.map((x) => x.id)).toEqual([w]);
  });

  test("a newer list still replaces wholesale: a peer A dropped is gone on B", () => {
    const a = make("a");
    const b = make("b");
    const w = reg(b.h, 201, "w");
    const p = reg(a.h, 101, "p");
    b.h.meshSync(request("a", a.h));
    expect(b.h.watch({ id: w, target: p })).toMatchObject({ ok: true });
    a.h.unregister({ id: p });

    b.h.meshSync(request("a", a.h));

    expect(b.state.peers.has(p)).toBe(false);
    expect(noticesFor(b.state, w)).toHaveLength(1);
  });

  test("lists without a stamp (older broker) are applied in arrival order, as before", () => {
    const a = make("a");
    const b = make("b");
    const strip = ({ snap: _snap, ...rest }: MeshSyncRequest & MeshSnapped): MeshSyncRequest => rest;
    const late = strip(request("a", a.h));
    const p = reg(a.h, 101, "p");
    b.h.meshSync(strip(request("a", a.h)));
    expect(b.state.peers.has(p)).toBe(true);

    b.h.meshSync(late);

    expect(b.state.peers.has(p)).toBe(false);
  });

  test("a restarted origin (new run, count starts over) is not mistaken for an old list", () => {
    const a1 = make("a");
    const b = make("b");
    const p = reg(a1.h, 101, "p");
    for (let i = 0; i < 5; i++) a1.h.meshSnap();
    b.h.meshSync(request("a", a1.h));
    expect(b.state.peers.has(p)).toBe(true);

    const a2 = make("a"); // same broker id, fresh process: no peers yet
    b.h.meshSync(request("a", a2.h));

    expect(b.state.peers.has(p)).toBe(false);
  });

  test("answer path: an answer older than a list already applied is not applied by Mesh", async () => {
    const b = make("b");
    const w = reg(b.h, 201, "w");
    const now = new Date().toISOString();
    const p: Peer = { id: "pppppppp", name: "p", pid: 101, hostname: "ha", cwd: "/", git_root: null, tty: null, summary: "", registered_at: now, last_seen: now };
    const answers = [
      { id: "a", peers: [p], accepted: [], snap: { boot: "run-1", n: 5 } },
      { id: "a", peers: [], accepted: [], snap: { boot: "run-1", n: 3 } }, // built earlier, answered later
      { id: "a", peers: [], accepted: [], snap: { boot: "run-1", n: 6 } },
    ];
    const srv = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(answers.shift()));
      });
    });
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const mesh = new Mesh({ id: "b", token: "", handlers: b.h, urls: () => [url], intervalMs: 60_000 });

    await mesh.syncOnce();
    expect(b.state.peers.get(p.id)?.origin).toBe("a");
    expect(b.h.watch({ id: w, target: p.id })).toMatchObject({ ok: true });

    await mesh.syncOnce();
    expect(mesh.linkUp(url)).toBe(true);
    expect(b.state.peers.get(p.id)?.origin).toBe("a");
    expect(noticesFor(b.state, w)).toEqual([]);

    await mesh.syncOnce();
    expect(b.state.peers.has(p.id)).toBe(false);
    expect(noticesFor(b.state, w)).toHaveLength(1);
  });
});
