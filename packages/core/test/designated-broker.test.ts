import { createSocket, type Socket } from "node:dgram";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { AgentMessenger, BROKER_UNREACHABLE, createMessengerClient, loadConfig, resolveBroker } from "../src/index.js";
import { DISCOVERY_KEY, DISCOVERY_REPLY_VALUE } from "../src/constants.js";
import { eventsServer, fakeBroker } from "./helpers/fake-broker.js";
import type { LogEntry } from "./helpers/fake-broker.js";

// design 形122 (2) and 7 章 (外装の一致: 指した broker に届かない → library の connect() が BROKER_UNREACHABLE).
// A named broker (options.brokers, AGENT_MESSENGER_HOST, set_broker before connect) that does not answer is never
// replaced by discovery or 127.0.0.1. Loopback only: discovery goes to explicit UDP sockets of this test.

const dir = mkdtempSync(join(tmpdir(), "am-designated-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const socks: Socket[] = [];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const s of socks.splice(0)) s.close();
  for (const c of cleanups.splice(0)) await c();
});

function responder(port: number, id: string): Promise<Socket> {
  return new Promise((resolve) => {
    const s = createSocket({ type: "udp4" });
    socks.push(s);
    s.on("message", (_m, rinfo) => {
      try {
        s.send(JSON.stringify({ [DISCOVERY_KEY]: DISCOVERY_REPLY_VALUE, port, id }), rinfo.port, rinfo.address);
      } catch {
        // closed
      }
    });
    s.bind(0, "127.0.0.1", () => resolve(s));
  });
}

const NEW = { status: "ok", version: "0.14.0", features: ["events"] };

/** discovery answers with a live broker on `livePort`; the client state stays in the test dir. */
async function setupEnv(livePort: number, extra: Record<string, string> = {}) {
  const r = await responder(livePort, "live");
  const env: Record<string, string> = {
    AGENT_MESSENGER_DISCOVERY_TARGETS: `127.0.0.1:${r.address().port}`,
    AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300",
    AGENT_MESSENGER_PORT: "1",
    ...extra,
  };
  const config = { ...loadConfig(env), stateDir: join(dir, "state"), clientFile: join(dir, "client.json"), configFile: join(dir, "config.json") };
  return { env, config };
}

/** /health by port (live ports only), everything else by the fake broker. */
function brokerFor(events: string, log: LogEntry[], live: number[]) {
  const b = fakeBroker(events, log);
  const asked: string[] = [];
  let url = "";
  b.setUrl = ((u: string) => {
    url = u;
  }) as never;
  b.health = (async (u?: string) => {
    const target = u ?? url;
    asked.push(target);
    return live.includes(Number(new URL(target).port)) ? NEW : null;
  }) as never;
  return { b, asked, current: () => url };
}

describe("resolveBroker: a named broker that does not answer (形122 (2))", () => {
  it("options.brokers all unreachable: BROKER_UNREACHABLE, discovery's live broker is not taken", async () => {
    const { config } = await setupEnv(42002);
    const { b, asked, current } = brokerFor("http://127.0.0.1:1", [], [42002]);
    await expect(resolveBroker(config, b as never, () => {}, ["127.0.0.1:42001", "127.0.0.1:42003"], null)).rejects.toMatchObject({
      code: BROKER_UNREACHABLE,
    });
    expect(asked).toEqual(["http://127.0.0.1:42001", "http://127.0.0.1:42003"]);
    expect(current()).toBe("");
  });

  it("re-resolve (generation check passed) with the named broker down: still BROKER_UNREACHABLE, URL not moved", async () => {
    const { config } = await setupEnv(42012);
    const { b, current } = brokerFor("http://127.0.0.1:1", [], [42012]);
    b.setUrl("http://127.0.0.1:42011");
    await expect(resolveBroker(config, b as never, () => {}, ["127.0.0.1:42011"], null, () => true)).rejects.toMatchObject({
      code: BROKER_UNREACHABLE,
    });
    expect(current()).toBe("http://127.0.0.1:42011");
  });

  it("the second of options.brokers answers: it is taken (written order)", async () => {
    const { config } = await setupEnv(42023);
    const { b } = brokerFor("http://127.0.0.1:1", [], [42022, 42023]);
    const r = await resolveBroker(config, b as never, () => {}, ["127.0.0.1:42021", "127.0.0.1:42022"], null);
    expect(r).toMatchObject({ url: "http://127.0.0.1:42022", kind: "saved", source: "config (options)" });
  });

  it("not named (options.brokers empty): discovery as before", async () => {
    const { config } = await setupEnv(42032);
    const { b } = brokerFor("http://127.0.0.1:1", [], [42032]);
    const r = await resolveBroker(config, b as never, () => {}, [], null);
    expect(r).toMatchObject({ url: "http://127.0.0.1:42032", kind: "discovery" });
  });
});

