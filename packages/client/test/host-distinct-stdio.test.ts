/**
 * Issue #36 (BR-F) closing condition 3, at the stdio host: on one MCP session the tool results tell apart a name
 * conflict, a broker refusal, a send whose answer was lost (accepted or not: unknown, not resent), a send that never
 * left, an unregistered client and an explicit close; and a notice whose message id repeats across a broker switch
 * is still delivered.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files. The lost answer is made by a TCP relay in
 * front of a real broker: the request reaches the broker, the answer is dropped.
 */
import type { ChildProcess } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";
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
const poster = (port: number) => (path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);

/** A TCP relay to `target`. `dropSendAnswers(true)`: a /send-message request still reaches the target, its answer is dropped. */
async function relay(target: number) {
  let drop = false;
  let sendRequests = 0;
  let droppedAnswers = 0;
  let srv: Server | null = null;
  let port = 0;
  const socks = new Set<Socket>();
  const handler = (c: Socket) => {
    const u = connect(target, "127.0.0.1");
    socks.add(c);
    socks.add(u);
    let swallow = false;
    c.on("error", () => {});
    u.on("error", () => {});
    c.on("data", (d) => {
      if (d.toString("latin1").startsWith("POST /send-message")) {
        sendRequests++;
        if (drop) swallow = true;
      }
      u.write(d);
    });
    u.on("data", (d) => {
      if (swallow) {
        droppedAnswers++;
        c.destroy();
        u.destroy();
        return;
      }
      c.write(d);
    });
    c.on("close", () => {
      socks.delete(c);
      u.destroy();
    });
    u.on("close", () => {
      socks.delete(u);
      c.destroy();
    });
  };
  const up = async () => {
    srv = createServer(handler);
    await new Promise<void>((r) => srv!.listen(port, "127.0.0.1", r));
    port = (srv.address() as AddressInfo).port;
  };
  const down = () =>
    new Promise<void>((r) => {
      if (!srv) return r();
      const s = srv;
      srv = null;
      for (const x of socks) x.destroy();
      s.close(() => r());
    });
  await up();
  cleanups.push(down);
  return { port: () => port, up, down, dropSendAnswers: (v: boolean) => void (drop = v), sendRequests: () => sendRequests, droppedAnswers: () => droppedAnswers };
}

async function setup(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "am-host-distinct-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const common = {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_DISCOVERY_PORT: String(await freeUdpPort()),
    AGENT_MESSENGER_DISCOVERY_ADDR: "127.0.0.1",
  };
  const first = await startBrokerPort({ ...common, AGENT_MESSENGER_CONFIG: join(dir, "broker-config.json"), AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: join(dir, "original.json"), AGENT_MESSENGER_BROKER_ID: "original" });
  cleanups.push(() => stop(first.proc));
  const config = join(dir, "config.json");
  const clientEnv = (brokerPort: number) => {
    writeFileSync(config, JSON.stringify({ brokers: [`http://127.0.0.1:${brokerPort}`] }));
    return {
      ...common,
      AGENT_MESSENGER_CONFIG: config,
      AGENT_MESSENGER_STATE: join(dir, "local.json"),
      AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300",
      AGENT_MESSENGER_GRACE_MS: "60000",
      AGENT_MESSENGER_NAME: name,
    };
  };
  return { dir, common, PORT: first.port, clientEnv };
}

async function startClient(env: Record<string, string | undefined>) {
  const c = new McpTestClient({ ...env, AGENT_MESSENGER_PORT: String(await freeTcpPort()) });
  cleanups.push(() => c.close().then(() => undefined));
  return c;
}

