/**
 * peer-registration spec (openspec publish-core-module), the scenarios the 0.14.0 cross-check found missing or partial:
 * 1 (no /set-name after connect), 4 (set_name: NAME_PENDING then NAME_TAKEN), 5 (a broker without the name spec),
 * 6 (close() during the wait: timer stopped, no retry), 10 (a takeover while a heartbeat re-registration is queued
 * keeps the inherited id's unacknowledged message). A fake broker (brokerClient seam) and a tiny /events server.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentMessenger, loadConfig } from "../../core/src/index.js";
import { cfgEnv, eventsServer, fakeBroker, noLog, until } from "../../core/test/helpers/fake-broker.js";
import type { LogEntry } from "../../core/test/helpers/fake-broker.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const c of cleanups.splice(0)) await c();
});

async function setup(over: Parameters<typeof fakeBroker>[2] = {}, opts: { heartbeatIntervalMs?: number; name?: string } = {}) {
  const log: LogEntry[] = [];
  const srv = await eventsServer(log);
  const b = fakeBroker(srv.url, log, over);
  const config = { ...loadConfig(cfgEnv), ...(opts.heartbeatIntervalMs ? { heartbeatIntervalMs: opts.heartbeatIntervalMs } : {}) };
  const m = new AgentMessenger({ env: cfgEnv, log: noLog, name: opts.name, config, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 600_000 } });
  cleanups.push(async () => {
    await m.close();
    await srv.close();
  });
  return { log, srv, b, m };
}

const pending = (ms: number) => ({ ok: false, code: "NAME_PENDING", error: "NAME_PENDING: held", retry_after_ms: ms });

describe("peer-registration spec", () => {
  it("scenario 1: set_name('my-server') then connect(): the first /register carries the name and no /set-name is sent", async () => {
    const { b, m } = await setup();
    await m.set_name("my-server");
    await m.connect();
    expect(b.bodies("/register")).toHaveLength(1);
    expect(b.bodies("/register")[0]).toMatchObject({ name: "my-server" });
    expect(b.routes()).not.toContain("/set-name");
  });

  it("scenario 4: set_name under NAME_PENDING, then NAME_TAKEN on the retry: set_name fails with NAME_TAKEN", async () => {
    let n = 0;
    const { b, m } = await setup({
      "/set-name": () => (++n === 1 ? pending(10) : { ok: false, code: "NAME_TAKEN", error: "NAME_TAKEN: held by a live peer" }),
    });
    await m.connect();
    await expect(m.set_name("y")).rejects.toMatchObject({ code: "NAME_TAKEN" });
    expect(b.bodies("/set-name")).toHaveLength(2);
    expect(m.peer.id).toBe("me");
  });

  it("scenario 5: a broker without the name spec (0.13) registers a duplicate name at once, no wait", async () => {
    let n = 0;
    const { b, m } = await setup({ "/register": () => ({ id: `id${++n}` }) }, { name: "dup" });
    const t0 = Date.now();
    await m.connect();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(b.bodies("/register")).toHaveLength(1);
    expect(b.bodies("/register")[0]).toMatchObject({ name: "dup" });
    // a second peer with the very same name is answered the same way (no NAME_PENDING / NAME_TAKEN)
    const second = await setup({ "/register": () => ({ id: `id${++n}` }) }, { name: "dup" });
    await second.m.connect();
    expect(second.m.peer.id).not.toBe(m.peer.id);
    expect(second.b.bodies("/register")).toHaveLength(1);
  });

  it("scenario 6: close() in connect()'s NAME_PENDING wait: ABORTED, the wait timer is stopped, no retry follows", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const { b, m } = await setup({ "/register": pending(60_000) }, { name: "x" });
    const c = m.connect();
    c.catch(() => {});
    await until(() => b.routes().includes("/register"));
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1); // the wait
    await m.close();
    await expect(c).rejects.toMatchObject({ code: "ABORTED" });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(b.bodies("/register")).toHaveLength(1);
  });

  it("scenario 10: a takeover finishing behind a queued heartbeat re-registration: no /register, the inherited id's unacknowledged message is delivered and acknowledged", async () => {
    let releaseSetName: (v: unknown) => void = () => {};
    let served = false;
    const { b, m } = await setup(
      {
        "/register": { id: "a" },
        "/heartbeat": (body: { id: string }) => (body.id === "b" ? { ok: true } : { ok: false, error: "unknown peer" }),
        "/set-name": () => new Promise((r) => (releaseSetName = r)),
        // the message sits at the broker for the inherited id "b"
        "/poll-messages": (body: { id: string }) =>
          body.id === "b" && !served
            ? ((served = true), { messages: [{ id: 7, from_id: "x1", from_name: "xx", text: "kept", sent_at: "2026-12-01T00:00:00Z", mode: "pull" }] })
            : { messages: [] },
      },
      { heartbeatIntervalMs: 20 }
    );
    const got: string[] = [];
    m.on("message", (e: { text?: string }) => void got.push(String(e.text)));
    await m.connect();
    const sn = m.set_name("bob");
    await until(() => b.routes().includes("/set-name"));
    await new Promise((r) => setTimeout(r, 80)); // heartbeat ticks queue a re-registration behind set_name
    releaseSetName({ ok: true, id: "b" });
    await sn;
    await until(() => b.bodies("/acknowledge-messages").length > 0);
    expect(b.bodies("/register")).toHaveLength(1); // only the first
    expect(m.peer.id).toBe("b");
    expect(got).toEqual(["kept"]);
    expect(b.bodies("/acknowledge-messages")).toContainEqual({ id: "b", message_ids: [7] });
  });
});
