/**
 * core-connection spec (0.14.1 W3b): scenarios 2, 5 (node face), 6, 12, 19, 21, 23, 24 of the spec's order.
 * Fake broker client, a raw /events server whose hello can be held back, fake timers where a timer is checked.
 * The bun faces of 3, 4, 5 are in scripts/bun-udp-discovery.ts.
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { Socket as UdpSocket } from "node:dgram";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ABORTED, AgentMessenger, CodedError, loadConfig } from "../src/index.js";
import type { LinkStateEvent } from "../src/index.js";
import { discoverBrokers } from "../src/resolve.js";
import { cfgEnv, fakeBroker, noLog, until } from "./helpers/fake-broker.js";
import type { LogEntry } from "./helpers/fake-broker.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const c of cleanups.splice(0)) await c();
});

/** /events server: holds the hello until release(); drop() cuts every connection */
async function holdServer() {
  const socks = new Set<Socket>();
  const waiting: Socket[] = [];
  let hold = true;
  const hello = (s: Socket) => {
    s.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
    const t = '{"type":"hello","broker_id":"f","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":600000}\n';
    s.write(`${Buffer.byteLength(t).toString(16)}\r\n${t}\r\n`);
  };
  const server = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => (hold ? waiting.push(s) : hello(s)));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const srv = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    opened: () => waiting.length,
    release: () => {
      hold = false;
      for (const s of waiting.splice(0)) hello(s);
    },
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
  cleanups.push(srv.close);
  return srv;
}

function make(srv: { url: string }, over: Parameters<typeof fakeBroker>[2] = {}, extra: { keepaliveTimeoutMs?: number } = {}) {
  const log: LogEntry[] = [];
  const b = fakeBroker(srv.url, log, over);
  const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: extra.keepaliveTimeoutMs ?? 600_000, reconnectMinMs: 30, reconnectMaxMs: 30 } });
  cleanups.push(() => m.close());
  return { b, m, log };
}

describe("1/2: hello gate", () => {
  it("2: connect() does not resolve and state() stays starting until hello", async () => {
    const srv = await holdServer();
    const { m } = make(srv);
    let done = false;
    const p = m.connect().then(() => (done = true));
    await until(() => srv.opened() > 0);
    await new Promise((r) => setTimeout(r, 50));
    expect(done).toBe(false);
    expect(m.state().state).toBe("starting");
    srv.release();
    await p;
    expect(m.state().state).toBe("connected");
  });
});

describe("23: state events", () => {
  it("connect() emits exactly {starting, error null} then {connected, error null}", async () => {
    const srv = await holdServer();
    srv.release();
    const { m } = make(srv);
    const seen: LinkStateEvent[] = [];
    m.on("state", (e) => {
      seen.push(e);
    });
    await m.connect();
    expect(seen).toEqual([
      { state: "starting", error: null },
      { state: "connected", error: null },
    ]);
    expect(m.state()).toEqual({ state: "connected", error: null });
  });
});

describe("12: connect() after a failure", () => {
  it("state() is idle with the error, and the new connect() starts again from the first step", async () => {
    const srv = await holdServer();
    srv.release();
    const { b, m } = make(srv);
    let healthCalls = 0;
    let fail = true;
    b.health = (async () => {
      healthCalls++;
      if (fail) return null;
      return { status: "ok", features: ["events"] };
    }) as never;
    await expect(m.connect()).rejects.toMatchObject({ code: "BROKER_UNREACHABLE" });
    expect(m.state().state).toBe("idle");
    expect(m.state().error?.code).toBe("BROKER_UNREACHABLE");
    expect(b.routes()).not.toContain("/register");
    const before = healthCalls;
    expect(before).toBeGreaterThan(0);
    fail = false;
    await m.connect();
    expect(healthCalls).toBeGreaterThan(before); // the reachability step ran again
    expect(b.routes()).toContain("/register");
    expect(m.state().state).toBe("connected");
  });
});

describe("19: connect() called twice during start", () => {
  it("a second connect() starts nothing new; aborting the second signal does not stop the start", async () => {
    const srv = await holdServer();
    const { b, m } = make(srv);
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = m.connect({ signal: c1.signal });
    const p2 = m.connect({ signal: c2.signal });
    expect(p2).toBe(p1); // the same Promise object
    await until(() => srv.opened() > 0);
    c2.abort();
    await new Promise((r) => setTimeout(r, 30));
    expect(m.state().state).toBe("starting");
    srv.release();
    await Promise.all([p1, p2]);
    expect(m.state().state).toBe("connected");
    expect(b.routes().filter((r) => r === "/register")).toHaveLength(1);
  });
});

