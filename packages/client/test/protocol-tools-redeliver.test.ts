/**
 * Protocol tools (#52), PR #53 review B: while the receiver still asks the subject for the definitions, a redelivery
 * (the channel confirm) must not take the message as "no tools": no notice goes out until the wait is decided, and
 * then exactly one. Real broker (child process); the receiver is an AgentMessenger attached to an SDK Server.
 * The subject serves nothing, so the list stays unanswered until the time limit (5 s).
 */
import type { ChildProcess } from "node:child_process";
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

const TOKEN = "protocol-tools-redeliver-token";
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

async function until(pred: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(50);
  }
  return await pred();
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "am-protocol-tools-redeliver-"));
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

describe("protocol tools (#52): a redelivery while the subject is still asked", () => {
  it("the channel confirm during the wait gives no notice; one notice once the wait is decided", async () => {
    const subject = new AgentMessenger({ env: env("ptr-subject"), log: () => {}, instanceId: 31 });
    await subject.connect();
    const logs: string[] = [];
    const m = new AgentMessenger({ env: env("ptr-receiver"), log: (s) => void logs.push(s), instanceId: 32 });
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
    const unread = () => channel().filter((n) => n.params.meta.kind === "unread").map((n) => n.params.content as string);
    try {
      expect(await until(() => channel().some((n) => n.params.meta.kind === "confirm"), 3000)).toBe(true);
      const token = channel().find((n) => n.params.meta.kind === "confirm")!.params.meta.token;

      // before the confirm: the message arrives and the receiver starts asking the subject (never answered)
      const sentAt = Date.now();
      await subject.sendProtocolEvent({ to: "ptr-receiver", message: "task 9 changed", protocol: "demo", version: "1.0.0", tools: ["status"] });
      await sleep(1000);
      expect((await client.callTool({ name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token } })).isError).toBeUndefined();

      // the confirm's redelivery falls inside the wait: nothing is told yet
      await sleep(1500);
      expect(Date.now() - sentAt).toBeLessThan(4500);
      expect(unread()).toHaveLength(0);

      // the wait gave up: the usual notice, once
      expect(await until(() => unread().length > 0, 10000)).toBe(true);
      expect(unread()[0]).toMatch(/check_messages で読む$/);
      await sleep(800);
      expect(unread()).toHaveLength(1);
      expect((await client.listTools()).tools.some((t) => t.name.startsWith("demo_"))).toBe(false);
      const read = await client.callTool({ name: "check_messages", arguments: {} });
      expect((read.content as { text: string }[]).map((x) => x.text).join("\n")).toContain("task 9 changed");
    } finally {
      await m.close().catch(() => {});
      await client.close().catch(() => {});
      await subject.close().catch(() => {});
    }
  }, 40000);
});
