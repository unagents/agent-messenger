/**
 * Issue #50: the shape of the real Web host, isolated. AGENT_MESSENGER_HOST names route A, discovery is off, and
 * config.json lists route A first and an alternative route B after it.
 *
 * - strict (default): A that does not answer is kept; B is not taken (control).
 * - preferred: B from config.json is taken, at the start and while running; the tools answer on B (peer list, send
 *   ACK); at the start the local broker command (a marker file here) is not run.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files, synthetic tokens of this run only. Route A is
 * a loopback port here (the real one is a LAN address), so A's URL is also the URL of the local step.
 */
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startWeb } from "../src/hosts/web.js";
import { baseEnv, listenFree, sleep, startBrokerPort } from "./helpers.js";

const WEB_TOKEN = randomBytes(24).toString("base64url");
const WEB_NAME = "route-50-web";
const GRACE_MS = 1500;
type Web = Awaited<ReturnType<typeof startWeb>>;

async function freeTcpPort(): Promise<number> {
  const s = createServer();
  const port = await listenFree(s);
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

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

const poster = (port: number) => (path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);
type Post = ReturnType<typeof poster>;
const webIdOn = async (post: Post) =>
  ((await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string; id: string }[]).find((p) => p.name === WEB_NAME)?.id;
const answers = (port: number) => fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false);

/** route B is always a live broker; route A is a live broker (`aAlive`) or a free port nothing listens on */
async function setup(opts: { policy?: string; aAlive: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "am-route50-web-"));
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
  const brokerEnv = (id: string) => ({ ...common, AGENT_MESSENGER_CONFIG: join(dir, `${id}-config.json`), AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: join(dir, `${id}.json`), AGENT_MESSENGER_BROKER_ID: id });
  const b = await startBrokerPort(brokerEnv("route-b"), (p) => cleanups.push(() => stop(p)));
  const a = opts.aAlive ? await startBrokerPort(brokerEnv("route-a"), (p) => cleanups.push(() => stop(p))) : null;
  const portA = a ? a.port : await freeTcpPort();
  const portB = b.port;
  // the real file: route A first, the alternative after it
  writeFileSync(config, JSON.stringify({ brokers: [`http://127.0.0.1:${portA}`, `http://127.0.0.1:${portB}`] }));
  const webEnv: Record<string, string | undefined> = {
    ...common,
    AGENT_MESSENGER_CONFIG: config,
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(portA),
    AGENT_MESSENGER_STATE: join(dir, "local.json"),
    AGENT_MESSENGER_GRACE_MS: String(GRACE_MS),
    AGENT_MESSENGER_NAME: WEB_NAME,
    AGENT_MESSENGER_WEB_TOKEN: WEB_TOKEN,
    AGENT_MESSENGER_WEB_STATE: join(dir, "events.json"),
    // the local broker command only leaves a marker file
    AGENT_MESSENGER_BROKER_CMD: `touch ${marker}`,
  };
  if (opts.policy !== undefined) webEnv.AGENT_MESSENGER_BROKER_POLICY = opts.policy;
  return { webEnv, portA, portB, procA: a?.proc ?? null, postA: poster(portA), postB: poster(portB), marker, home: dir };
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

function start(webEnv: Record<string, string | undefined>, logs: string[], fatals: string[]) {
  return startWeb({ env: webEnv as never, port: 0, log: (m: string) => void logs.push(m), hub: { retryMinMs: 40, retryMaxMs: 150 }, onFatal: (r) => void fatals.push(r) });
}

