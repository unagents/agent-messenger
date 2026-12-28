/**
 * Issue #50: the stdio host in the shape of the real Web host, isolated. AGENT_MESSENGER_HOST names route A,
 * discovery is off, and config.json lists route A first and an alternative route B after it.
 *
 * - preferred: B from config.json is taken, at the start and while running (same process, same MCP session); the
 *   peer list and a send answer on B, a pull received on B is acknowledged at B, A's port stays unanswered and the
 *   local broker command (a marker file here) is not run.
 * - strict (default): A lost while running is kept; B is not taken (control).
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files. Route A is a loopback port here (the real
 * one is a LAN address), so A's URL is also the URL of the local step.
 */
import type { ChildProcess } from "node:child_process";
import { createSocket } from "node:dgram";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { baseEnv, listenFree, McpTestClient, sleep, startBrokerPort } from "./helpers.js";
import type { ToolResult } from "./helpers.js";

const NAME = "route-50-stdio";
const GRACE_MS = 1500;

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

const textOf = (r: ToolResult) => r.content.map((c) => c.text).join("\n");
const poster = (port: number) => (path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);
type Post = ReturnType<typeof poster>;
const idOn = async (post: Post) =>
  ((await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string; id: string }[]).find((p) => p.name === NAME)?.id;
