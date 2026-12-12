import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrokerHandlers } from "../src/handlers.js";
import { BrokerState } from "../src/state.js";

/** 0.14.3 (b): `lastReq` / `streamOpen` (fast takeover memory) are dropped with the peer in movePeer and in the mesh copy path. */
const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];

function make() {
  mkdirSync(ROOT, { recursive: true });
  const dir = mkdtempSync(join(ROOT, "namerc-"));
  dirs.push(dir);
  const state = new BrokerState(join(dir, "broker.json"));
  return { h: new BrokerHandlers(state, { id: "me" }), state };
}

afterEach(() => {
  vi.useRealTimers();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const reg = (h: BrokerHandlers, pid: number, name?: string) => h.register({ pid, hostname: "h", cwd: "/w", ...(name ? { name } : {}) }) as any;
const mem = (h: BrokerHandlers, id: string) => ({ lastReq: (h as any).lastReq.has(id), streamOpen: (h as any).streamOpen.has(id) });

describe("fast takeover memory is dropped with the peer (0.14.3 b)", () => {
  test("set_name takeover (movePeer): the moved-from id leaves lastReq and streamOpen", () => {
    vi.useFakeTimers();
    const { h } = make();
    const a = reg(h, 1, "x");
    h.streamOpened(a.id);
    h.streamClosed(a.id); // killed
    vi.advanceTimersByTime(2000);
    const b = reg(h, 2);
    h.streamOpened(b.id);
    expect(mem(h, b.id)).toEqual({ lastReq: true, streamOpen: true });
    expect(h.setName({ id: b.id, name: "x" })).toEqual({ ok: true, id: a.id });
    expect(mem(h, b.id)).toEqual({ lastReq: false, streamOpen: false });
  });

  test("mesh: a direct peer that becomes the origin's copy leaves lastReq and streamOpen", () => {
    const { h, state } = make();
    const a = reg(h, 1, "x");
    h.streamOpened(a.id);
    expect(mem(h, a.id)).toEqual({ lastReq: true, streamOpen: true });
    const peer = { ...state.peers.get(a.id)! };
    h.meshApplyPeers("other", [peer], undefined, { [a.id]: new Date(Date.now() + 60_000).toISOString() });
    expect(state.peers.get(a.id)?.origin).toBe("other");
    expect(mem(h, a.id)).toEqual({ lastReq: false, streamOpen: false });
  });
});
