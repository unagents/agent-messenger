import { createSocket, type Socket } from "node:dgram";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { AgentMessenger, BROKER_START_FAILED, BROKER_TOO_OLD, BROKER_UNREACHABLE, createBrokerClient, loadConfig, resolveBroker } from "../src/index.js";
import { checkCandidate } from "../src/candidate.js";
import { DISCOVERY_KEY, DISCOVERY_REPLY_VALUE } from "../src/constants.js";

// Issue #33 (BR-B): a UDP discovery reply alone does not make a broker alive. Every candidate's /health is asked with
// the real broker client (node:net) against loopback HTTP servers of this test; the discovery targets are explicit UDP
// sockets of this test (no broadcast, no fixed port). The client holds a token: it must never reach a candidate.

const TOKEN = "test-only-token";
const dir = mkdtempSync(join(tmpdir(), "am-reach-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const socks: Socket[] = [];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const s of socks.splice(0)) s.close();
  for (const c of cleanups.splice(0)) await c();
});

function responder(port: number, id: string, delayMs = 0): Promise<Socket> {
  return new Promise((resolve) => {
    const s = createSocket({ type: "udp4" });
    socks.push(s);
    s.on("message", (_m, rinfo) => {
      setTimeout(() => {
        try {
          s.send(JSON.stringify({ [DISCOVERY_KEY]: DISCOVERY_REPLY_VALUE, port, id }), rinfo.port, rinfo.address);
        } catch {
          // closed
        }
      }, delayMs);
    });
    s.bind(0, "127.0.0.1", () => resolve(s));
  });
}

async function setupEnv(answers: { port: number; id: string; delayMs?: number }[]) {
  const rs: Socket[] = [];
  for (const a of answers) rs.push(await responder(a.port, a.id, a.delayMs ?? 0));
  const env: Record<string, string> = {
    AGENT_MESSENGER_DISCOVERY_TARGETS: rs.map((r) => `127.0.0.1:${r.address().port}`).join(","),
    AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300",
    AGENT_MESSENGER_PORT: "1",
  };
  const config = { ...loadConfig(env), stateDir: join(dir, "state"), clientFile: join(dir, "client.json"), configFile: join(dir, "config.json") };
  return { env, config };
}

type Answer = (res: ServerResponse) => void;
const json = (status: number, body: unknown): Answer => (res) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const text = (status: number, body: string): Answer => (res) => {
  res.writeHead(status, { "content-type": "text/plain" });
  res.end(body);
};
const hang: Answer = () => {};
const after = (ms: number, a: Answer): Answer => (res) => {
  setTimeout(() => a(res), ms);
};

const NEW = { status: "ok", version: "0.14.5", id: "new", port: 0, peers: 0, features: ["events"] };
const OLD = { status: "ok", version: "0.10.0", id: "old", port: 0, peers: 0 };

