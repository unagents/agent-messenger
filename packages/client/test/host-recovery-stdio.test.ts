/**
 * Issue #36 (BR-F): a started stdio host keeps its MCP session while the broker is down, answers the tools with a
 * connection failure (not an empty list, not INVALID_ARGUMENT), and the same session works again after the broker
 * is back. Recovery itself is core's (BR-D); nothing here is host logic.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files (same scheme as reresolve.test.ts).
 */
import type { ChildProcess } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { baseEnv, listenFree, McpTestClient, sleep, startBrokerPort } from "./helpers.js";
import type { ToolResult } from "./helpers.js";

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

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "am-host-recovery-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, "config.json");
  const common = {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_DISCOVERY_PORT: String(await freeUdpPort()),
    AGENT_MESSENGER_DISCOVERY_ADDR: "127.0.0.1",
    AGENT_MESSENGER_CONFIG: config,
  };
  const env0 = { ...common, AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: join(dir, "original.json"), AGENT_MESSENGER_BROKER_ID: "original" };
  const first = await startBrokerPort(env0);
  cleanups.push(() => stop(first.proc));
  const PORT = first.port;
  writeFileSync(config, JSON.stringify({ brokers: [`http://127.0.0.1:${PORT}`] }));
  const clientEnv = {
    ...common,
    AGENT_MESSENGER_PORT: String(await freeTcpPort()),
    AGENT_MESSENGER_STATE: join(dir, "local.json"),
    AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300",
    // long grace: the outage of this test never reaches the local fallback, the client waits on the same URL
    AGENT_MESSENGER_GRACE_MS: "60000",
    AGENT_MESSENGER_NAME: "host-recovery-client",
  };
  return { proc: first.proc, brokerEnv: { ...env0, AGENT_MESSENGER_PORT: String(PORT) }, clientEnv, PORT };
}

describe("stdio host across a broker outage (#36)", () => {
  it("keeps the MCP session, answers a connection failure while the broker is down, and works again after it is back", async () => {
    const { proc, brokerEnv, clientEnv, PORT } = await setup();
    const post = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${PORT}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);

    const c = new McpTestClient(clientEnv);
    cleanups.push(() => c.close().then(() => undefined));
    expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000)).toBe(true);
    await c.initialize();
    await c.confirm();
    const pid = c.proc.pid;
    const ghost = (await post("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name: "ghost" })).id as string;

    // before the outage
    const preList = await c.callTool("list_peers");
    expect(preList.isError).not.toBe(true);
    expect(textOf(preList)).toContain("Name: ghost");
    const preSend = await c.callTool("send_message", { to: "ghost", message: "before outage" });
    expect(preSend.isError).not.toBe(true);
    expect(textOf(await c.callTool("check_messages"))).toBe("No new messages.");

    // broker down: each tool answers a connection failure on the same session
    await stop(proc);
    expect(await until(() => /unreachable/.test(c.stderrText()), 8000)).toBe(true);
    for (const [name, args] of [["list_peers", undefined], ["send_message", { to: "ghost", message: "during outage" }], ["check_messages", undefined]] as const) {
      const r = await c.callTool(name, args as Record<string, unknown> | undefined);
      const t = textOf(r);
      expect(r.isError, name).toBe(true);
      expect(t, name).toMatch(new RegExp(`^Error \\(${name}\\): .*ECONNREFUSED`));
      expect(t, name).not.toMatch(/INVALID_ARGUMENT|Found \d+ peer|No peers|No new messages|Message sent/);
    }
    expect(c.proc.exitCode).toBeNull();

    // broker back on the same port and state: no host restart, no new initialize
    const again = await startBrokerPort(brokerEnv);
    cleanups.push(() => stop(again.proc));
    expect(await until(() => /reachable again/.test(c.stderrText()), 20000)).toBe(true);
    expect(await until(async () => (await c.callTool("list_peers")).isError !== true, 10000)).toBe(true);
    const peers = (await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string; id: string }[];
    const me = peers.find((p) => p.name === "host-recovery-client");
    expect(me).toBeDefined();
    const before = c.notifications.length;
    expect((await post("/send-message", { to: me!.id, from_id: ghost, from_name: "ghost", text: "after recovery", mode: "pull" })).ok).toBe(true);
    expect(await c.waitFor(() => c.notifications.slice(before).some((n) => /"kind":"unread"/.test(JSON.stringify(n)) && /ghost/.test(JSON.stringify(n))), 10000)).toBe(true);

    const upList = await c.callTool("list_peers");
    expect(upList.isError).not.toBe(true);
    expect(textOf(upList)).toContain("Name: ghost");
    const upSend = await c.callTool("send_message", { to: "ghost", message: "after outage" });
    expect(upSend.isError).not.toBe(true);
    expect(textOf(upSend)).toContain("Message sent to ghost");
    const upCheck = await c.callTool("check_messages");
    expect(upCheck.isError).not.toBe(true);
    expect(textOf(upCheck)).toContain("after recovery");
    expect(c.proc.pid).toBe(pid);
    expect(c.proc.exitCode).toBeNull();

    // the send refused during the outage was not sent later on its own
    await sleep(1500);
    const inbox = (await post("/poll-messages", { id: ghost })).messages as { text: string }[];
    expect(inbox.map((m) => m.text)).toEqual(["before outage", "after outage"]);
  }, 120_000);
});
