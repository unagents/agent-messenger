/**
 * Form 114 (1)(2)(3)(6) with the real AgentMessenger and loopback brokers (R8 P1-P3 as tests). Isolation as
 * attach-real.test.ts. One messenger at a time: each test closes its own.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentMessenger, ALREADY_ATTACHED, CALL_CANCELLED } from "../../core/src/index.js";
import { CONFIRM_TOOL_DESCRIPTOR } from "../../core/src/channel.js";
import type { McpServerLike } from "../../core/src/attach.js";
import { baseEnv, sleep, startBrokerPort } from "./helpers.js";

const TOKEN = "attach-real-token";
let dir: string;
let port: number;
let broker: ChildProcess;
let origHome: string | undefined;

function env(p: number, name: string): Record<string, string | undefined> {
  return {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(p),
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
    AGENT_MESSENGER_NAME: name,
  };
}

async function raw<T = any>(path: string, body: unknown, p = port): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${p}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return (await r.json()) as T;
}

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(50);
  }
  return pred();
}

/** an AgentMessenger attached to an SDK Server, linked in memory to an SDK Client that records the notifications */
async function setup(name: string, p = port, connect = true) {
  const m = new AgentMessenger({ env: env(p, name), log: () => {} });
  const server = new Server({ name: "t", version: "0" }, { capabilities: {}, instructions: m.instructions() });
  // the SDK's Server is not assignable to McpServerLike under strict types (fallbackRequestHandler's request type):
  // left to the design (report of M2), cast here
  await m.attach(server as unknown as McpServerLike);
  const notes: { method: string; params?: any }[] = [];
  const client = new Client({ name: "c", version: "0" });
  client.fallbackNotificationHandler = async (n) => void notes.push(n as any);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  if (connect) await m.connect();
  const channel = () => notes.filter((n) => n.method === "notifications/claude/channel");
  const kinds = () => channel().map((n) => n.params.meta.kind as string);
  const confirm = async () => {
    expect(await until(() => kinds().includes("confirm"), 3000)).toBe(true);
    const token = channel().find((n) => n.params.meta.kind === "confirm")!.params.meta.token;
    const r = await client.callTool({ name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token } });
    expect(r.isError).toBeUndefined();
  };
  const done = async () => {
    await m.close().catch(() => {});
    await client.close().catch(() => {});
  };
  return { m, server, client, notes, channel, kinds, confirm, done };
}

const send = (to: string, text: string, mode: "pull" | "push", p = port) => raw("/send-message", { to, from_id: "cli", from_name: "tester", text, mode }, p);

function brokerEnv(state: string): Record<string, string | undefined> {
  return {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_PORT: "0",
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_STATE: join(dir, state),
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
  };
}

async function stop(p: ChildProcess | undefined): Promise<void> {
  if (!p || p.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    p.once("exit", () => resolve());
    p.kill("SIGTERM");
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "am-attach-r8-"));
  origHome = process.env.HOME;
  process.env.HOME = dir;
  ({ proc: broker, port } = await startBrokerPort({
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_PORT: "0",
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_STATE: join(dir, "broker.json"),
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
  }));
});

afterAll(async () => {
  if (broker && broker.exitCode === null) {
    await new Promise<void>((resolve) => {
      broker.once("exit", () => resolve());
      broker.kill("SIGTERM");
    });
  }
  if (origHome === undefined) delete process.env.HOME;
  else process.env.HOME = origHome;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("attach fixes of form 114 (real AgentMessenger, real brokers)", () => {
  it("(1) a broker switch empties what attach noticed: the new broker's push with the same id goes out (R8 P1)", async () => {
    const b2 = await startBrokerPort(brokerEnv("broker2.json"));
    try {
      const s = await setup("r8-switch");
      await s.confirm();
      const r1 = await send("r8-switch", "old pull", "pull");
      expect(await until(() => s.kinds().includes("unread"), 3000)).toBe(true);
      await s.m.set_broker({ url: `http://127.0.0.1:${b2.port}`, persist: false });
      const r2 = await send("r8-switch", "new push", "push", b2.port);
      // the same id on both brokers is the case of R8 P1
      expect(typeof r1.message_id).toBe("number");
      expect(r2.message_id).toBe(r1.message_id);
      expect(await until(() => s.channel().some((n) => n.params.content === "new push"), 3000)).toBe(true);
      await s.done();
    } finally {
      await stop(b2.proc);
    }
  });

  it("(2) a handler that throws after next(): the push is noticed once, then acknowledged (R8 P2)", async () => {
    const s = await setup("r8-throw");
    await s.confirm();
    let calls = 0;
    s.m.on("push", async (_e, next) => {
      calls += 1;
      await next();
      if (calls === 1) throw new Error("after next");
    });
    await send("r8-throw", "once", "push");
    expect(await until(() => calls >= 2, 10000)).toBe(true);
    await sleep(300);
    expect(s.channel().filter((n) => n.params.content === "once").length).toBe(1);
    const buffered = await raw<{ messages: unknown[] }>("/get-buffered-messages", { id: s.m.peer.id });
    expect(buffered.messages).toEqual([]);
    await s.done();
  }, 20000);

  it("(3) attach after close is ALREADY_ATTACHED even without an earlier attach; nothing is put on the server (R8 P3)", async () => {
    const m = new AgentMessenger({ env: env(port, "r8-closed"), log: () => {} });
    await m.close();
    const server = new Server({ name: "t", version: "0" }, { capabilities: {} });
    await expect(m.attach(server as unknown as McpServerLike)).rejects.toMatchObject({ code: ALREADY_ATTACHED });
    expect(server.fallbackRequestHandler).toBeUndefined();
    expect(server.oninitialized).toBeUndefined();
  });

  it("(6) a check_messages tool call cancelled while it took the messages puts them back as unread", async () => {
    const s = await setup("r8-cancel");
    await send("r8-cancel", "keep me", "pull");
    await sleep(300);
    const ac = new AbortController();
    const call = s.m.tools.call("check_messages", {}, { signal: ac.signal });
    setTimeout(() => ac.abort(), 0);
    const r = await call;
    expect(JSON.stringify(r.content)).toContain(CALL_CANCELLED);
    await sleep(300);
    const again = await s.m.check_messages();
    expect(again.messages.map((m) => m.text)).toEqual(["keep me"]);
    await s.done();
  });
});