/** A loopback HTTP server; `auth` collects the Authorization header of every request it saw. */
async function server(answer: Answer) {
  const auth: (string | undefined)[] = [];
  const s = createServer((req, res) => {
    auth.push(req.headers.authorization);
    answer(res);
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  cleanups.push(async () => {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  });
  return { port: (s.address() as AddressInfo).port, auth };
}

/** A port nothing listens on (a broker that stopped; its discovery reply is still given by a responder). */
async function closedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const u = (port: number) => `http://127.0.0.1:${port}`;

describe("checkCandidate: what one /health says (#33)", () => {
  it("ok with events / ok old / 401 / 403 / 500 / 2xx not a broker / closed port / timeout are told apart; no token is sent", async () => {
    const b = createBrokerClient(TOKEN);
    const sNew = await server(json(200, NEW));
    const sOld = await server(json(200, OLD));
    const s401 = await server(json(401, { error: "unauthorized" }));
    const s403 = await server(text(403, "forbidden"));
    const s500 = await server(text(500, "boom"));
    const sHtml = await server(text(200, "<html>hello</html>"));
    const sOther = await server(json(200, { status: "up" }));
    const sHang = await server(hang);
    const dead = await closedPort();
    expect(await checkCandidate(b, u(sNew.port), 1000)).toMatchObject({ kind: "ok", events: true });
    expect(await checkCandidate(b, u(sOld.port), 1000)).toMatchObject({ kind: "ok", events: false });
    expect(await checkCandidate(b, u(s401.port), 1000)).toEqual({ kind: "unauthorized", status: 401 });
    expect(await checkCandidate(b, u(s403.port), 1000)).toEqual({ kind: "unauthorized", status: 403 });
    expect(await checkCandidate(b, u(s500.port), 1000)).toEqual({ kind: "invalid", status: 500 });
    expect(await checkCandidate(b, u(sHtml.port), 1000)).toEqual({ kind: "invalid", status: 200 });
    expect(await checkCandidate(b, u(sOther.port), 1000)).toEqual({ kind: "invalid", status: 200 });
    expect(await checkCandidate(b, u(dead), 1000)).toEqual({ kind: "unreachable" });
    const t0 = Date.now();
    expect(await checkCandidate(b, u(sHang.port), 300)).toEqual({ kind: "unreachable" });
    expect(Date.now() - t0).toBeLessThan(1500);
    for (const s of [sNew, sOld, s401, s403, s500, sHtml, sOther, sHang]) {
      expect(s.auth.length).toBe(1);
      expect(s.auth[0]).toBeUndefined();
    }
    // health() keeps its contract: null for anything that is not a 2xx
    expect(await b.health(u(s401.port), 1000)).toBeNull();
    expect(await b.health(u(dead), 1000)).toBeNull();
  });

  it("a client without probe is asked with health(): null = unreachable", async () => {
    const fake = { health: async (url?: string) => (url === "http://a" ? NEW : null) };
    expect(await checkCandidate(fake as never, "http://a", 100)).toMatchObject({ kind: "ok", events: true });
    expect(await checkCandidate(fake as never, "http://b", 100)).toEqual({ kind: "unreachable" });
  });
});

describe("resolveBroker: discovery takes a broker that is alive (#33 1)", () => {
  const orders: [string, string, string][] = [
    ["stopped", "old", "new"],
    ["stopped", "new", "old"],
    ["old", "stopped", "new"],
    ["old", "new", "stopped"],
    ["new", "stopped", "old"],
    ["new", "old", "stopped"],
  ];
  it.each(orders)("answers in the order %s, %s, %s: the alive new broker is taken", async (...order) => {
    const sNew = await server(json(200, NEW));
    const sOld = await server(json(200, OLD));
    const ports: Record<string, number> = { stopped: await closedPort(), old: sOld.port, new: sNew.port };
    const { config } = await setupEnv(order.map((id, i) => ({ port: ports[id], id, delayMs: i * 60 })));
    const b = createBrokerClient(TOKEN);
    const lines: string[] = [];
    const r = await resolveBroker(config, b, (m) => lines.push(m), [], null);
    expect(r).toMatchObject({ url: u(sNew.port), kind: "discovery" });
    expect(b.getUrl()).toBe(u(sNew.port));
    expect(lines.some((l) => l.includes(u(ports.stopped)) && l.includes("/health did not answer"))).toBe(order.indexOf("stopped") < order.indexOf("new"));
    expect([...sNew.auth, ...sOld.auth].every((a) => a === undefined)).toBe(true);
  });

  it("every broker found is stopped: the local step (kind fallback), which the caller may or may not start", async () => {
    const { config } = await setupEnv([
      { port: await closedPort(), id: "s1" },
      { port: await closedPort(), id: "s2", delayMs: 50 },
    ]);
    const b = createBrokerClient(TOKEN);
    const r = await resolveBroker(config, b, () => {}, [], null);
    expect(r).toMatchObject({ url: "http://127.0.0.1:1", kind: "fallback", isLocal: true });
  });

  it("stopped and old only: the old one is kept (the start then fails BROKER_TOO_OLD)", async () => {
    const sOld = await server(json(200, OLD));
    const { env, config } = await setupEnv([
      { port: await closedPort(), id: "stopped" },
      { port: sOld.port, id: "old", delayMs: 50 },
    ]);
    const r = await resolveBroker(config, createBrokerClient(TOKEN), () => {}, [], null);
    expect(r).toMatchObject({ url: u(sOld.port), kind: "discovery" });
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: "false" }, log: () => {} });
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_TOO_OLD });
    await m.close();
  });

  it("every broker found is stopped, autoStartBroker off: BROKER_UNREACHABLE and nothing is started", async () => {
    const { env, config } = await setupEnv([{ port: await closedPort(), id: "s1" }]);
    const marker = join(dir, "started-off");
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: `touch ${marker}` }, log: () => {} });
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(existsSync(marker)).toBe(false);
    await m.close();
  });

  it("every broker found is stopped, autoStartBroker on: the local broker command is run (allowed fallback)", async () => {
    const { env, config } = await setupEnv([{ port: await closedPort(), id: "s1" }]);
    const marker = join(dir, "started-on");
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: `touch ${marker}` }, autoStartBroker: true, log: () => {} });
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_START_FAILED });
    expect(existsSync(marker)).toBe(true);
    await m.close();
  }, 20000);
});

