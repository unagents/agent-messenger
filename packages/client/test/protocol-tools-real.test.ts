/**
 * Protocol tools (#52) end to end: a real broker (child process), the subject and the receiver as two AgentMessengers
 * of this process (instanceId), the receiver attached to an SDK Server that an SDK Client talks to.
 * Isolation as attach-real.test.ts.
 */
import type { ChildProcess } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentMessenger } from "../../core/src/index.js";
import { CONFIRM_TOOL_DESCRIPTOR } from "../../core/src/channel.js";
import { baseEnv, sleep, startBrokerPort } from "./helpers.js";

const TOKEN = "protocol-tools-real-token";
let dir: string;
let port: number;
let broker: ChildProcess;
let origHome: string | undefined;

function env(name: string): Record<string, string | undefined> {
  return {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(port),
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
    AGENT_MESSENGER_NAME: name,
  };
}

async function raw<T = any>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return (await r.json()) as T;
}

async function until(pred: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(50);
  }
  return await pred();
}

/** the receiver: an AgentMessenger attached to an SDK Server, linked in memory to an SDK Client */
async function receiver(name: string, instanceId: number) {
  const logs: string[] = [];
  const m = new AgentMessenger({ env: env(name), log: (s) => void logs.push(s), instanceId });
  const server = new Server({ name: "t", version: "0" }, { capabilities: {}, instructions: m.instructions() });
  await m.attach(server);
  const notes: { method: string; params?: any }[] = [];
  const client = new Client({ name: "c", version: "0" });
  client.fallbackNotificationHandler = async (n) => void notes.push(n as any);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  await m.connect();
  const channel = () => notes.filter((n) => n.method === "notifications/claude/channel");
  const kinds = () => channel().map((n) => n.params.meta.kind as string);
  expect(await until(() => kinds().includes("confirm"), 3000)).toBe(true);
  const token = channel().find((n) => n.params.meta.kind === "confirm")!.params.meta.token;
  expect((await client.callTool({ name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token } })).isError).toBeUndefined();
  const unread = () => channel().filter((n) => n.params.meta.kind === "unread").map((n) => n.params.content as string);
  const toolNames = async () => (await client.listTools()).tools.map((t) => t.name);
  const done = async () => {
    await m.close().catch(() => {});
    await client.close().catch(() => {});
  };
  return { m, client, notes, logs, unread, toolNames, done };
}

const textOf = (r: any): string => (r.content as { type: string; text: string }[]).map((c) => c.text).join("\n");

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "am-protocol-tools-real-"));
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