describe("connect() with a named broker that does not answer (7 章: library → BROKER_UNREACHABLE)", () => {
  it("AgentMessenger, options.brokers unreachable: BROKER_UNREACHABLE, nothing registered", async () => {
    const log: LogEntry[] = [];
    const { env, config } = await setupEnv(42102);
    const { b } = brokerFor("http://127.0.0.1:1", log, [42102]);
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: "false" }, brokers: ["127.0.0.1:42101"], log: () => {}, brokerClient: b as never });
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(b.routes()).toEqual([]);
    expect(m.state().state).toBe("idle");
    await m.close();
  });

  it("createMessengerClient, options.brokers unreachable: BROKER_UNREACHABLE", async () => {
    const log: LogEntry[] = [];
    const { env, config } = await setupEnv(42112);
    const { b } = brokerFor("http://127.0.0.1:1", log, [42112]);
    const c = createMessengerClient({ env, config: { ...config, brokerCmd: "false" }, brokers: ["127.0.0.1:42111"], log: () => {}, brokerClient: b as never });
    await expect(c.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(b.routes()).toEqual([]);
    expect(c.linkState().state).toBe("idle");
    await c.close();
  });

  it("AGENT_MESSENGER_HOST unreachable: BROKER_UNREACHABLE (no discovery)", async () => {
    const log: LogEntry[] = [];
    const { env, config } = await setupEnv(42122, { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "42121" });
    const { b, current } = brokerFor("http://127.0.0.1:1", log, [42122]);
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: "false" }, log: () => {}, brokerClient: b as never });
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(current()).toBe("http://127.0.0.1:42121");
    expect(b.routes()).toEqual([]);
    await m.close();
  });

  it("set_broker before connect, unreachable: BROKER_UNREACHABLE (no discovery)", async () => {
    const log: LogEntry[] = [];
    const { env, config } = await setupEnv(42152);
    const { b, current } = brokerFor("http://127.0.0.1:1", log, [42152]);
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: "false" }, log: () => {}, brokerClient: b as never });
    await m.set_broker("http://127.0.0.1:42151");
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(current()).toBe("http://127.0.0.1:42151");
    expect(b.routes()).toEqual([]);
    await m.close();
  });

  it("set_broker('host:port') before connect is normalized: http://host:port (形123 (6))", async () => {
    const log: LogEntry[] = [];
    const { env, config } = await setupEnv(42162);
    const { b, current } = brokerFor("http://127.0.0.1:1", log, [42162]);
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: "false" }, log: () => {}, brokerClient: b as never });
    expect(await m.set_broker("127.0.0.1:42161")).toEqual({ url: "http://127.0.0.1:42161" });
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(current()).toBe("http://127.0.0.1:42161");
    await m.close();
  });

  it("set_broker again after a failed connect: the next connect takes the new value (形123 (8))", async () => {
    const log: LogEntry[] = [];
    const srv = await eventsServer(log);
    cleanups.push(() => srv.close());
    const { env, config } = await setupEnv(42173);
    const { b, current } = brokerFor(srv.url, log, [42172, 42173]);
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: "false" }, log: () => {}, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 600_000 } });
    await m.set_broker("127.0.0.1:42171");
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(m.state().state).toBe("idle");
    await m.set_broker("127.0.0.1:42172");
    await m.connect();
    expect(current()).toBe("http://127.0.0.1:42172");
    expect(m.state().state).toBe("connected");
    await m.close();
  });

  it("set_broker('127.0.0.1:…') before connect with autoStartBroker: true: no local broker started (形123 (9))", async () => {
    const log: LogEntry[] = [];
    const { env, config } = await setupEnv(42182);
    const { b, current } = brokerFor("http://127.0.0.1:1", log, [42182]);
    const marker = join(dir, "started-9");
    const logs: string[] = [];
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: `touch ${marker}` }, autoStartBroker: true, log: (l) => logs.push(l), brokerClient: b as never });
    await m.set_broker("127.0.0.1:42181");
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(current()).toBe("http://127.0.0.1:42181");
    expect(logs.some((l) => l.includes("Starting local broker"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(b.routes()).toEqual([]);
    await m.close();
  }, 10000);

  it("AGENT_MESSENGER_HOST=127.0.0.1 unreachable with autoStartBroker: true: no local broker started (形123 (5))", async () => {
    const log: LogEntry[] = [];
    const { env, config } = await setupEnv(42192, { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "42191" });
    const { b, current } = brokerFor("http://127.0.0.1:1", log, [42192]);
    const marker = join(dir, "started-5");
    const logs: string[] = [];
    const m = new AgentMessenger({ env, config: { ...config, brokerCmd: `touch ${marker}` }, autoStartBroker: true, log: (l) => logs.push(l), brokerClient: b as never });
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(current()).toBe("http://127.0.0.1:42191");
    expect(logs.some((l) => l.includes("Starting local broker"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(b.routes()).toEqual([]);
    await m.close();
  }, 10000);

  it("the second of options.brokers answers: connect goes there", async () => {
    const log: LogEntry[] = [];
    const srv = await eventsServer(log);
    cleanups.push(() => srv.close());
    const { env, config } = await setupEnv(42133);
    const { b, current } = brokerFor(srv.url, log, [42132, 42133]);
    const m = new AgentMessenger({ env, config, brokers: ["127.0.0.1:42131", "127.0.0.1:42132"], log: () => {}, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 600_000 } });
    await m.connect();
    expect(current()).toBe("http://127.0.0.1:42132");
    expect(m.state().state).toBe("connected");
    await m.close();
  });

  it("not named: discovery as before", async () => {
    const log: LogEntry[] = [];
    const srv = await eventsServer(log);
    cleanups.push(() => srv.close());
    const { env, config } = await setupEnv(42142);
    const { b, current } = brokerFor(srv.url, log, [42142]);
    const m = new AgentMessenger({ env, config, log: () => {}, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 600_000 } });
    await m.connect();
    expect(current()).toBe("http://127.0.0.1:42142");
    await m.close();
  });
});
