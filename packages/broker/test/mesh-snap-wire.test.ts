import { afterEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MeshSyncRequest, Peer } from "@unagents/messenger-protocol";
import { BrokerHandlers } from "../src/handlers.js";
import { BrokerState } from "../src/state.js";

// Issue #10, wire side: the `snap` of `/mesh/sync` is written by hand here (no call to `meshSnap()` on the sender),
// so a broker that stops comparing `snap` fails on the order expectations below, not on a missing method.

const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];

function make(id: string) {
  mkdirSync(ROOT, { recursive: true });
  const d = mkdtempSync(join(ROOT, "mesh-snap-wire-"));
  dirs.push(d);
  const state = new BrokerState(join(d, "broker.json"));
  return { h: new BrokerHandlers(state, { id }), state };
}
const now = new Date().toISOString();
const P: Peer = { id: "pppppppp", name: "p", pid: 101, hostname: "ha", cwd: "/", git_root: null, tty: null, summary: "", registered_at: now, last_seen: now };
const list = (peers: Peer[], snap?: unknown): MeshSyncRequest => ({ from: "a", peers, messages: [], ...(snap === undefined ? {} : { snap }) }) as MeshSyncRequest;

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("mesh: `snap` on the wire (issue #10)", () => {
  test("same boot: a lower n is not applied, a higher n is", () => {
    const b = make("b");
    b.h.meshSync(list([P], { boot: "run-1", n: 5 }));
    expect(b.state.peers.get(P.id)?.origin).toBe("a");

    b.h.meshSync(list([], { boot: "run-1", n: 3 }));
    expect(b.state.peers.get(P.id)?.origin).toBe("a");

    b.h.meshSync(list([], { boot: "run-1", n: 6 }));
    expect(b.state.peers.has(P.id)).toBe(false);
  });

  test("same boot, equal n: applied (only a lower n is held back)", () => {
    const b = make("b");
    b.h.meshSync(list([P], { boot: "run-1", n: 5 }));
    b.h.meshSync(list([], { boot: "run-1", n: 5 }));
    expect(b.state.peers.has(P.id)).toBe(false);
  });

  test("another boot with a lower n: applied (the sender restarted)", () => {
    const b = make("b");
    b.h.meshSync(list([P], { boot: "run-1", n: 5 }));
    b.h.meshSync(list([], { boot: "run-2", n: 1 }));
    expect(b.state.peers.has(P.id)).toBe(false);
  });

  test.each([
    ["no snap", undefined],
    ["null", null],
    ["a string", "run-1"],
    ["empty boot", { boot: "", n: 1 }],
    ["n is NaN", { boot: "run-1", n: Number.NaN }],
    ["n is a string", { boot: "run-1", n: "1" }],
    ["n missing", { boot: "run-1" }],
  ])("a list whose snap is not valid (%s) is applied in arrival order", (_name, snap) => {
    const b = make("b");
    b.h.meshSync(list([P], { boot: "run-1", n: 5 }));
    expect(b.state.peers.has(P.id)).toBe(true);

    expect(() => b.h.meshSync(list([], snap))).not.toThrow();
    expect(b.state.peers.has(P.id)).toBe(false);

    // The list without a valid snap did not replace the record (run-1, 5): a lower n of that run is still held back.
    b.h.meshSync(list([P], { boot: "run-1", n: 3 }));
    expect(b.state.peers.has(P.id)).toBe(false);
  });

  test("a list that was not applied does not move the record: the next higher n still applies", () => {
    const b = make("b");
    b.h.meshSync(list([], { boot: "run-1", n: 5 }));
    b.h.meshSync(list([P], { boot: "run-1", n: 2 })); // held back
    expect(b.state.peers.has(P.id)).toBe(false);
    // Had the held-back list moved the record to 2, this one (4 > 2) would be applied.
    b.h.meshSync(list([P], { boot: "run-1", n: 4 }));
    expect(b.state.peers.has(P.id)).toBe(false);
    b.h.meshSync(list([P], { boot: "run-1", n: 6 }));
    expect(b.state.peers.get(P.id)?.origin).toBe("a");
  });

  test("every answer carries a snap: one boot per run, n grows by one per list", () => {
    const b = make("b");
    const r1 = b.h.meshSync(list([]));
    const r2 = b.h.meshSync(list([], { boot: "run-1", n: 1 }));
    expect(typeof r1.snap?.boot).toBe("string");
    expect(r1.snap!.boot.length).toBeGreaterThan(0);
    expect(r2.snap!.boot).toBe(r1.snap!.boot);
    expect(r2.snap!.n).toBe(r1.snap!.n + 1);
  });
});
