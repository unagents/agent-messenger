import { createSocket, type Socket } from "node:dgram";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { BROKER_UNREACHABLE, loadConfig, resolveBroker } from "../src/index.js";
import { DISCOVERY_KEY, DISCOVERY_REPLY_VALUE } from "../src/constants.js";

// Issue #35: policy for a named broker that does not answer (strict = as before, preferred = go on when all are down).
// resolveBroker level. Loopback only: discovery goes to a UDP socket of this test, /health is answered by a fake.

const dir = mkdtempSync(join(tmpdir(), "am-policy-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const socks: Socket[] = [];
afterEach(() => {
  for (const s of socks.splice(0)) s.close();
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
const OLD = { status: "ok", version: "0.9.0" };
type Answer = "ok" | "old" | number;

/** discovery answers with the broker on `discovered` (when given); the local step is 127.0.0.1:`port`. */
async function setup(opts: { policy?: string; host?: string; port?: number; discovered?: number }) {
  const env: Record<string, string> = { AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300", AGENT_MESSENGER_PORT: String(opts.port ?? 1) };
  if (opts.discovered !== undefined) {
    const r = await responder(opts.discovered, "live");
    env.AGENT_MESSENGER_DISCOVERY_TARGETS = `127.0.0.1:${r.address().port}`;
  } else {
    env.AGENT_MESSENGER_DISCOVERY = "off";
  }
  if (opts.policy !== undefined) env.AGENT_MESSENGER_BROKER_POLICY = opts.policy;
  if (opts.host !== undefined) env.AGENT_MESSENGER_HOST = opts.host;
  return { ...loadConfig(env), stateDir: join(dir, "state"), clientFile: join(dir, "client.json"), configFile: join(dir, "config.json") };
}

/** /health by port: "ok" (events), "old" (no features), a status (401, 403, 500, ...); a port not listed does not answer. */
function fake(answers: Record<number, Answer>) {
  let url = "";
  const asked: string[] = [];
  const of = (u: string) => answers[Number(new URL(u).port)];
  const b = {
    setUrl: (u: string) => {
      url = u;
    },
    getUrl: () => url,
    health: async (u?: string) => {
      const a = of(u ?? url);
      return a === "ok" ? NEW : a === "old" ? OLD : null;
    },
    probe: async (u: string) => {
      asked.push(u);
      const a = of(u);
      if (a === undefined) return { kind: "unreachable" };
      if (a === "ok") return { kind: "ok", health: NEW };
      if (a === "old") return { kind: "ok", health: OLD };
      return a === 401 || a === 403 ? { kind: "unauthorized", status: a } : { kind: "invalid", status: a };
    },
  };
  return { b: b as never, asked, current: () => url };
}
const u = (port: number) => `http://127.0.0.1:${port}`;
const nolog = () => {};

describe("AGENT_MESSENGER_BROKER_POLICY", () => {
  it("unset or strict: strict; preferred in any case: preferred; unknown: strict with a warning", () => {
    expect(loadConfig({}).brokerPolicy).toBe("strict");
    expect(loadConfig({ AGENT_MESSENGER_BROKER_POLICY: "strict" }).brokerPolicy).toBe("strict");
    expect(loadConfig({ AGENT_MESSENGER_BROKER_POLICY: " Preferred " }).brokerPolicy).toBe("preferred");
    const logs: string[] = [];
    expect(loadConfig({ AGENT_MESSENGER_BROKER_POLICY: "auto" }, (m) => logs.push(m)).brokerPolicy).toBe("strict");
    expect(logs.join("\n")).toContain("AGENT_MESSENGER_BROKER_POLICY");
  });
});

describe("strict (default): a named broker that does not answer is kept (as before)", () => {
  it("env down, a live broker in discovery: the env URL is returned, nothing is asked", async () => {
    const cfg = await setup({ host: "127.0.0.1", port: 43001, discovered: 43002 });
    const f = fake({ 43002: "ok" });
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(43001), kind: "env" });
    expect(f.asked).toEqual([]);
  });
  it("pin down, env and discovery alive: the pin is returned", async () => {
    const cfg = await setup({ policy: "strict", host: "127.0.0.1", port: 43011, discovered: 43012 });
    const f = fake({ 43011: "ok", 43012: "ok" });
    expect(await resolveBroker(cfg, f.b, nolog, undefined, u(43013))).toMatchObject({ url: u(43013), kind: "set_broker" });
  });
  it("options.brokers all down: BROKER_UNREACHABLE, discovery not taken", async () => {
    const cfg = await setup({ discovered: 43022 });
    const f = fake({ 43022: "ok" });
    await expect(resolveBroker(cfg, f.b, nolog, ["127.0.0.1:43021"], null)).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(f.current()).toBe("");
  });
});

describe("preferred: named brokers first, the following steps only when none of them answers", () => {
  it("env alive: env is taken, discovery is not asked", async () => {
    const cfg = await setup({ policy: "preferred", host: "127.0.0.1", port: 43101, discovered: 43102 });
    const f = fake({ 43101: "ok", 43102: "ok" });
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(43101), kind: "env" });
    expect(f.asked).toEqual([u(43101)]);
  });
  it("env down, a live broker in discovery: the discovered broker is taken", async () => {
    const cfg = await setup({ policy: "preferred", host: "127.0.0.1", port: 43111, discovered: 43112 });
    const f = fake({ 43112: "ok" });
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(43112), kind: "discovery" });
    expect(f.current()).toBe(u(43112));
  });
  it("env (remote port) down, nothing discovered: the local step (kind fallback; starting it is the caller's autoStartBroker)", async () => {
    const cfg = await setup({ policy: "preferred", host: "localhost", port: 43121 });
    const f = fake({});
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(43121), kind: "fallback", isLocal: true });
  });
  it("order pin, env, options.brokers: the first one that answers is taken", async () => {
    const cfg = await setup({ policy: "preferred", host: "127.0.0.1", port: 43131, discovered: 43139 });
    const all = fake({ 43130: "ok", 43131: "ok", 43132: "ok", 43139: "ok" });
    expect(await resolveBroker(cfg, all.b, nolog, ["127.0.0.1:43132"], u(43130))).toMatchObject({ url: u(43130), kind: "set_broker" });
    const noPin = fake({ 43131: "ok", 43132: "ok", 43139: "ok" });
    expect(await resolveBroker(cfg, noPin.b, nolog, ["127.0.0.1:43132"], u(43130))).toMatchObject({ url: u(43131), kind: "env" });
    const onlyList = fake({ 43133: "ok", 43139: "ok" });
    expect(await resolveBroker(cfg, onlyList.b, nolog, ["127.0.0.1:43132", "127.0.0.1:43133"], u(43130))).toMatchObject({
      url: u(43133),
      kind: "saved",
      source: "config (options)",
    });
    expect(onlyList.asked).toEqual([u(43130), u(43131), u(43132), u(43133)]);
  });
  it("options.brokers all down: discovery is taken; without discovery the local step", async () => {
    const cfg = await setup({ policy: "preferred", discovered: 43142 });
    const f = fake({ 43142: "ok" });
    expect(await resolveBroker(cfg, f.b, nolog, ["127.0.0.1:43141", "127.0.0.1:43143"], null)).toMatchObject({ url: u(43142), kind: "discovery" });
    const cfg2 = await setup({ policy: "preferred", port: 43145 });
    expect(await resolveBroker(cfg2, fake({}).b, nolog, ["127.0.0.1:43141"], null)).toMatchObject({ url: u(43145), kind: "fallback" });
  });
  it("a named broker that came back is taken by the next resolution (named brokers are asked first every time)", async () => {
    const cfg = await setup({ policy: "preferred", host: "127.0.0.1", port: 43151, discovered: 43152 });
    const answers: Record<number, Answer> = { 43152: "ok" };
    const f = fake(answers);
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(43152), kind: "discovery" });
    answers[43151] = "ok";
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(43151), kind: "env" });
  });
  it("a named old broker (no events) is taken as before (the caller's BROKER_TOO_OLD)", async () => {
    const cfg = await setup({ policy: "preferred", host: "127.0.0.1", port: 43161, discovered: 43162 });
    const f = fake({ 43161: "old", 43162: "ok" });
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(43161), kind: "env" });
  });
  it("a resolution that is no longer current does not move the URL", async () => {
    const cfg = await setup({ policy: "preferred", host: "127.0.0.1", port: 43171, discovered: 43172 });
    const f = fake({ 43172: "ok" });
    await resolveBroker(cfg, f.b, nolog, undefined, null, () => false);
    expect(f.current()).toBe("");
  });
});

