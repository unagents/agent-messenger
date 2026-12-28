/**
 * Issue #50: two routes to the SAME broker. One real broker, two independent TCP proxies in front of it: route A (the
 * one AGENT_MESSENGER_HOST names) and route B (listed after A in config.json). Discovery is off, policy is preferred.
 *
 * - A down at the start, and A cut while running: the web host is on B; it is registered again at the same broker,
 *   a send is delivered, a pull received over B is read with check_messages and acknowledged (gone from the unread
 *   store of the broker).
 * - while B answers, the local broker command is never run (the command is a marker file here).
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files, synthetic tokens of this run only. Both
 * routes are loopback ports here (the real ones are a LAN and a Tailscale address).
 */
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect as netConnect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startWeb } from "../src/hosts/web.js";
import { baseEnv, sleep, startBrokerPort } from "./helpers.js";

const WEB_TOKEN = randomBytes(24).toString("base64url");
const WEB_NAME = "route-50-proxy-web";
const GRACE_MS = 1500;
type Web = Awaited<ReturnType<typeof startWeb>>;

async function freeUdpPort(): Promise<number> {
  const s = createSocket("udp4");
  await new Promise<void>((r) => s.bind(0, "127.0.0.1", () => r()));
  const port = s.address().port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function until(pred: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(100);
  }
  return pred();
}

function stop(p: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (p.exitCode !== null) return resolve();
    p.once("exit", () => resolve());
    p.kill("SIGTERM");
  });
}

