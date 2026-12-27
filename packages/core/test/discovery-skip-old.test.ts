import { createSocket, type Socket } from "node:dgram";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { AgentMessenger, BROKER_TOO_OLD, loadConfig, resolveBroker } from "../src/index.js";
import { DISCOVERY_KEY, DISCOVERY_REPLY_VALUE } from "../src/constants.js";
import { eventsServer, fakeBroker } from "./helpers/fake-broker.js";
import type { LogEntry } from "./helpers/fake-broker.js";

// design 形120 (3): discovery skips an old broker (no `events` in /health features) and takes the next one; BROKER_TOO_OLD
// only when every broker found is old. A named broker (env, options.brokers, set_broker pin) is never skipped.
// Loopback only: the discovery targets are explicit UDP sockets of this test (no broadcast, no fixed port).

const dir = mkdtempSync(join(tmpdir(), "am-skip-old-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const socks: Socket[] = [];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const s of socks.splice(0)) s.close();
  for (const c of cleanups.splice(0)) await c();
});

/** A UDP responder answering every probe with `port` after `delayMs`. */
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

const OLD = { status: "ok", version: "0.10.0" }; // 0.10.0: no features
const NEW = { status: "ok", version: "0.14.0", features: ["events"] };

/** env + config: discovery to the given responders only, client state in the test dir. */
async function setupEnv(answers: { port: number; id: string; delayMs?: number }[], extra: Record<string, string> = {}) {
  const rs: Socket[] = [];
  for (const a of answers) rs.push(await responder(a.port, a.id, a.delayMs ?? 0));
  const env: Record<string, string> = {
    AGENT_MESSENGER_DISCOVERY_TARGETS: rs.map((r) => `127.0.0.1:${r.address().port}`).join(","),
    AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300",
    AGENT_MESSENGER_PORT: "1",
    ...extra,
  };
  const config = { ...loadConfig(env), stateDir: join(dir, "state"), clientFile: join(dir, "client.json"), configFile: join(dir, "config.json") };
  return { env, config };
}

/** fake broker client: /health by URL (port), everything else by the fake (its /events server). */
function brokerFor(events: string, log: LogEntry[], health: Record<number, unknown>) {
  const b = fakeBroker(events, log);
  const asked: string[] = [];
  let url = "";
  b.setUrl = ((u: string) => {
    url = u;
  }) as never;
  b.health = (async (u?: string) => {
    const target = u ?? url;
    asked.push(target);
    const port = Number(new URL(target).port);
    return (health[port] ?? null) as unknown;
  }) as never;
  return { b, asked, current: () => url };
}

describe("resolveBroker: discovery skips an old broker (形120 (3))", () => {
  it("0.10.0 answers first: the next (new) broker is taken and the skip is logged", async () => {
    const { config } = await setupEnv([
      { port: 41001, id: "old" },
      { port: 41002, id: "new", delayMs: 50 },
    ]);
    const { b } = brokerFor("http://127.0.0.1:1", [], { 41001: OLD, 41002: NEW });
    const lines: string[] = [];
    const r = await resolveBroker(config, b as never, (m) => lines.push(m), [], null);
    expect(r).toMatchObject({ url: "http://127.0.0.1:41002", kind: "discovery" });
    expect(lines.filter((l) => l.includes("skipped old broker"))).toEqual([
      "discovery: skipped old broker http://127.0.0.1:41001 (old; no events in /health features)",
    ]);
  });

  it("every broker found is old: the first one is kept (the start then fails BROKER_TOO_OLD)", async () => {
    const { config } = await setupEnv([
      { port: 41011, id: "old1" },
      { port: 41012, id: "old2", delayMs: 50 },
    ]);
    const { b } = brokerFor("http://127.0.0.1:1", [], { 41011: OLD, 41012: OLD });
    const lines: string[] = [];
    const r = await resolveBroker(config, b as never, (m) => lines.push(m), [], null);
    expect(r).toMatchObject({ url: "http://127.0.0.1:41011", kind: "discovery" });
    expect(lines.some((l) => l.startsWith("discovery: every broker found is old"))).toBe(true);
  });

  it("re-resolve (a generation check is passed, as doReresolve does): the old broker is skipped too", async () => {
    const { config } = await setupEnv([
      { port: 41021, id: "old" },
      { port: 41022, id: "new", delayMs: 50 },
    ]);
    const { b, current } = brokerFor("http://127.0.0.1:1", [], { 41021: OLD, 41022: NEW });
    const r = await resolveBroker(config, b as never, () => {}, [], null, () => true);
    expect(r.url).toBe("http://127.0.0.1:41022");
    expect(current()).toBe("http://127.0.0.1:41022");
  });

  it("a named broker is not checked: env, options.brokers, set_broker pin", async () => {
    const { config } = await setupEnv([{ port: 41031, id: "new" }]);
    const { b } = brokerFor("http://127.0.0.1:1", [], { 41030: OLD, 41031: NEW });
    const pinned = await resolveBroker(config, b as never, () => {}, [], "http://127.0.0.1:41030");
    expect(pinned).toMatchObject({ url: "http://127.0.0.1:41030", kind: "set_broker" });
    const opt = await resolveBroker(config, b as never, () => {}, ["127.0.0.1:41030"], null);
    expect(opt).toMatchObject({ url: "http://127.0.0.1:41030", kind: "saved" });
    const envCfg = { ...config, host: "127.0.0.1", port: 41030 };
    const e = await resolveBroker(envCfg, b as never, () => {}, [], null);
    expect(e).toMatchObject({ url: "http://127.0.0.1:41030", kind: "env" });
  });
});

describe("AgentMessenger.connect with an old broker (形120 (3))", () => {
  it("0.10.0 answers first: connect goes to the new broker", async () => {
    const log: LogEntry[] = [];
    const srv = await eventsServer(log);
    cleanups.push(() => srv.close());
    const { env, config } = await setupEnv([
      { port: 41101, id: "old" },
      { port: 41102, id: "new", delayMs: 50 },
    ]);
    const { b, current } = brokerFor(srv.url, log, { 41101: OLD, 41102: NEW });
    const m = new AgentMessenger({ env, config, log: () => {}, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 600_000 } });
    await m.connect();
    expect(current()).toBe("http://127.0.0.1:41102");
    expect(m.state().state).toBe("connected");
    await m.close();
  });

  it("every broker found is old: BROKER_TOO_OLD, no local broker started, nothing registered", async () => {
    const log: LogEntry[] = [];
    const { env, config } = await setupEnv([
      { port: 41111, id: "old1" },
      { port: 41112, id: "old2", delayMs: 50 },
    ]);
    const { b } = brokerFor("http://127.0.0.1:1", log, { 41111: OLD, 41112: OLD });
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: "false" }, log: () => {}, brokerClient: b as never });
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_TOO_OLD });
    expect(b.routes()).toEqual([]);
    await m.close();
  });

  it("a named old broker (options.brokers) fails BROKER_TOO_OLD even with a new broker in discovery", async () => {
    const log: LogEntry[] = [];
    const { env, config } = await setupEnv([{ port: 41122, id: "new" }]);
    const { b, current } = brokerFor("http://127.0.0.1:1", log, { 41121: OLD, 41122: NEW });
    const m = new AgentMessenger({ env, config, brokers: ["127.0.0.1:41121"], log: () => {}, brokerClient: b as never });
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_TOO_OLD });
    expect(current()).toBe("http://127.0.0.1:41121");
    await m.close();
  });
});