const answers = (port: number) => fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false);
const ghostOn = async (post: Post, name: string) => (await post("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name })).id as string;

/** route B is always a live broker; route A is a live broker (`aAlive`) or a free port nothing listens on */
async function setup(opts: { policy?: string; aAlive: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "am-route50-stdio-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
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
  const clientEnv: Record<string, string | undefined> = {
    ...common,
    AGENT_MESSENGER_CONFIG: config,
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(portA),
    AGENT_MESSENGER_STATE: join(dir, "local.json"),
    AGENT_MESSENGER_GRACE_MS: String(GRACE_MS),
    AGENT_MESSENGER_NAME: NAME,
    // the local broker command only leaves a marker file
    AGENT_MESSENGER_BROKER_CMD: `touch ${marker}`,
  };
  if (opts.policy !== undefined) clientEnv.AGENT_MESSENGER_BROKER_POLICY = opts.policy;
  return { clientEnv, portA, portB, procA: a?.proc ?? null, postA: poster(portA), postB: poster(portB), stateB: join(dir, "route-b.json"), marker };
}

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

/** on route B: peer list, send (ACK of the send), a pull received and acknowledged at B */
async function roundOnB(c: McpTestClient, postB: Post, stateB: string, ghostB: string, tag: string) {
  expect(await until(async () => (await c.callTool("list_peers")).isError !== true, 15000)).toBe(true);
  const list = await c.callTool("list_peers");
  expect(textOf(list)).toContain("Name: ghost-b");
  const sent = await c.callTool("send_message", { to: "ghost-b", message: `${tag} to B` });
  expect(sent.isError).not.toBe(true);
  expect(textOf(sent)).toContain("Message sent to ghost-b");
  const inbox = (await postB("/poll-messages", { id: ghostB })).messages as { text: string }[];
  expect(inbox.map((m) => m.text)).toEqual([`${tag} to B`]);

  const me = await idOn(postB);
  expect(me).toBeDefined();
  const mark = `${tag}-ack-probe`;
  const before = c.notifications.length;
  expect((await postB("/send-message", { to: me, from_id: ghostB, from_name: "ghost-b", text: mark, mode: "pull" })).ok).toBe(true);
  expect(await c.waitFor(() => c.notifications.slice(before).some((n) => /"kind":"unread"/.test(JSON.stringify(n))), 10000)).toBe(true);
  const held = await until(() => (marked(stateB, mark)?.unacked ?? 0) === 1, 5000);
  const check = await c.callTool("check_messages");
  expect(check.isError).not.toBe(true);
  expect(textOf(check)).toContain(mark);
  const acked = await until(() => marked(stateB, mark)?.unacked === 0, 10000);
  const gb = await c.callTool("get_broker");
  return { held, acked, state: marked(stateB, mark), get_broker: textOf(gb).slice(0, 600) };
}

describe("Issue #50: stdio host, env names route A, config.json lists A then B, discovery off", () => {
  it("preferred, A down at the start: the host starts on B; peer list, send and the acknowledgement of a pull work on B", async () => {
    const { clientEnv, portA, portB, postB, stateB, marker } = await setup({ policy: "preferred", aAlive: false });
    const c = new McpTestClient(clientEnv);
    cleanups.push(() => c.close().then(() => undefined));
    expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000)).toBe(true);
    await c.initialize();
    await c.confirm();
    expect(await until(async () => (await idOn(postB)) !== undefined, 15000)).toBe(true);
    const ghostB = await ghostOn(postB, "ghost-b");
    const r = await roundOnB(c, postB, stateB, ghostB, "start");
    console.log("R50_STDIO_PREFERRED_START", JSON.stringify({ portA, portB, ...r }));
    expect(r.held).toBe(true);
    expect(r.acked).toBe(true);
    expect(r.get_broker).toContain(`127.0.0.1:${portB}`);
    expect(r.get_broker).toContain("source: saved");
    expect(await answers(portA)).toBe(false);
    expect(c.proc.exitCode).toBeNull();
    // no local fallback while B answers: the command (a marker file here) is not run
    expect(existsSync(marker)).toBe(false);
  }, 60_000);

  it("preferred, A lost while running: the same process and MCP session move to B; peer list, send and the acknowledgement of a pull work on B", async () => {
    const { clientEnv, portA, portB, procA, postA, postB, stateB, marker } = await setup({ policy: "preferred", aAlive: true });
    const c = new McpTestClient(clientEnv);
    cleanups.push(() => c.close().then(() => undefined));
    expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000)).toBe(true);
    await c.initialize();
    await c.confirm();
    const pid = c.proc.pid;
    // A answers: A is taken, B is not
    expect(await until(async () => (await idOn(postA)) !== undefined, 15000)).toBe(true);
    expect(await idOn(postB)).toBeUndefined();
    await ghostOn(postA, "ghost-a");
    const ghostB = await ghostOn(postB, "ghost-b");
    expect(textOf(await c.callTool("list_peers"))).toContain("Name: ghost-a");

    await stop(procA!);
    const t0 = Date.now();
    expect(await until(async () => (await idOn(postB)) !== undefined, 90000)).toBe(true);
    const movedMs = Date.now() - t0;
    const r = await roundOnB(c, postB, stateB, ghostB, "running");
    console.log("R50_STDIO_PREFERRED_RUNNING", JSON.stringify({ portA, portB, movedMs, ...r }));
    expect(textOf(await c.callTool("list_peers"))).not.toContain("Name: ghost-a");
    expect(r.held).toBe(true);
    expect(r.acked).toBe(true);
    expect(r.get_broker).toContain(`127.0.0.1:${portB}`);
    expect(r.get_broker).toContain("source: saved");
    expect(c.proc.pid).toBe(pid);
    expect(c.proc.exitCode).toBeNull();
    expect(await answers(portA)).toBe(false);
    // the move to B does not go through the local step: the command (a marker file here) is not run
    expect(existsSync(marker)).toBe(false);
  }, 150_000);

  it("strict (default), A lost while running: the host stays on A, B is not taken, the tools answer a connection failure", async () => {
    const { clientEnv, portA, portB, procA, postA, postB } = await setup({ aAlive: true });
    const c = new McpTestClient(clientEnv);
    cleanups.push(() => c.close().then(() => undefined));
    expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000)).toBe(true);
    await c.initialize();
    await c.confirm();
    expect(await until(async () => (await idOn(postA)) !== undefined, 15000)).toBe(true);
    await ghostOn(postB, "ghost-b");
    expect((await c.callTool("list_peers")).isError).not.toBe(true);

    await stop(procA!);
    // well past the grace period and several resolutions
    await sleep(25000);
    const list = await c.callTool("list_peers");
    const gb = await c.callTool("get_broker");
    console.log("R50_STDIO_STRICT_RUNNING", JSON.stringify({ portA, portB, list: textOf(list).slice(0, 300), get_broker: textOf(gb).slice(0, 600), exit: c.proc.exitCode }));
    expect(list.isError).toBe(true);
    expect(textOf(list)).toContain("ECONNREFUSED");
    expect(textOf(gb)).toContain(`127.0.0.1:${portA}`);
    expect(textOf(gb)).toContain("(not answering)");
    expect(textOf(gb)).toContain("source: env");
    expect(textOf(list)).not.toContain("Name: ghost-b");
    expect(await idOn(postB)).toBeUndefined();
    expect(await answers(portA)).toBe(false);
    expect(c.proc.exitCode).toBeNull();
  }, 120_000);
});