describe("resolveBroker: an answer that is not a broker's is not a success (#33 2)", () => {
  it("500 and a 2xx that is not a broker are skipped; the alive broker after them is taken", async () => {
    const s500 = await server(text(500, "boom"));
    const sHtml = await server(text(200, "<html></html>"));
    const sNew = await server(json(200, NEW));
    const { config } = await setupEnv([
      { port: s500.port, id: "e500" },
      { port: sHtml.port, id: "html", delayMs: 50 },
      { port: sNew.port, id: "new", delayMs: 100 },
    ]);
    const lines: string[] = [];
    const r = await resolveBroker(config, createBrokerClient(TOKEN), (m) => lines.push(m), [], null);
    expect(r.url).toBe(u(sNew.port));
    expect(lines.filter((l) => l.includes("not a broker's answer")).length).toBe(2);
  });

  it("only unknown answers: not taken, the local step", async () => {
    const sHtml = await server(text(200, "<html></html>"));
    const { config } = await setupEnv([{ port: sHtml.port, id: "html" }]);
    const r = await resolveBroker(config, createBrokerClient(TOKEN), () => {}, [], null);
    expect(r.kind).toBe("fallback");
  });

  it.each([401, 403])("only a %i answer: UNAUTHORIZED, not the local step, the URL is not set", async (status) => {
    const sAuth = await server(json(status, { error: "unauthorized" }));
    const { config } = await setupEnv([
      { port: sAuth.port, id: "auth" },
      { port: await closedPort(), id: "stopped", delayMs: 50 },
    ]);
    const b = createBrokerClient(TOKEN);
    await expect(resolveBroker(config, b, () => {}, [], null)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(b.getUrl()).toBe("");
    expect(sAuth.auth).toEqual([undefined]);
  });

  it("a 401 answer, autoStartBroker on: connect fails UNAUTHORIZED and no local broker is started", async () => {
    const sAuth = await server(json(401, { error: "unauthorized" }));
    const { env, config } = await setupEnv([{ port: sAuth.port, id: "auth" }]);
    const marker = join(dir, "started-401");
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: `touch ${marker}` }, autoStartBroker: true, log: () => {} });
    await expect(m.connect()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(existsSync(marker)).toBe(false);
    await m.close();
  });

  it("a 401 answer and an alive broker: the alive broker is taken (the 401 one is not a success)", async () => {
    const sAuth = await server(json(401, { error: "unauthorized" }));
    const sNew = await server(json(200, NEW));
    const { config } = await setupEnv([
      { port: sAuth.port, id: "auth" },
      { port: sNew.port, id: "new", delayMs: 50 },
    ]);
    const r = await resolveBroker(config, createBrokerClient(TOKEN), () => {}, [], null);
    expect(r.url).toBe(u(sNew.port));
  });

  it("a named broker is not checked by discovery rules: a pin to a stopped broker stays the pin", async () => {
    const sNew = await server(json(200, NEW));
    const dead = await closedPort();
    const { config } = await setupEnv([{ port: sNew.port, id: "new" }]);
    const r = await resolveBroker(config, createBrokerClient(TOKEN), () => {}, [], u(dead));
    expect(r).toMatchObject({ url: u(dead), kind: "set_broker" });
    expect(sNew.auth).toEqual([]);
  });
});

describe("resolveBroker: bounded, and a late result does not move the URL (#33 3)", () => {
  it("three candidates that never answer /health, then an alive one: taken within one health timeout", async () => {
    const h1 = await server(hang);
    const h2 = await server(hang);
    const h3 = await server(hang);
    const sNew = await server(json(200, NEW));
    const { config } = await setupEnv([
      { port: h1.port, id: "h1" },
      { port: h2.port, id: "h2", delayMs: 30 },
      { port: h3.port, id: "h3", delayMs: 60 },
      { port: sNew.port, id: "new", delayMs: 90 },
    ]);
    const t0 = Date.now();
    const r = await resolveBroker(config, createBrokerClient(TOKEN), () => {}, [], null);
    const took = Date.now() - t0;
    expect(r.url).toBe(u(sNew.port));
    // discovery 300 ms + one health timeout 1500 ms (asked one after another it would be 3 x 1500 ms more)
    expect(took).toBeLessThan(3000);
  }, 10000);

  it("only candidates that never answer: the local step after one health timeout", async () => {
    const h1 = await server(hang);
    const h2 = await server(hang);
    const { config } = await setupEnv([
      { port: h1.port, id: "h1" },
      { port: h2.port, id: "h2", delayMs: 30 },
    ]);
    const t0 = Date.now();
    const r = await resolveBroker(config, createBrokerClient(TOKEN), () => {}, [], null);
    expect(r.kind).toBe("fallback");
    expect(Date.now() - t0).toBeLessThan(3000);
  }, 10000);

  it("a slow /health answer that arrives after a newer resolution started (or a close): the URL is not moved", async () => {
    const sSlow = await server(after(400, json(200, NEW)));
    const { config } = await setupEnv([{ port: sSlow.port, id: "slow" }]);
    const b = createBrokerClient(TOKEN);
    b.setUrl("http://127.0.0.1:9");
    let current = true;
    const p = resolveBroker(config, b, () => {}, [], null, () => current);
    current = false; // a newer resolution / close while this one is still asking
    const r = await p;
    expect(r.url).toBe(u(sSlow.port));
    expect(b.getUrl()).toBe("http://127.0.0.1:9");
  });
});
