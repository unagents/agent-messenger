/**
 * Name uniqueness on the client side (0.14.0, design 00 chapter 7): NAME_PENDING waits `retry_after_ms` and sends
 * the same request again; the retry's id (a taken-over registration) becomes this peer's id; NAME_TAKEN fails
 * with its code. A fake broker (no process, no socket).
 */
import { NAME_PENDING, NAME_PENDING_RETRY_MS, NAME_TAKEN } from "@unagents/messenger-protocol";
import { describe, expect, it } from "vitest";
import { CodedError, createPeerState, postWithNameRetry, registerPeer } from "../../core/src/peer.js";

const noLog = () => {};

function fakeBroker(answers: unknown[]) {
  const calls: { route: string; body: unknown }[] = [];
  return {
    calls,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    post: (async (route: string, body: unknown) => {
      calls.push({ route, body });
      return answers.shift();
    }) as any,
  };
}

describe("NAME_PENDING wait: stopped by a signal (form 47)", () => {
  it("an abort during the wait ends it with ABORTED and sends no second request", async () => {
    const b = fakeBroker([{ ok: false, code: NAME_PENDING, retry_after_ms: 60_000, error: "pending" }, { id: "never" }]);
    const ac = new AbortController();
    const peer = createPeerState({ name: "x", hostname: "h", cwd: "/" });
    const never = () => new Promise<void>(() => {});
    const p = registerPeer(b, peer, noLog, undefined, never, ac.signal);
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: "ABORTED" });
    expect(b.calls).toHaveLength(1);
    expect(peer.id).toBeNull();
  });

  it("an already aborted signal sends nothing", async () => {
    const b = fakeBroker([{ id: "x" }]);
    const ac = new AbortController();
    ac.abort();
    await expect(postWithNameRetry(() => b.post("/set-name", {}), noLog, undefined, ac.signal)).rejects.toBeInstanceOf(CodedError);
    expect(b.calls).toHaveLength(0);
  });

  it("the default sleep's timer is cleared on abort (an aborted wait does not delay the exit)", async () => {
    const b = fakeBroker([{ ok: false, code: NAME_PENDING, retry_after_ms: 60_000, error: "pending" }]);
    const ac = new AbortController();
    const cleared: unknown[] = [];
    const orig = globalThis.clearTimeout;
    globalThis.clearTimeout = ((t: Parameters<typeof clearTimeout>[0]) => {
      cleared.push(t);
      return orig(t);
    }) as typeof clearTimeout;
    try {
      const p = postWithNameRetry(() => b.post("/set-name", {}), noLog, undefined, ac.signal);
      await new Promise((r) => setTimeout(r, 10));
      ac.abort();
      await expect(p).rejects.toMatchObject({ code: "ABORTED" });
      expect(cleared.length).toBeGreaterThanOrEqual(1);
    } finally {
      globalThis.clearTimeout = orig;
    }
  });

  it("ABORTED and CodedError are exported from the core package", async () => {
    const core = await import("../../core/src/index.js");
    expect(core.ABORTED).toBe("ABORTED");
    expect(new core.CodedError("m", core.ABORTED)).toBeInstanceOf(CodedError);
  });
});

describe("registerPeer: name uniqueness", () => {
  it("takes over the name: waits retry_after_ms, sends the same request again, uses the returned id", async () => {
    const b = fakeBroker([
      { ok: false, code: NAME_PENDING, retry_after_ms: 1234, error: `${NAME_PENDING}: the name "x" is in use; retry after 1234 ms` },
      { id: "prev-holder-id" },
    ]);
    const waits: number[] = [];
    const peer = createPeerState({ name: "x", hostname: "h", cwd: "/" });
    await registerPeer(b, peer, noLog, undefined, async (ms) => void waits.push(ms));
    expect(waits).toEqual([1234]);
    expect(b.calls).toHaveLength(2);
    expect(b.calls[1]).toEqual(b.calls[0]);
    expect(peer.id).toBe("prev-holder-id");
  });

  it("NAME_TAKEN fails with the code, and the message does not double the code", async () => {
    const b = fakeBroker([
      { ok: false, code: NAME_PENDING, retry_after_ms: 5, error: `${NAME_PENDING}: in use` },
      { ok: false, code: NAME_TAKEN, error: `${NAME_TAKEN}: the name "x" is held by a live peer` },
    ]);
    const peer = createPeerState({ name: "x", hostname: "h", cwd: "/" });
    const err = await registerPeer(b, peer, noLog, undefined, async () => {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CodedError);
    expect((err as CodedError).code).toBe(NAME_TAKEN);
    expect((err as Error).message).toBe(`register failed: ${NAME_TAKEN}: the name "x" is held by a live peer`);
    expect(peer.id).toBeNull();
  });

  it("re-registration (the auto re-register path calls registerPeer again) waits on NAME_PENDING; no retry_after_ms = NAME_PENDING_RETRY_MS", async () => {
    const b = fakeBroker([{ id: "first" }, { ok: false, code: NAME_PENDING, error: `${NAME_PENDING}: in use` }, { id: "second" }]);
    const waits: number[] = [];
    const peer = createPeerState({ name: "x", hostname: "h", cwd: "/" });
    const sleep = async (ms: number) => void waits.push(ms);
    await registerPeer(b, peer, noLog, undefined, sleep);
    expect(peer.id).toBe("first");
    await registerPeer(b, peer, noLog, undefined, sleep);
    expect(waits).toEqual([NAME_PENDING_RETRY_MS]);
    expect(peer.id).toBe("second");
  });

  it("set-name answers go through the same wait (takeover id returned on the retry)", async () => {
    const b = fakeBroker([{ ok: false, code: NAME_PENDING, retry_after_ms: 7, error: "x" }, { ok: true, id: "taken" }]);
    const waits: number[] = [];
    const r = await postWithNameRetry(() => b.post("/set-name", { id: "me", name: "x" }), noLog, async (ms) => void waits.push(ms));
    expect(waits).toEqual([7]);
    expect(r).toEqual({ ok: true, id: "taken" });
  });
});
