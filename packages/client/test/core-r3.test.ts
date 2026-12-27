/**
 * core stage 2, review R3 fixes (design 形92〜形95): a queued re-registration checks the registration generation when
 * its turn comes, a bye(replaced) check on an unreachable broker takes the usual lost-link path, connect's signal stops
 * every step with ABORTED, and connect() after close() rejects with CLOSED. A fake broker client (no process, no socket).
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { AgentMessenger, CLOSED, createMessengerClient, loadConfig } from "../../core/src/index.js";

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

function fakeBroker(answer: (route: string, body: unknown) => unknown, health: () => Promise<unknown> = async () => ({ status: "ok", features: ["events"] })) {
  const calls: { route: string; body: unknown }[] = [];
  let url = "";
  return {
    calls,
    setUrl: (u: string) => {
      url = u;
    },
    getUrl: () => url,
    health,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    post: (async (route: string, body: unknown) => {
      calls.push({ route, body });
      return answer(route, body);
    }) as any,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const client = (b: ReturnType<typeof fakeBroker>, extra: Record<string, number> = {}) =>
  createMessengerClient({
    env: cfgEnv,
    log: noLog,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    brokerClient: b as any,
    config: { ...loadConfig(cfgEnv), ...extra },
    streamTiming: { reconnectMinMs: 60_000, reconnectMaxMs: 60_000 },
  });

describe("形92: a queued re-registration checks again when its turn comes", () => {
  it("a heartbeat tick during a set_name takeover sends no /register after it", async () => {
    let releaseSetName: (v: unknown) => void = () => {};
    const b = fakeBroker((route, body) => {
      if (route === "/register") return { id: "a" };
      // the old id "a" is gone while the takeover runs; the inherited id "b" is known
      if (route === "/heartbeat") return (body as { id: string }).id === "b" ? { ok: true } : { ok: false, error: "unknown peer" };
      if (route === "/set-name") return new Promise((r) => (releaseSetName = r));
      return { ok: true };
    });
    const c = client(b, { heartbeatIntervalMs: 20, graceMs: 600_000 });
    await c.connect();
    const sn = c.setName("bob");
    await tick(60); // heartbeat ticks: rejected → re-registration queued behind set_name
    releaseSetName({ ok: true, id: "b" }); // the takeover finishes with the inherited id
    await sn;
    await tick(30);
    const afterSetName = b.calls.slice(b.calls.findIndex((x) => x.route === "/set-name"));
    // the stale re-registration is not sent (later heartbeats use the inherited id "b")
    expect(afterSetName.filter((x) => x.route === "/register")).toHaveLength(0);
    expect(c.peer.id).toBe("b");
    await c.close();
  });
});

describe("形93: bye(replaced) check on an unreachable broker", () => {
  it("does not resolve again or register before the grace period is over", async () => {
    // /events only: hello, then bye(replaced) when the test says
    let byeNow: () => void = () => {};
    const server = createServer((s) => {
      s.on("error", () => {});
      s.once("data", () => {
        s.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
        const send = (t: string) => s.write(`${Buffer.byteLength(t).toString(16)}\r\n${t}\r\n`);
        send('{"type":"hello","broker_id":"f","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":60000}\n');
        byeNow = () => send('{"type":"bye","reason":"replaced"}\n');
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let up = true;
    const b = fakeBroker(
      (route) => (route === "/register" ? { id: "a" } : { ok: true }),
      async () => (up ? { status: "ok", features: ["events"] } : null)
    );
    b.setUrl = () => {};
    b.getUrl = () => url;
    const states: string[] = [];
    const logs: string[] = [];
    const c = createMessengerClient({
      env: cfgEnv,
      log: (m) => logs.push(m),
      brokerClient: b as never,
      config: { ...loadConfig(cfgEnv), heartbeatIntervalMs: 20, graceMs: 600_000 },
      streamTiming: { reconnectMinMs: 60_000, reconnectMaxMs: 60_000 },
      streamHandlers: { onStreamState: (s) => states.push(s) },
    });
    try {
      await c.connect();
      await until(() => states.includes("streaming"));
      up = false; // the broker stops answering before the bye arrives
      byeNow();
      await until(() => logs.some((m) => m.includes("unreachable — retrying it for")));
      await tick(100); // more heartbeat ticks after bye(replaced)
      expect(b.calls.filter((x) => x.route === "/register")).toHaveLength(1); // only the connect's
      // no resolution (which could start a local broker) during the grace: the usual lost-link path
      expect(logs.filter((m) => m.startsWith("Re-resolving broker"))).toEqual([]);
      expect(logs.some((m) => m.includes("unreachable — retrying it for"))).toBe(true);
    } finally {
      await c.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("形94: connect's signal stops every step", () => {
  it("stops the broker resolution at once with ABORTED", async () => {
    const b = fakeBroker(() => ({ id: "a" }), () => new Promise(() => {}));
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never });
    const ac = new AbortController();
    const p = m.connect({ signal: ac.signal });
    await tick(10);
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: "ABORTED" });
    expect(b.calls.filter((x) => x.route === "/register")).toHaveLength(0);
  });

  it("an abort while /register is answered undoes the registration (no protocol load, no stream)", async () => {
    const ac = new AbortController();
    const b = fakeBroker((route) => {
      if (route === "/register") {
        ac.abort(); // the abort lands while the registration is on the wire
        return { id: "a" };
      }
      return { ok: true };
    });
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, protocols: [{ repo: "/nonexistent/never" }] });
    await expect(m.connect({ signal: ac.signal })).rejects.toMatchObject({ code: "ABORTED" });
    expect(b.calls.map((x) => x.route)).toEqual(["/register", "/unregister"]);
    expect(m.peer.id).toBeNull();
  });

  it("a connect called again uses its own signal (the first, aborted one does not stop it)", async () => {
    const b = fakeBroker((route) => (route === "/register" ? { id: "a" } : { ok: true }), () => new Promise(() => {}));
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never });
    const ac1 = new AbortController();
    const p1 = m.connect({ signal: ac1.signal });
    ac1.abort();
    await expect(p1).rejects.toMatchObject({ code: "ABORTED" });
    const ac2 = new AbortController();
    const p2 = m.connect({ signal: ac2.signal });
    let settled = false;
    p2.then(
      () => (settled = true),
      () => (settled = true)
    );
    await tick(20);
    expect(settled).toBe(false); // still resolving; ac1 being aborted does not end it
    ac2.abort();
    await expect(p2).rejects.toMatchObject({ code: "ABORTED" });
  });
});

describe("形95: connect() after close() rejects with CLOSED", () => {
  it("after a connected close()", async () => {
    const b = fakeBroker((route) => (route === "/register" ? { id: "a" } : { ok: true }));
    const c = client(b, { heartbeatIntervalMs: 60_000 });
    await c.connect();
    await c.close();
    await expect(c.connect()).rejects.toMatchObject({ code: CLOSED });
  });

  it("close() before any connect()", async () => {
    const b = fakeBroker(() => ({ id: "a" }));
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never });
    await m.close();
    await expect(m.connect()).rejects.toMatchObject({ code: CLOSED });
    expect(b.calls).toHaveLength(0);
  });
});

describe("形96: startup step 6 (hello) and the noted persist", () => {
  async function eventsServer(sendHello: boolean) {
    const socks = new Set<Socket>();
    const server = createServer((s) => {
      socks.add(s);
      s.on("error", () => {});
      s.once("data", () => {
        s.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
        const t = '{"type":"hello","broker_id":"f","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":60000}\n';
        if (sendHello) s.write(`${Buffer.byteLength(t).toString(16)}\r\n${t}\r\n`);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { url, close: () =>
        new Promise<void>((r) => {
          for (const x of socks) x.destroy();
          server.close(() => r());
        }),
    };
  }

  it("connect resolves after hello", async () => {
    const srv = await eventsServer(true);
    const b = fakeBroker((route) => (route === "/register" ? { id: "a" } : { ok: true }));
    b.setUrl = () => {};
    b.getUrl = () => srv.url;
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 2000 } });
    try {
      await m.connect();
      expect(m.streamState().state).toBe("streaming");
    } finally {
      await m.close();
      await srv.close();
    }
  });

  it("no hello within the keepalive timeout: STREAM_LOST and the registration is taken back", async () => {
    const srv = await eventsServer(false);
    const b = fakeBroker((route) => (route === "/register" ? { id: "a" } : { ok: true }));
    b.setUrl = () => {};
    b.getUrl = () => srv.url;
    const m = new AgentMessenger({
      env: cfgEnv,
      log: noLog,
      brokerClient: b as never,
      streamTiming: { keepaliveTimeoutMs: 150, reconnectMinMs: 60_000, reconnectMaxMs: 60_000 },
    });
    try {
      await expect(m.connect()).rejects.toMatchObject({ code: "STREAM_LOST" });
      expect(b.calls.map((x) => x.route)).toContain("/unregister");
      expect(b.calls.filter((x) => x.route === "/heartbeat")).toHaveLength(0);
    } finally {
      await m.close();
      await srv.close();
    }
  });
});

describe("形98: a stopped connect leaves no late work behind", () => {
  it("(1) an abort during the first health check does not start the local broker", async () => {
    const { mkdtempSync, existsSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "f98-"));
    try {
      const marker = join(dir, "spawned");
      let answerHealth: (v: unknown) => void = () => {};
      const b = fakeBroker(() => ({ id: "a" }), () => new Promise((r) => (answerHealth = r)));
      const m = new AgentMessenger({
        env: cfgEnv,
        log: noLog,
        brokerClient: b as never,
        autoStartBroker: true,
        startEnvLocalBroker: true, // the stdio host's start path: without the abort check it would start the broker
        config: { ...loadConfig(cfgEnv), stateDir: dir, brokerCmd: `touch ${marker}` },
      });
      const ac = new AbortController();
      const p = m.connect({ signal: ac.signal });
      await tick(10);
      ac.abort();
      await expect(p).rejects.toMatchObject({ code: "ABORTED" });
      answerHealth(null); // the broker is not there: without the check the stopped connect would start it now
      await tick(300);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("(2) a stopped connect's late resolution does not move the URL of the connect called again", async () => {
    // no saved broker: client.json points into a dir that does not exist
    const env = { AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_CLIENT_STATE: "/nonexistent/f98/client.json" };
    let answerFirst: (v: unknown) => void = () => {};
    let n = 0;
    const b = fakeBroker(
      (route) => (route === "/register" ? { id: "a" } : { ok: true }),
      (async (url?: string) => {
        if (url === "http://127.0.0.1:1111" && n++ === 0) return new Promise((r) => (answerFirst = r));
        return { status: "ok", features: ["events"] };
      }) as never
    );
    const m = new AgentMessenger({ env, log: noLog, brokerClient: b as never, brokers: ["http://127.0.0.1:1111"] });
    const ac1 = new AbortController();
    const p1 = m.connect({ signal: ac1.signal });
    await tick(10);
    ac1.abort();
    await expect(p1).rejects.toMatchObject({ code: "ABORTED" });
    const p2 = m.connect();
    p2.catch(() => {});
    await until(() => b.calls.some((x) => x.route === "/register"));
    expect(b.getUrl()).toBe("http://127.0.0.1:1111");
    answerFirst(null); // the first resolution now falls through to the local fallback 127.0.0.1:1
    await tick(30);
    expect(b.getUrl()).toBe("http://127.0.0.1:1111");
    await m.close();
  });
});

describe("形100: a re-resolve during the start stops with connect's signal", () => {
  it("(3) an unknown peer on /events during the hello wait re-resolves; an abort then leaves no /register behind", async () => {
    let hang = false;
    let release: (v: unknown) => void = () => {};
    let hungCalls = 0;
    const socks = new Set<Socket>();
    const server = createServer((s) => {
      socks.add(s);
      s.on("error", () => {});
      s.once("data", () => {
        const body = '{"error":"unknown peer"}';
        hang = true; // from here on /health waits: the re-resolve stands in the resolution
        s.end(`HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const b = fakeBroker(
      (route) => (route === "/register" ? { id: "a" } : { ok: true }),
      async () => {
        if (!hang) return { status: "ok", features: ["events"] };
        hungCalls++;
        return new Promise((r) => (release = r));
      }
    );
    b.setUrl = () => {};
    b.getUrl = () => url;
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 5000, reconnectMinMs: 60_000, reconnectMaxMs: 60_000 } });
    try {
      const ac = new AbortController();
      const p = m.connect({ signal: ac.signal });
      p.catch(() => {});
      await until(() => hungCalls > 0); // the path is taken: the re-resolve runs inside the start
      ac.abort();
      await expect(p).rejects.toMatchObject({ code: "ABORTED" });
      const registers = b.calls.filter((x) => x.route === "/register").length;
      release({ status: "ok", features: ["events"] });
      await tick(100);
      expect(b.calls.filter((x) => x.route === "/register")).toHaveLength(registers);
      expect(m.state().state).not.toBe("connected");
    } finally {
      release({ status: "ok", features: ["events"] });
      await m.close();
      for (const x of socks) x.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("(3) an abort while the re-resolve's /register is answered takes that registration back", async () => {
    let n = 0;
    let answerReg: (v: unknown) => void = () => {};
    const server = createServer((s) => {
      s.on("error", () => {});
      s.once("data", () => {
        const body = '{"error":"unknown peer"}';
        s.end(`HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const b = fakeBroker((route) => {
      if (route !== "/register") return { ok: true };
      if (++n === 1) return { id: "a" };
      return new Promise((r) => (answerReg = r)); // the re-resolve's /register waits
    });
    b.setUrl = () => {};
    b.getUrl = () => url;
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 5000, reconnectMinMs: 60_000, reconnectMaxMs: 60_000 } });
    try {
      const ac = new AbortController();
      const p = m.connect({ signal: ac.signal });
      p.catch(() => {});
      await until(() => n === 2);
      ac.abort();
      await expect(p).rejects.toMatchObject({ code: "ABORTED" });
      answerReg({ id: "b" });
      await tick(100);
      expect(b.calls.some((x) => x.route === "/unregister" && (x.body as { id?: string }).id === "b")).toBe(true);
    } finally {
      answerReg({ id: "b" });
      await m.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("形105: a start that fails for any reason stops the re-resolve it began", () => {
  async function unknownPeerServer() {
    const server = createServer((s) => {
      s.on("error", () => {});
      s.once("data", () => {
        const body = '{"error":"unknown peer"}';
        s.end(`HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  it("(1)(2) no hello (STREAM_LOST, no signal): an error in the re-resolve is not a failure", async () => {
    const srv = await unknownPeerServer();
    let n = 0;
    let answerReg: (v: unknown) => void = () => {};
    let failReg: (e: unknown) => void = () => {};
    const b = fakeBroker((route) => {
      if (route !== "/register") return { ok: true };
      if (++n === 1) return { id: "a" };
      return new Promise((r, j) => {
        answerReg = r;
        failReg = j;
      });
    });
    b.setUrl = () => {};
    b.getUrl = () => srv.url;
    const logs: string[] = [];
    const m = new AgentMessenger({
      env: cfgEnv,
      log: (s: string) => logs.push(s),
      brokerClient: b as never,
      streamTiming: { keepaliveTimeoutMs: 300, reconnectMinMs: 60_000, reconnectMaxMs: 60_000 },
    });
    try {
      const p = m.connect();
      p.catch(() => {});
      await until(() => n === 2); // the re-resolve inside the start waits on its /register
      await expect(p).rejects.toMatchObject({ code: "STREAM_LOST" });
      failReg(new Error("boom: not ABORTED"));
      await tick(100);
      expect(logs.some((l) => l.includes("Re-resolve failed"))).toBe(false);
      expect(logs.some((l) => l.includes("before re-resolving"))).toBe(false);
      expect(m.state().state).toBe("idle");
    } finally {
      answerReg({ id: "b" });
      await m.close();
      await srv.close();
    }
  });

  it("(1) no hello (STREAM_LOST): a late /register answer is taken back and the stream does not start", async () => {
    const srv = await unknownPeerServer();
    let n = 0;
    let answerReg: (v: unknown) => void = () => {};
    const b = fakeBroker((route) => {
      if (route !== "/register") return { ok: true };
      if (++n === 1) return { id: "a" };
      return new Promise((r) => (answerReg = r));
    });
    b.setUrl = () => {};
    b.getUrl = () => srv.url;
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 300, reconnectMinMs: 60_000, reconnectMaxMs: 60_000 } });
    try {
      const p = m.connect();
      p.catch(() => {});
      await until(() => n === 2);
      await expect(p).rejects.toMatchObject({ code: "STREAM_LOST" });
      answerReg({ id: "b" });
      await tick(100);
      expect(b.calls.some((x) => x.route === "/unregister" && (x.body as { id?: string }).id === "b")).toBe(true);
      expect(b.calls.filter((x) => x.route === "/register")).toHaveLength(2);
      expect(m.state().state).toBe("idle");
    } finally {
      answerReg({ id: "b" });
      await m.close();
      await srv.close();
    }
  });
});