describe("stdio host tells the failures apart (#36, closing condition 3)", () => {
  it("name conflict, broker refusal, lost answer, request never sent and explicit close are different results on one session", async () => {
    const NAME = "host-distinct-client";
    const { PORT, clientEnv } = await setup(NAME);
    const post = poster(PORT);
    const r = await relay(PORT);
    const c = await startClient(clientEnv(r.port()));
    expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000)).toBe(true);
    await c.initialize();
    await c.confirm();
    const ghost = (await post("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name: "ghost" })).id as string;
    const holder = (await post("/register", { pid: 99998, hostname: "holder-host", cwd: "/", name: "held-name" })).id as string;
    const hb = setInterval(() => {
      void post("/heartbeat", { id: ghost }).catch(() => {});
      void post("/heartbeat", { id: holder }).catch(() => {});
    }, 500);
    cleanups.push(() => clearInterval(hb));
    const results: Record<string, string> = {};

    // accepted
    const ok = await c.callTool("send_message", { to: "ghost", message: "accepted" });
    expect(ok.isError).not.toBe(true);

    // name conflict: a live holder keeps the name
    const taken = await c.callTool("set_name", { name: "held-name" });
    results.nameConflict = textOf(taken);
    expect(taken.isError).toBe(true);
    expect(results.nameConflict).toContain("NAME_TAKEN");

    // broker refusal: the broker answered
    const refused = await c.callTool("send_message", { to: "nobody-here", message: "refused" });
    results.refusal = textOf(refused);
    expect(refused.isError).toBe(true);
    expect(results.refusal).toMatch(/^Failed to send: /);

    // lost answer: the broker took the request, the answer never came back
    const sentBefore = r.sendRequests();
    r.dropSendAnswers(true);
    const lost = await c.callTool("send_message", { to: "ghost", message: "lost answer" });
    r.dropSendAnswers(false);
    results.unconfirmed = textOf(lost);
    expect(lost.isError).toBe(true);
    expect(results.unconfirmed).toMatch(/^Failed to send: SEND_UNCONFIRMED: /);
    expect(results.unconfirmed).toContain("may or may not have been accepted; it was not resent");
    expect(r.droppedAnswers()).toBe(1);

    // request never sent: nothing listens
    await r.down();
    expect(await until(async () => /ECONNREFUSED/.test(textOf(await c.callTool("list_peers"))), 8000)).toBe(true);
    const unsent = await c.callTool("send_message", { to: "ghost", message: "never sent" });
    results.unsent = textOf(unsent);
    expect(unsent.isError).toBe(true);
    expect(results.unsent).toMatch(/^Error \(send_message\): .*ECONNREFUSED/);
    expect(c.proc.exitCode).toBeNull();

    // no result reads as another one
    const marks: Record<string, RegExp> = { nameConflict: /NAME_TAKEN/, refusal: /not found/i, unconfirmed: /SEND_UNCONFIRMED/, unsent: /ECONNREFUSED/ };
    for (const [k, t] of Object.entries(results)) {
      for (const [m, re] of Object.entries(marks)) expect(re.test(t), `${k} vs ${m}: ${t}`).toBe(k === m);
      expect(t, k).not.toMatch(/INVALID_ARGUMENT|NOT_CONNECTED|CLOSED/);
    }

    // back: the same session works, under its own name; the lost-answer send was made once and nothing was resent
    await r.up();
    expect(await until(async () => (await c.callTool("list_peers")).isError !== true, 30000)).toBe(true);
    expect((await c.callTool("send_message", { to: "ghost", message: "after" })).isError).not.toBe(true);
    await sleep(1500);
    expect(r.sendRequests() - sentBefore).toBe(2);
    const peers = (await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string; id: string }[];
    expect(peers.filter((p) => p.name === "held-name").map((p) => p.id)).toEqual([holder]);
    expect(peers.some((p) => p.name === NAME)).toBe(true);

    // explicit close: the host ends and unregisters, unlike an outage (the process stayed above)
    const code = await c.close();
    expect(code).toBe(0);
    expect(await until(async () => !((await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string }[]).some((p) => p.name === NAME), 5000)).toBe(true);

    const inbox = (await post("/poll-messages", { id: ghost })).messages as { text: string }[];
    expect(inbox.map((m) => m.text)).toEqual(["accepted", "lost answer", "after"]);
  }, 180_000);

  it("a start that cannot register ends the host: no MCP session, no tool result that reads as a send failure", async () => {
    const { clientEnv } = await setup("host-distinct-unregistered");
    const c = new McpTestClient({
      ...clientEnv(await freeTcpPort()),
      AGENT_MESSENGER_DISCOVERY: "off",
      AGENT_MESSENGER_BROKER_CMD: "/nonexistent/agent-messenger-broker",
      AGENT_MESSENGER_PORT: String(await freeTcpPort()),
    });
    cleanups.push(() => c.close().then(() => undefined));
    const exited = await until(() => c.proc.exitCode !== null, 45000);
    expect(exited).toBe(true);
    expect(c.proc.exitCode).toBe(1);
    const err = c.stderrText();
    expect(err).toContain("BROKER_START_FAILED");
    expect(err).not.toContain("Registered as peer");
    expect(err).not.toContain("MCP connected");
    expect(err).not.toMatch(/SEND_UNCONFIRMED|NAME_TAKEN|INVALID_ARGUMENT/);
  }, 90_000);

  it("a pushed notice whose message id repeats on the broker switched to is delivered too", async () => {
    const NAME = "host-distinct-switch";
    const { dir, common, PORT, clientEnv } = await setup(NAME);
    const second = await startBrokerPort({ ...common, AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_CONFIG: join(dir, "second-config.json"), AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: join(dir, "second.json"), AGENT_MESSENGER_BROKER_ID: "second" });
    cleanups.push(() => stop(second.proc));
    const postA = poster(PORT);
    const postB = poster(second.port);
    const c = await startClient(clientEnv(PORT));
    expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000)).toBe(true);
    await c.initialize();
    await c.confirm();
    const pushed = () =>
      c.notifications
        .map((n) => n.params as { content?: string; meta?: { kind?: string; message_id?: unknown } } | undefined)
        .filter((p) => p?.meta?.kind === "message")
        .map((p) => ({ id: String(p!.meta!.message_id), text: p!.content }));

    const ghostA = (await postA("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name: "ghost" })).id as string;
    expect((await postA("/send-message", { to: NAME, from_id: ghostA, from_name: "ghost", text: "from original", mode: "push" })).ok).toBe(true);
    expect(await c.waitFor(() => pushed().length === 1, 10000)).toBe(true);

    const sw = await c.callTool("set_broker", { url: `http://127.0.0.1:${second.port}` });
    expect(sw.isError).not.toBe(true);
    expect(await until(async () => ((await postB("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string }[]).some((p) => p.name === NAME), 15000)).toBe(true);
    const ghostB = (await postB("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name: "ghost" })).id as string;
    expect((await postB("/send-message", { to: NAME, from_id: ghostB, from_name: "ghost", text: "from second", mode: "push" })).ok).toBe(true);
    expect(await c.waitFor(() => pushed().length === 2, 10000)).toBe(true);
    await sleep(800);
    const got = pushed();
    expect(got.map((g) => g.text)).toEqual(["from original", "from second"]);
    // the collision was really there: both brokers gave the same message id
    expect(got[1]!.id).toBe(got[0]!.id);
  }, 90_000);
});