describe("preferred: a named broker that answers but refuses is not gone around", () => {
  for (const status of [401, 403]) {
    it(`env answers ${status}, a live broker in discovery: UNAUTHORIZED, URL not moved`, async () => {
      const cfg = await setup({ policy: "preferred", host: "127.0.0.1", port: 43201, discovered: 43202 });
      const f = fake({ 43201: status, 43202: "ok" });
      await expect(resolveBroker(cfg, f.b, nolog, undefined, null)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(f.current()).toBe("");
    });
  }
  it("env answers 500 (not a broker's answer): BROKER_UNREACHABLE, discovery not taken", async () => {
    const cfg = await setup({ policy: "preferred", host: "127.0.0.1", port: 43211, discovered: 43212 });
    const f = fake({ 43211: 500, 43212: "ok" });
    await expect(resolveBroker(cfg, f.b, nolog, undefined, null)).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
    expect(f.current()).toBe("");
  });
  it("options.brokers: the first answers 401 and the second is alive: the second (also named) is taken", async () => {
    const cfg = await setup({ policy: "preferred", discovered: 43229 });
    const f = fake({ 43221: 401, 43222: "ok", 43229: "ok" });
    expect(await resolveBroker(cfg, f.b, nolog, ["127.0.0.1:43221", "127.0.0.1:43222"], null)).toMatchObject({ url: u(43222), kind: "saved" });
  });
  it("options.brokers: one answers 401, the other is down: UNAUTHORIZED, discovery not taken", async () => {
    const cfg = await setup({ policy: "preferred", discovered: 43239 });
    const f = fake({ 43231: 401, 43239: "ok" });
    await expect(resolveBroker(cfg, f.b, nolog, ["127.0.0.1:43231", "127.0.0.1:43232"], null)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("pin answers 403, env down: UNAUTHORIZED", async () => {
    const cfg = await setup({ policy: "preferred", host: "127.0.0.1", port: 43241, discovered: 43249 });
    const f = fake({ 43240: 403, 43249: "ok" });
    await expect(resolveBroker(cfg, f.b, nolog, undefined, u(43240))).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
