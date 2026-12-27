/**
 * core stage 2, unit 2 (design 5.2, 5.16 `state`, 形72): LinkState and the `state` event. A fake broker client for
 * the HTTP routes and a raw TCP server for /events (hello).
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { AgentMessenger } from "../../core/src/index.js";
import type { LinkStateEvent } from "../../core/src/index.js";

const noLog = () => {};
const cfgEnv = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off" };
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await tick(10);
  }
}

async function eventsServer() {
  const socks = new Set<Socket>();
  const server = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => {
      s.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
      const t = '{"type":"hello","broker_id":"f","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":60000}\n';
      s.write(`${Buffer.byteLength(t).toString(16)}\r\n${t}\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    drop: () => {
      for (const x of socks) x.destroy();
      socks.clear();
    },
    close: () =>
      new Promise<void>((r) => {
        for (const x of socks) x.destroy();
        server.close(() => r());
      }),
  };
}

function fakeBroker(url: string, answer: (route: string, body: unknown) => unknown) {
  const calls: { route: string; body: unknown }[] = [];
  return {
    calls,
    setUrl: () => {},
    getUrl: () => url,
    health: async () => ({ status: "ok", features: ["events"] }),
    post: (async (route: string, body: unknown) => {
      calls.push({ route, body });
      return answer(route, body);
    }) as never,
  };
}

describe("unit 2: LinkState and the state event", () => {
  it("idle → starting → connected → reconnecting (lost stream) → connected → closed", async () => {
    const srv = await eventsServer();
    const b = fakeBroker(srv.url, (route) => (route === "/register" ? { id: "a" } : { ok: true }));
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 2000, reconnectMinMs: 30, reconnectMaxMs: 30 } });
    const seen: LinkStateEvent[] = [];
    m.on("state", (e) => {
      seen.push(e);
    });
    expect(m.state()).toEqual({ state: "idle", error: null });
    try {
      await m.connect();
      expect(m.state().state).toBe("connected");
      srv.drop();
      await until(() => seen.some((e) => e.state === "reconnecting"));
      const rec = seen.find((e) => e.state === "reconnecting");
      expect(rec?.error?.code).toBe("STREAM_LOST");
      await until(() => seen.at(-1)?.state === "connected");
    } finally {
      await m.close();
      await srv.close();
    }
    expect(m.state().state).toBe("closed");
    const states = seen.map((e) => e.state);
    expect(states[0]).toBe("starting");
    expect(states[1]).toBe("connected");
    expect(states.at(-1)).toBe("closed");
  });

  it("a failed start goes back to idle with its error", async () => {
    const b = fakeBroker("http://127.0.0.1:1", (route) => (route === "/register" ? { ok: false, error: "unauthorized", code: "UNAUTHORIZED" } : { ok: true }));
    b.health = async () => ({ status: "ok", features: [] }); // old broker: BROKER_TOO_OLD at step 3
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never });
    const seen: string[] = [];
    m.on("state", (e) => {
      seen.push(e.state);
    });
    await expect(m.connect()).rejects.toMatchObject({ code: "BROKER_TOO_OLD" });
    expect(seen).toEqual(["starting", "idle"]);
    expect(m.state().error?.code).toBe("BROKER_TOO_OLD");
  });

  it("形72: the automatic re-registration losing the name ends in failed (NAME_TAKEN), no retry", async () => {
    const srv = await eventsServer();
    let regs = 0;
    const b = fakeBroker(srv.url, (route) => {
      if (route === "/register") return ++regs === 1 ? { id: "a" } : { ok: false, code: "NAME_TAKEN", error: "name taken" };
      if (route === "/heartbeat") return { ok: false, error: "unknown peer" };
      return { ok: true };
    });
    const m = new AgentMessenger({
      env: cfgEnv,
      log: noLog,
      name: "me",
      brokerClient: b as never,
      config: { ...(await import("../../core/src/index.js")).loadConfig(cfgEnv), heartbeatIntervalMs: 30 },
      streamTiming: { keepaliveTimeoutMs: 2000 },
    });
    const failed: LinkStateEvent[] = [];
    m.on("state", (e) => {
      if (e.state === "failed") failed.push(e);
    });
    try {
      await m.connect();
      await until(() => failed.length > 0);
      await tick(120);
      expect(failed).toHaveLength(1);
      expect(failed[0].error?.code).toBe("NAME_TAKEN");
      expect(m.state().state).toBe("failed");
      expect(regs).toBe(2); // no retry after NAME_TAKEN
    } finally {
      await m.close();
      await srv.close();
    }
  });

  it("on: the latest handler is outermost; next() calls the one inside; the returned function removes it", async () => {
    const b = fakeBroker("http://127.0.0.1:1", () => ({ ok: true }));
    b.health = async () => ({ status: "ok", features: [] });
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never });
    const order: string[] = [];
    m.on("state", (e) => {
      order.push(`inner:${e.state}`);
    });
    const offOuter = m.on("state", (e, next) => {
      order.push(`outer:${e.state}`);
      if (e.state === "idle") next();
    });
    await expect(m.connect()).rejects.toBeTruthy();
    expect(order).toEqual(["outer:starting", "outer:idle", "inner:idle"]);
    offOuter();
    order.length = 0;
    await m.close();
    expect(order).toEqual(["inner:closed"]);
  });
});
