import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig, resolveBroker } from "../src/index.js";

// Issue #50: the shape of the real Web host. AGENT_MESSENGER_HOST names route A (LAN), discovery is off, and
// config.json lists route A first and an alternative route B after it. resolveBroker level, loopback URLs only:
// /health is answered by a fake, nothing is listened on.

const dir = mkdtempSync(join(tmpdir(), "am-route50-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NEW = { status: "ok", version: "0.14.0", features: ["events"] };
const u = (port: number) => `http://127.0.0.1:${port}`;
const nolog = () => {};
let n = 0;

/** env names 127.0.0.1:`a` (when `host` is not false); config.json lists `listed` in that order; discovery off. */
function setup(opts: { policy?: string; a: number; listed: number[]; host?: boolean }) {
  const configFile = join(dir, `config-${++n}.json`);
  writeFileSync(configFile, JSON.stringify({ brokers: opts.listed.map((p) => `127.0.0.1:${p}`) }));
  const env: Record<string, string> = { AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_PORT: String(opts.a) };
  if (opts.host !== false) env.AGENT_MESSENGER_HOST = "127.0.0.1";
  if (opts.policy !== undefined) env.AGENT_MESSENGER_BROKER_POLICY = opts.policy;
  return { ...loadConfig(env), stateDir: join(dir, "state"), clientFile: join(dir, `client-${n}.json`), configFile };
}

/** /health answers only on the ports in `alive`. */
function fake(alive: number[]) {
  let url = "";
  const probed: string[] = [];
  const asked: string[] = [];
  const up = (x: string) => alive.includes(Number(new URL(x).port));
  const b = {
    setUrl: (x: string) => {
      url = x;
    },
    getUrl: () => url,
    health: async (x?: string) => {
      asked.push(x ?? url);
      return up(x ?? url) ? NEW : null;
    },
    probe: async (x: string) => {
      probed.push(x);
      return up(x) ? { kind: "ok", health: NEW } : { kind: "unreachable" };
    },
  };
  return { b: b as never, probed, asked, current: () => url };
}

describe("Issue #50: env names route A, config.json lists A then B, discovery off", () => {
  it("strict (default), A down, B alive: A is kept, B is not asked", async () => {
    const cfg = setup({ a: 45001, listed: [45001, 45002] });
    const f = fake([45002]);
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(45001), kind: "env" });
    expect(f.probed).toEqual([]);
    expect(f.asked).toEqual([]);
  });

  it("preferred, A down, B alive: B from config.json is taken, not the local fallback", async () => {
    const cfg = setup({ policy: "preferred", a: 45011, listed: [45011, 45012] });
    const f = fake([45012]);
    const r = await resolveBroker(cfg, f.b, nolog, undefined, null);
    expect(r).toMatchObject({ url: u(45012), kind: "saved" });
    expect(r.source).toBe(`config ${cfg.configFile}`);
    expect(f.current()).toBe(u(45012));
    expect(f.probed).toEqual([u(45011)]);
    expect(f.asked).toEqual([u(45011), u(45012)]);
  });

  it("preferred, A alive: A is taken as env, config.json is not asked", async () => {
    const cfg = setup({ policy: "preferred", a: 45021, listed: [45021, 45022] });
    const f = fake([45021, 45022]);
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(45021), kind: "env" });
    expect(f.asked).toEqual([]);
  });

  it("preferred, A back after a stay on B: the next resolution takes A again", async () => {
    const cfg = setup({ policy: "preferred", a: 45031, listed: [45031, 45032] });
    expect(await resolveBroker(cfg, fake([45032]).b, nolog, undefined, null)).toMatchObject({ url: u(45032), kind: "saved" });
    expect(await resolveBroker(cfg, fake([45031, 45032]).b, nolog, undefined, null)).toMatchObject({ url: u(45031), kind: "env" });
  });

  it("preferred, A and B both down: the local step is what is left (kind fallback)", async () => {
    const cfg = setup({ policy: "preferred", a: 45041, listed: [45041, 45042] });
    expect(await resolveBroker(cfg, fake([]).b, nolog, undefined, null)).toMatchObject({ kind: "fallback", isLocal: true });
  });

  it("no env host, A down, B alive: B from config.json is taken under strict too", async () => {
    const cfg = setup({ a: 45051, listed: [45051, 45052], host: false });
    const f = fake([45052]);
    expect(await resolveBroker(cfg, f.b, nolog, undefined, null)).toMatchObject({ url: u(45052), kind: "saved" });
  });
});