describe("21: close() during connect()", () => {
  it("the connect() rejects with ABORTED, the wait-for-hello timer is stopped and state is closed", async () => {
    const srv = await holdServer();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const { m } = make(srv, {}, { keepaliveTimeoutMs: 600_000 });
    const p = m.connect();
    const settled = p.then(
      () => null,
      (e: unknown) => e
    );
    await vi.waitFor(() => expect(srv.opened()).toBeGreaterThan(0), { interval: 5 });
    await m.close();
    const err = await settled;
    expect(err).toBeInstanceOf(CodedError);
    expect((err as CodedError).code).toBe(ABORTED);
    expect((err as CodedError).message.startsWith(`${ABORTED}: `)).toBe(true);
    expect(m.state().state).toBe("closed");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("24: broker drops and returns", () => {
  it("reconnecting then connected; a message queued meanwhile is not lost", async () => {
    const srv = await holdServer();
    srv.release();
    let queued: unknown[] = [];
    const { b, m } = make(srv, {
      "/poll-messages": () => ({ messages: queued.splice(0) }),
      "/get-buffered-messages": () => ({ messages: queued.splice(0) }),
    });
    const states: string[] = [];
    m.on("state", (e) => {
      states.push(e.state);
    });
    const got: string[] = [];
    m.on("message", (x: { text: string }) => {
      got.push(x.text);
    });
    await m.connect();
    srv.drop();
    await until(() => states.includes("reconnecting"));
    queued.push({ id: 7, from_id: "b1", from_name: "bob", text: "while-down", sent_at: "2026-12-01T00:00:00Z", mode: "pull" });
    await until(() => states.at(-1) === "connected");
    await until(() => got.includes("while-down"));
    expect(states.slice(0, 3)).toEqual(["starting", "connected", "reconnecting"]);
    expect(states.at(-1)).toBe("connected");
    expect(got).toEqual(["while-down"]);
  });
});

describe("5/6 node face: UDP sends of the discovery", () => {
  it("6: node does not resend; one send per target, also when all targets are closed (5: bounded)", async () => {
    const send = vi.spyOn(UdpSocket.prototype, "send");
    const cfg = loadConfig({ AGENT_MESSENGER_DISCOVERY_TARGETS: "127.0.0.1:1,127.0.0.1:2,127.0.0.1:3" });
    const found = await discoverBrokers(cfg, 200);
    expect(found).toEqual([]);
    const probes = send.mock.calls.filter((c) => [1, 2, 3].includes(c[1] as number));
    expect(probes).toHaveLength(3);
    // same as 0.13.1 (tag v0.13.1, packages/client/src/resolve.ts: one sock.send(probe, port, host) per target, in the
    // listed order, no resend): per destination 1 send, in order, with the same payload
    expect(probes.map((c) => [c[1], c[2]])).toEqual([[1, "127.0.0.1"], [2, "127.0.0.1"], [3, "127.0.0.1"]]);
    for (const c of probes) expect(JSON.parse(Buffer.from(c[0] as Buffer).toString())).toEqual({ "agent-messenger": "probe" });
  });
});

describe("14: the broker turns old after the start", () => {
  it("state old_broker, send_message refused with BROKER_TOO_OLD, the broker is looked up again; back to connected when it has /events", async () => {
    const srv = await holdServer();
    srv.release();
    const { b, m } = make(srv);
    let features: string[] = ["events"];
    let healthCalls = 0;
    b.health = (async () => {
      healthCalls++;
      return { status: "ok", features };
    }) as never;
    await m.connect();
    expect(m.state().state).toBe("connected");
    features = [];
    srv.drop();
    await until(() => m.state().state === "old_broker");
    expect(m.state().error?.code).toBe("BROKER_TOO_OLD");
    await expect(m.send_message({ to: "bob", message: "x" })).rejects.toMatchObject({ code: "BROKER_TOO_OLD" });
    expect(b.routes()).not.toContain("/send-message");
    const seen = healthCalls;
    await until(() => healthCalls > seen + 1); // still looking the broker up (the stream retries before each attempt)
    expect(m.state().state).toBe("old_broker");
    features = ["events"];
    await until(() => m.state().state === "connected");
    expect(m.state().error).toBeNull();
  });
});