const ghostOn = async (post: Post, name: string) => (await post("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name })).id as string;

describe("Issue #50: web host, env names route A, config.json lists A then B, discovery off", () => {
  it("preferred, A down at the start: the host starts on B; peer list and send answer on B; the local broker command is not run", async () => {
    const { webEnv, portA, portB, postB, marker } = await setup({ policy: "preferred", aAlive: false });
    const logs: string[] = [];
    const fatals: string[] = [];
    const web = await start(webEnv, logs, fatals);
    cleanups.push(() => web.close());
    expect(await until(async () => (await webIdOn(postB)) !== undefined, 15000)).toBe(true);
    const ghost = await ghostOn(postB, "ghost-b");
    const tool = await mcp(web);
    const list = await tool("list_peers");
    expect(list.isError).toBe(false);
    expect(list.text).toContain("Name: ghost-b");
    const sent = await tool("send_message", { to: "ghost-b", message: "via route B" });
    expect(sent.isError).toBe(false);
    expect(sent.text).toContain("Message sent to ghost-b");
    const inbox = (await postB("/poll-messages", { id: ghost })).messages as { text: string }[];
    expect(inbox.map((m) => m.text)).toEqual(["via route B"]);
    const gb = await tool("get_broker");
    console.log("R50_PREFERRED_START", JSON.stringify({ portA, portB, get_broker: gb.text.slice(0, 600) }));
    expect(gb.isError).toBe(false);
    expect(gb.text).toContain(`127.0.0.1:${portB}`);
    expect(gb.text).toContain("source: saved");
    // no local fallback while B answers: the command (a marker file here) is not run, A's port stays unanswered
    expect(existsSync(marker)).toBe(false);
    expect(logs.some((l) => l.includes("Starting local broker"))).toBe(false);
    expect(await answers(portA)).toBe(false);
    expect(fatals).toEqual([]);
  }, 60_000);

  it("strict (default), A down at the start: B is not taken", async () => {
    const { webEnv, portA, postB } = await setup({ aAlive: false });
    const logs: string[] = [];
    const fatals: string[] = [];
    let web: Web | null = null;
    let err: unknown = null;
    const p = start(webEnv, logs, fatals).then(
      (w) => ((web = w), "started" as const),
      (e) => ((err = e), "rejected" as const),
    );
    cleanups.push(async () => {
      await (web as Web | null)?.close();
    });
    const outcome = await Promise.race([p, sleep(20000).then(() => "pending" as const)]);
    // the start must end one way or the other within the window
    expect(outcome).not.toBe("pending");
    let listText = "";
    if (outcome === "started") {
      const tool = await mcp(web as unknown as Web);
      const list = await tool("list_peers");
      listText = list.text;
      expect(list.isError).toBe(true);
    } else if (outcome === "rejected") {
      // route A is a loopback URL here, so the host tries the local step on A's own port (startEnvLocalBroker); the
      // broker command here only leaves a marker file, so no broker answers and that start fails. With a non-loopback
      // address no local start is tried (packages/core/test/route-fallback-50.test.ts).
      expect(String((err as Error)?.message ?? err)).toMatch(/BROKER_(START_FAILED|UNREACHABLE)/);
    }
    console.log("R50_STRICT_START", JSON.stringify({ outcome, err: err ? String((err as Error)?.message ?? err).slice(0, 300) : null, listText: listText.slice(0, 300), logs: logs.slice(-6) }));
    expect(await webIdOn(postB)).toBeUndefined();
    expect(await answers(portA)).toBe(false);
  }, 60_000);

  it("preferred, A lost while running: the same host and MCP session move to B after the grace period; peer list and send answer on B", async () => {
    const { webEnv, portA, portB, procA, postA, postB } = await setup({ policy: "preferred", aAlive: true });
    const logs: string[] = [];
    const fatals: string[] = [];
    const web = await start(webEnv, logs, fatals);
    cleanups.push(() => web.close());
    // A answers: A is taken, B is not
    expect(await until(async () => (await webIdOn(postA)) !== undefined, 15000)).toBe(true);
    expect(await webIdOn(postB)).toBeUndefined();
    await ghostOn(postA, "ghost-a");
    const ghostB = await ghostOn(postB, "ghost-b");
    const tool = await mcp(web);
    expect((await tool("list_peers")).text).toContain("Name: ghost-a");
    expect((await tool("send_message", { to: "ghost-a", message: "on route A" })).text).toContain("Message sent to ghost-a");
    const sessions = web.sessionCount();

    await stop(procA!);
    const t0 = Date.now();
    expect(await until(async () => (await webIdOn(postB)) !== undefined, 90000)).toBe(true);
    const movedMs = Date.now() - t0;
    expect(await until(async () => !(await tool("list_peers")).isError, 15000)).toBe(true);
    const list = await tool("list_peers");
    expect(list.text).toContain("Name: ghost-b");
    expect(list.text).not.toContain("Name: ghost-a");
    const sent = await tool("send_message", { to: "ghost-b", message: "on route B" });
    expect(sent.isError).toBe(false);
    expect(sent.text).toContain("Message sent to ghost-b");
    const inbox = (await postB("/poll-messages", { id: ghostB })).messages as { text: string }[];
    expect(inbox.map((m) => m.text)).toEqual(["on route B"]);
    const gb = await tool("get_broker");
    console.log("R50_PREFERRED_RUNNING", JSON.stringify({ portA, portB, movedMs, get_broker: gb.text.slice(0, 600) }));
    expect(gb.text).toContain(`127.0.0.1:${portB}`);
    expect(gb.text).toContain("source: saved");
    expect(web.sessionCount()).toBe(sessions);
    expect(await answers(portA)).toBe(false);
    expect(fatals).toEqual([]);
  }, 150_000);

  it("strict (default), A lost while running: the host stays on A, B is not taken, the tools answer a connection failure", async () => {
    const { webEnv, portA, portB, procA, postA, postB } = await setup({ aAlive: true });
    const logs: string[] = [];
    const fatals: string[] = [];
    const web = await start(webEnv, logs, fatals);
    cleanups.push(() => web.close());
    expect(await until(async () => (await webIdOn(postA)) !== undefined, 15000)).toBe(true);
    await ghostOn(postB, "ghost-b");
    const tool = await mcp(web);
    expect((await tool("list_peers")).isError).toBe(false);

    await stop(procA!);
    // well past the grace period and several resolutions
    await sleep(40000);
    const list = await tool("list_peers");
    const gb = await tool("get_broker");
    console.log("R50_STRICT_RUNNING", JSON.stringify({ portA, portB, list: list.text.slice(0, 300), get_broker: gb.text.slice(0, 600), logs: logs.slice(-8) }));
    expect(list.isError).toBe(true);
    expect(list.text).toContain("ECONNREFUSED");
    expect(gb.text).toContain(`127.0.0.1:${portA}`);
    expect(gb.text).toContain("(not answering)");
    expect(gb.text).toContain("source: env");
    expect(list.text).not.toContain("Name: ghost-b");
    expect(await webIdOn(postB)).toBeUndefined();
    expect(await answers(portA)).toBe(false);
    expect(fatals).toEqual([]);
  }, 120_000);
});