/** a TCP proxy to 127.0.0.1:`target`; `cut` closes the listener and every connection (the port then refuses) */
async function proxyTo(target: number) {
  const socks = new Set<Socket>();
  let conns = 0;
  const server = createServer((c) => {
    conns++;
    const u = netConnect(target, "127.0.0.1");
    socks.add(c);
    socks.add(u);
    c.pipe(u);
    u.pipe(c);
    const end = () => {
      c.destroy();
      u.destroy();
      socks.delete(c);
      socks.delete(u);
    };
    c.on("error", end);
    u.on("error", end);
    c.on("close", end);
    u.on("close", end);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  let closed = false;
  const cut = async () => {
    if (closed) return;
    closed = true;
    const done = new Promise<void>((r) => server.close(() => r()));
    for (const s of [...socks]) s.destroy();
    socks.clear();
    await done;
  };
  return { port, conns: () => conns, cut };
}

const poster = (port: number) => (path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);
type Post = ReturnType<typeof poster>;
const webIdsOn = async (post: Post) =>
  ((await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string; id: string }[]).filter((p) => p.name === WEB_NAME).map((p) => p.id);
const answers = (port: number) => fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false);
const ghostOn = async (post: Post, name: string) => (await post("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name })).id as string;

/** messages in a broker state file that carry `mark`, split by the acknowledged flag (acknowledged ones are dropped from the store) */
function marked(file: string, mark: string): { unacked: number; total: number } | null {
  try {
    const st = JSON.parse(readFileSync(file, "utf8")) as { messages?: { acknowledged?: number }[]; held?: unknown[] };
    const hit = [...(st.messages ?? []), ...((st.held ?? []) as { acknowledged?: number }[])].filter((m) => JSON.stringify(m).includes(mark));
    return { total: hit.length, unacked: hit.filter((m) => (m as { acknowledged?: number }).acknowledged !== 1).length };
  } catch {
    return null;
  }
}

/** one real broker, route A and route B are two proxies to it; the local broker command only leaves a marker file */
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "am-route50-proxy-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  // startWeb runs in this process and the state directory comes from os.homedir(): point HOME at the temp directory
  const home = process.env.HOME;
  process.env.HOME = dir;
  cleanups.push(() => {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  });
  const config = join(dir, "config.json");
  const marker = join(dir, "local-broker-started");
  const common = {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_CLIENT_STATE: join(dir, "client-state.json"),
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_DISCOVERY_PORT: String(await freeUdpPort()),
    AGENT_MESSENGER_DISCOVERY_ADDR: "127.0.0.1",
    AGENT_MESSENGER_DISCOVERY: "off",
  };
  const state = join(dir, "broker.json");
  const broker = await startBrokerPort(
    { ...common, AGENT_MESSENGER_CONFIG: join(dir, "broker-config.json"), AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: state, AGENT_MESSENGER_BROKER_ID: "route-50-one-broker" },
    (p) => cleanups.push(() => stop(p)),
  );
  const a = await proxyTo(broker.port);
  const b = await proxyTo(broker.port);
  cleanups.push(() => a.cut());
  cleanups.push(() => b.cut());
  // the real file: route A first, the alternative after it
  writeFileSync(config, JSON.stringify({ brokers: [`http://127.0.0.1:${a.port}`, `http://127.0.0.1:${b.port}`] }));
  const webEnv: Record<string, string | undefined> = {
    ...common,
    AGENT_MESSENGER_CONFIG: config,
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(a.port),
    AGENT_MESSENGER_STATE: join(dir, "local.json"),
    AGENT_MESSENGER_GRACE_MS: String(GRACE_MS),
    AGENT_MESSENGER_NAME: WEB_NAME,
    AGENT_MESSENGER_WEB_TOKEN: WEB_TOKEN,
    AGENT_MESSENGER_WEB_STATE: join(dir, "events.json"),
    AGENT_MESSENGER_BROKER_POLICY: "preferred",
    AGENT_MESSENGER_BROKER_CMD: `touch ${marker}`,
  };
  return { webEnv, a, b, brokerPort: broker.port, post: poster(broker.port), state, marker };
}

/** one MCP HTTP session on the web host; every tool call goes through it */
async function mcp(web: Web) {
  let rpcId = 1;
  async function http(body: unknown, session?: string) {
    const headers: Record<string, string> = { authorization: `Bearer ${WEB_TOKEN}`, accept: "application/json, text/event-stream", "content-type": "application/json" };
    if (session) headers["mcp-session-id"] = session;
    const res = await fetch(`http://127.0.0.1:${web.port}/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
    const text = await res.text();
    let json: any = undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      // not JSON
    }
    return { status: res.status, session: res.headers.get("mcp-session-id"), json };
  }
  const init = await http({ jsonrpc: "2.0", id: rpcId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  expect(init.status).toBe(200);
  const session = init.session!;
  await http({ jsonrpc: "2.0", method: "notifications/initialized" }, session);
  return async function tool(name: string, args: Record<string, unknown> = {}) {
    const r = await http({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }, session);
    expect(r.status, `${name} http status`).toBe(200);
    expect(r.json?.error, name).toBeUndefined();
    const text = ((r.json?.result?.content ?? []) as { text?: string }[]).map((c) => c.text ?? "").join("\n");
    return { isError: r.json?.result?.isError === true, text };
  };
}
type Tool = Awaited<ReturnType<typeof mcp>>;

function start(webEnv: Record<string, string | undefined>, logs: string[], fatals: string[]) {
  return startWeb({ env: webEnv as never, port: 0, log: (m: string) => void logs.push(m), hub: { retryMinMs: 40, retryMaxMs: 150 }, onFatal: (r) => void fatals.push(r) });
}

/** over route B: registered once at the broker, peer list, a send delivered, a pull read and acknowledged */
async function roundOverB(tool: Tool, post: Post, state: string, ghost: string, tag: string) {
  expect(await until(async () => !(await tool("list_peers")).isError, 15000)).toBe(true);
  expect((await tool("list_peers")).text).toContain("Name: ghost");
  const sent = await tool("send_message", { to: "ghost", message: `${tag} over B` });
  expect(sent.isError).toBe(false);
  expect(sent.text).toContain("Message sent to ghost");
  const inbox = (await post("/poll-messages", { id: ghost })).messages as { text: string }[];
  expect(inbox.map((m) => m.text)).toEqual([`${tag} over B`]);

  let ids: string[] = [];
  expect(await until(async () => (ids = await webIdsOn(post)).length === 1, 15000)).toBe(true);
  const mark = `${tag}-ack-probe`;
  expect((await post("/send-message", { to: ids[0], from_id: ghost, from_name: "ghost", text: mark, mode: "pull" })).ok).toBe(true);
  const held = await until(() => (marked(state, mark)?.unacked ?? 0) === 1, 5000);
  let readText = "";
  const read = await until(async () => {
    const r = await tool("check_messages");
    if (r.text.includes(mark)) readText = r.text;
    return r.text.includes(mark);
  }, 15000);
  const acked = await until(() => marked(state, mark)?.unacked === 0, 10000);
  const gb = await tool("get_broker");
  return { ids, held, read, acked, state: marked(state, mark), readText: readText.slice(0, 200), get_broker: gb.text.slice(0, 600) };
}

describe("Issue #50: web host, preferred, route A and route B are two proxies to one broker", () => {
  it("A down at the start: the host is on B; registered, send delivered, pull read and acknowledged over B; the local broker command is not run", async () => {
    const { webEnv, a, b, post, state, marker } = await setup();
    await a.cut();
    const logs: string[] = [];
    const fatals: string[] = [];
    const web = await start(webEnv, logs, fatals);
    cleanups.push(() => web.close());
    expect(await until(async () => (await webIdsOn(post)).length === 1, 15000)).toBe(true);
    const ghost = await ghostOn(post, "ghost");
    const tool = await mcp(web);
    const r = await roundOverB(tool, post, state, ghost, "start");
    console.log("R50_PROXY_START", JSON.stringify({ portA: a.port, portB: b.port, connsA: a.conns(), connsB: b.conns(), ...r, markerExists: existsSync(marker) }));
    expect(r.held).toBe(true);
    expect(r.read).toBe(true);
    expect(r.acked).toBe(true);
    expect(r.get_broker).toContain(`127.0.0.1:${b.port}`);
    expect(r.get_broker).toContain("source: saved");
    expect(a.conns()).toBe(0);
    expect(b.conns()).toBeGreaterThan(0);
    // no local fallback while B answers
    expect(existsSync(marker)).toBe(false);
    expect(logs.some((l) => l.includes("Starting local broker"))).toBe(false);
    expect(await answers(a.port)).toBe(false);
    expect(fatals).toEqual([]);
  }, 90_000);

  it("A cut while running: the same host and MCP session move to B; registered again at the same broker, send delivered, pull read and acknowledged over B; the local broker command is not run", async () => {
    const { webEnv, a, b, post, state, marker } = await setup();
    const logs: string[] = [];
    const fatals: string[] = [];
    const web = await start(webEnv, logs, fatals);
    cleanups.push(() => web.close());
    expect(await until(async () => (await webIdsOn(post)).length === 1, 15000)).toBe(true);
    const ghost = await ghostOn(post, "ghost");
    const tool = await mcp(web);
    // A answers: A is the route in use, B is not used
    const before = await tool("get_broker");
    expect(before.text).toContain(`127.0.0.1:${a.port}`);
    expect((await tool("send_message", { to: "ghost", message: "over A" })).text).toContain("Message sent to ghost");
    expect(((await post("/poll-messages", { id: ghost })).messages as { text: string }[]).map((m) => m.text)).toEqual(["over A"]);
    expect(a.conns()).toBeGreaterThan(0);
    const connsBBefore = b.conns();
    const sessions = web.sessionCount();

    // measured from just before the cut: the grace period starts at the first failure, which cannot come earlier
    const t0 = Date.now();
    await a.cut();
    expect(await until(async () => (await tool("get_broker")).text.split("\n")[0]!.includes(`127.0.0.1:${b.port}`) || (await tool("list_peers")).isError === false && b.conns() > connsBBefore, 90000)).toBe(true);
    const movedMs = Date.now() - t0;
    // the host stays on A for the whole grace period before it moves
    expect(movedMs).toBeGreaterThanOrEqual(GRACE_MS);
    const r = await roundOverB(tool, post, state, ghost, "running");
    console.log("R50_PROXY_RUNNING", JSON.stringify({ portA: a.port, portB: b.port, movedMs, connsA: a.conns(), connsBBefore, connsB: b.conns(), ...r, markerExists: existsSync(marker), logs: logs.slice(-8) }));
    expect(r.held).toBe(true);
    expect(r.read).toBe(true);
    expect(r.acked).toBe(true);
    expect(r.get_broker).toContain(`127.0.0.1:${b.port}`);
    expect(r.get_broker).toContain("source: saved");
    expect(b.conns()).toBeGreaterThan(connsBBefore);
    expect(web.sessionCount()).toBe(sessions);
    // no local fallback while B answers
    expect(existsSync(marker)).toBe(false);
    expect(logs.some((l) => l.includes("Starting local broker"))).toBe(false);
    expect(await answers(a.port)).toBe(false);
    expect(fatals).toEqual([]);
  }, 150_000);
});