describe("protocol tools (#52): subject -> broker -> receiver, real broker", () => {
  it("the tools a message offers appear in the receiver's session, the notice points at them, a call reaches the subject", async () => {
    const subject = new AgentMessenger({ env: env("pt-subject"), log: () => {}, instanceId: 1 });
    await subject.connect();
    const calls: { args: Record<string, unknown>; from: string }[] = [];
    subject.serveProtocolTools("demo", [
      {
        name: "status",
        description: "Show the status of a task",
        inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
        handler: (args, from) => {
          calls.push({ args, from: from.name });
          return `status of ${String(args.task)}: open`;
        },
      },
      { name: "other", description: "Not offered", inputSchema: { type: "object", properties: {} }, handler: () => "x" },
    ]);
    const r = await receiver("pt-receiver", 2);
    try {
      const before = await r.toolNames();
      expect(before.some((n) => n.startsWith("demo_"))).toBe(false);

      await subject.sendProtocolEvent({ to: "pt-receiver", message: "task 7 changed", protocol: "demo", version: "1.2.0", tools: ["status"] });

      // the notice: one, pointing at the protocol's tool, with no check_messages guidance (UD18)
      expect(await until(() => r.unread().length > 0, 8000)).toBe(true);
      await sleep(400);
      expect(r.unread()).toHaveLength(1);
      expect(r.unread()[0]).toContain("protocol demo の道具（demo_1-2_status）で確かめる");
      expect(r.unread()[0]).not.toContain("check_messages");

      // the set: only the offered tool, under <protocol>_<major>-<minor>_<tool>; list_changed was sent
      const after = await r.toolNames();
      expect(after.filter((n) => n.startsWith("demo_"))).toEqual(["demo_1-2_status"]);
      expect(r.notes.some((n) => n.method === "notifications/tools/list_changed")).toBe(true);
      const def = (await r.client.listTools()).tools.find((t) => t.name === "demo_1-2_status")!;
      expect(def.description).toContain("Show the status of a task");
      expect((def.inputSchema as any).properties.task).toEqual({ type: "string" });

      // the call goes to the subject (no `server` given) and its result comes back
      const res = await r.client.callTool({ name: "demo_1-2_status", arguments: { task: "7" } });
      expect(res.isError).toBeFalsy();
      expect(textOf(res)).toContain("status of 7: open");
      expect(calls).toEqual([{ args: { task: "7" }, from: "pt-receiver" }]);

      // the body stayed an ordinary unread message: check_messages shows it (and only it: list / call parts are not shown)
      const read = textOf(await r.client.callTool({ name: "check_messages", arguments: {} }));
      expect(read).toContain("task 7 changed");
      expect(read).not.toContain("list_result");
      expect(read).not.toContain("call_result");
      const again = textOf(await r.client.callTool({ name: "check_messages", arguments: {} }));
      expect(again).not.toContain("task 7 changed");
    } finally {
      await r.done();
      await subject.close().catch(() => {});
    }
  }, 30000);

  it("a second message with another tool id adds only that tool; an ordinary message keeps the usual notice", async () => {
    const subject = new AgentMessenger({ env: env("pt-subject2"), log: () => {}, instanceId: 3 });
    await subject.connect();
    const tool = (name: string) => ({ name, description: `tool ${name}`, inputSchema: { type: "object", properties: {} }, handler: () => `${name} ok` });
    subject.serveProtocolTools("demo", [tool("one"), tool("two")]);
    const r = await receiver("pt-receiver2", 4);
    try {
      await subject.sendProtocolEvent({ to: "pt-receiver2", message: "first", protocol: "demo", version: "1.2.3", tools: ["one"] });
      expect(await until(async () => (await r.toolNames()).includes("demo_1-2_one"), 8000)).toBe(true);
      expect((await r.toolNames()).includes("demo_1-2_two")).toBe(false);
      await subject.sendProtocolEvent({ to: "pt-receiver2", message: "second", protocol: "demo", version: "1.2.9", tools: ["one", "two"] });
      expect(await until(async () => (await r.toolNames()).includes("demo_1-2_two"), 8000)).toBe(true);
      expect((await r.toolNames()).filter((n) => n.startsWith("demo_")).sort()).toEqual(["demo_1-2_one", "demo_1-2_two"]);
      expect(textOf(await r.client.callTool({ name: "demo_1-2_two", arguments: {} }))).toContain("two ok");
      textOf(await r.client.callTool({ name: "check_messages", arguments: {} }));

      // an ordinary message: the usual notice
      const n0 = r.unread().length;
      await subject.send_message({ to: "pt-receiver2", message: "plain" } as any);
      expect(await until(() => r.unread().length > n0, 8000)).toBe(true);
      expect(r.unread()[r.unread().length - 1]).toMatch(/check_messages で読む$/);
    } finally {
      await r.done();
      await subject.close().catch(() => {});
    }
  }, 40000);

  it("no definition from the subject: no tool is shown, the message comes as the usual unread notice, the reason is logged", async () => {
    // the subject is connected but serves nothing for this protocol
    const subject = new AgentMessenger({ env: env("pt-subject3"), log: () => {}, instanceId: 5 });
    await subject.connect();
    subject.serveProtocolTools("demo", []);
    const r = await receiver("pt-receiver3", 6);
    try {
      await subject.sendProtocolEvent({ to: "pt-receiver3", message: "nothing to show", protocol: "demo", version: "2.0.0", tools: ["ghost"] });
      expect(await until(() => r.unread().length > 0, 40000)).toBe(true);
      expect(r.unread()[0]).toMatch(/check_messages で読む$/);
      expect((await r.toolNames()).some((n) => n.startsWith("demo_"))).toBe(false);
      expect(r.logs.some((l) => l.includes("protocol tools") && l.includes("ghost"))).toBe(true);
      expect(textOf(await r.client.callTool({ name: "check_messages", arguments: {} }))).toContain("nothing to show");
    } finally {
      await r.done();
      await subject.close().catch(() => {});
    }
  }, 60000);
});

/** In front of the real broker: the same broker, but /health does not list protocol-notice (a broker before #52). */
function oldBrokerProxy(): Promise<{ port: number; close: () => Promise<void> }> {
  const srv = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      void fetch(`http://127.0.0.1:${port}/health`)
        .then((r) => r.json())
        .then(
          (h: any) => {
            const body = JSON.stringify({ ...h, features: (h.features ?? []).filter((f: string) => f !== "protocol-notice") });
            res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
            res.end(body);
          },
          () => {
            res.writeHead(502);
            res.end();
          }
        );
      return;
    }
    const up = httpRequest({ host: "127.0.0.1", port, method: req.method, path: req.url, headers: req.headers }, (ur) => {
      res.writeHead(ur.statusCode ?? 502, ur.headers);
      ur.pipe(res);
    });
    up.on("error", () => void res.destroy());
    res.on("close", () => void up.destroy());
    req.pipe(up);
  });
  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      resolve({
        port: (srv.address() as { port: number }).port,
        close: () =>
          new Promise<void>((done) => {
            srv.closeAllConnections();
            srv.close(() => done());
          }),
      });
    });
  });
}

describe("protocol tools (#52): a broker without protocol-notice", () => {
  it("the subject's offer is refused before it is sent; an ordinary message still goes", async () => {
    const proxy = await oldBrokerProxy();
    const subject = new AgentMessenger({ env: { ...env("pt-old-subject"), AGENT_MESSENGER_PORT: String(proxy.port) }, log: () => {}, instanceId: 7 });
    await subject.connect();
    subject.serveProtocolTools("demo", [{ name: "status", description: "s", inputSchema: { type: "object", properties: {} }, handler: () => "ok" }]);
    const r = await receiver("pt-old-receiver", 8);
    try {
      await expect(subject.sendProtocolEvent({ to: "pt-old-receiver", message: "offer", protocol: "demo", version: "1.0.0", tools: ["status"] })).rejects.toThrow(/BROKER_TOO_OLD/);
      await sleep(800);
      expect(r.unread()).toHaveLength(0);
      expect((await r.toolNames()).some((n) => n.startsWith("demo_"))).toBe(false);
      await subject.send_message({ to: "pt-old-receiver", message: "plain" } as any);
      expect(await until(() => r.unread().length > 0, 8000)).toBe(true);
      expect(r.unread()[0]).toMatch(/check_messages で読む$/);
    } finally {
      await r.done();
      await subject.close().catch(() => {});
      await proxy.close();
    }
  }, 40000);
});
