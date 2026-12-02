/**
 * Form 120 (2): attach on streamable HTTP. The SDK's StreamableHTTPServerTransport and Client over real HTTP
 * (loopback, port 0), one Server and one AgentMessenger per MCP session, a loopback broker. Isolation as
 * attach-r8-real.test.ts. Only one messenger per test connects to the broker (one process, one registration),
 * except the last test: two sessions, each its own AgentMessenger with its own instanceId (form 120 (1)).
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentMessenger, type AttachOptions } from "../../core/src/index.js";
import { CONFIRM_TOOL_DESCRIPTOR } from "../../core/src/channel.js";
import { baseEnv, sleep, startBrokerPort } from "./helpers.js";

const TOKEN = "attach-http-token";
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

async function until(pred: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(20);
  }
  return pred();
}

const send = async (to: string, text: string, mode: "pull" | "push") =>
  (
    await fetch(`http://127.0.0.1:${port}/send-message`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ to, from_id: "cli", from_name: "tester", text, mode }),
    })
  ).json();

/** the MCP host: one Server + one AgentMessenger per session; `make` says how each session's messenger is attached */
async function mcpHost(make: () => { name: string; connect: boolean; opts: AttachOptions; instanceId?: number }) {
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; m: AgentMessenger }>();
  const messengers: AgentMessenger[] = [];
  const http: HttpServer = createServer(async (req, res) => {
    const sid = req.headers["mcp-session-id"];
    const found = typeof sid === "string" ? sessions.get(sid) : undefined;
    if (found) return void (await found.transport.handleRequest(req, res));
    const spec = make();
    const m = new AgentMessenger({ env: env(spec.name), log: () => {}, ...(spec.instanceId === undefined ? {} : { instanceId: spec.instanceId }) });
    messengers.push(m);
    const server = new Server({ name: "t", version: "0" }, { capabilities: {}, instructions: m.instructions() });
    await m.attach(server, spec.opts);
    if (spec.connect) await m.connect();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => void sessions.set(id, { transport, m }),
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const url = new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`);
  const clients: Client[] = [];
  const open = async () => {
    const notes: { method: string; params?: any }[] = [];
    const client = new Client({ name: "c", version: "0" });
    client.fallbackNotificationHandler = async (n) => void notes.push(n as any);
    await client.connect(new StreamableHTTPClientTransport(url));
    clients.push(client);
    const kinds = () => notes.filter((n) => n.method === "notifications/claude/channel").map((n) => n.params.meta.kind as string);
    const lastToken = () => notes.filter((n) => n.params?.meta?.kind === "confirm").at(-1)?.params.meta.token as string | undefined;
    return { client, notes, kinds, lastToken, messenger: () => messengers[messengers.length - 1] };
  };
  const done = async () => {
    for (const c of clients) await c.close().catch(() => {});
    for (const m of messengers) await m.close().catch(() => {});
    for (const s of sessions.values()) await s.transport.close().catch(() => {});
    http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
  };
  return { open, done };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "am-attach-http-"));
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

describe("attach on streamable HTTP (form 120 (2))", () => {
  it("default attach, no delay: a tool call gets the confirm on its own stream; unread and push reach only that session", async () => {
    let n = 0;
    const host = await mcpHost(() => (n++ === 0 ? { name: "httpa", connect: true, opts: {} } : { name: "httpb", connect: false, opts: {} }));
    try {
      const a = await host.open();
      const b = await host.open();
      const before = await a.client.callTool({ name: "get_broker", arguments: {} });
      expect(JSON.stringify(before.content)).toContain("CHANNEL_UNCONFIRMED");
      // the confirm came in the answer stream of that POST, before its result
      expect(a.lastToken()).toBeTruthy();
      const ok = await a.client.callTool({ name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token: a.lastToken() } });
      expect(ok.isError).toBeUndefined();
      const who = await a.client.callTool({ name: "get_broker", arguments: {} });
      expect(who.isError).toBeFalsy();
      expect(JSON.stringify(who.content)).toContain(String(port));
      await send("httpa", "pull one", "pull");
      expect(await until(() => a.kinds().includes("unread"), 5000)).toBe(true);
      await send("httpa", "push one", "push");
      expect(await until(() => a.kinds().includes("message"), 5000)).toBe(true);
      expect(a.notes.find((x) => x.params?.meta?.kind === "message")!.params.content).toBe("push one");
      await sleep(200);
      expect(b.kinds().filter((k) => k !== "confirm")).toEqual([]);
    } finally {
      await host.done();
    }
  });

  it('confirm: "manual": unconfirmed calls before any confirm do not count; startChannelConfirm sends it on the GET stream', async () => {
    const gaveUp: string[] = [];
    const host = await mcpHost(() => ({ name: "httpm", connect: false, opts: { confirm: "manual", onGiveUp: (r) => void gaveUp.push(r) } }));
    try {
      const a = await host.open();
      await sleep(200);
      expect(a.kinds()).toEqual([]);
      // 1st: not counted (no confirm went out yet), carries one; 2nd and 3rd: counted 1, 2 (limit 3)
      for (let i = 0; i < 3; i++) {
        const r = await a.client.callTool({ name: "get_broker", arguments: {} });
        expect(JSON.stringify(r.content)).toContain("CHANNEL_UNCONFIRMED");
      }
      expect(a.kinds()).toEqual(["confirm", "confirm", "confirm"]);
      await sleep(50);
      expect(gaveUp).toEqual([]);
      // the caller starts the confirm (the GET stream is open by now): it goes out without a tool call
      await a.messenger().startChannelConfirm();
      expect(await until(() => a.kinds().length === 4, 3000)).toBe(true);
      const ok = await a.client.callTool({ name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token: a.lastToken() } });
      expect(ok.isError).toBeUndefined();
      const after = await a.client.callTool({ name: "get_broker", arguments: {} });
      expect(JSON.stringify(after.content)).not.toContain("CHANNEL_UNCONFIRMED");
      expect(gaveUp).toEqual([]);
    } finally {
      await host.done();
    }
  });

  it('confirm: "manual": the count starts after a confirm went out on a call; the limit then gives up', async () => {
    const gaveUp: string[] = [];
    const host = await mcpHost(() => ({ name: "httpg", connect: false, opts: { confirm: "manual", onGiveUp: (r) => void gaveUp.push(r) } }));
    try {
      const a = await host.open();
      // startChannelConfirm does not start the count; call 1 is not counted, calls 2-4 are 1-3
      await a.messenger().startChannelConfirm();
      for (let i = 0; i < 3; i++) await a.client.callTool({ name: "get_broker", arguments: {} });
      await sleep(50);
      expect(gaveUp).toEqual([]);
      await a.client.callTool({ name: "get_broker", arguments: {} });
      expect(await until(() => gaveUp.length === 1, 2000)).toBe(true);
    } finally {
      await host.done();
    }
  });
  it("two sessions in one process, each its own AgentMessenger and instanceId: both confirm; unread and push reach only their own client", async () => {
    let n = 0;
    const host = await mcpHost(() => {
      const i = ++n;
      return { name: `httpx${i}`, connect: true, opts: {}, instanceId: i };
    });
    try {
      const a = await host.open();
      const b = await host.open();
      for (const s of [a, b]) {
        const before = await s.client.callTool({ name: "get_broker", arguments: {} });
        expect(JSON.stringify(before.content)).toContain("CHANNEL_UNCONFIRMED");
        expect(s.lastToken()).toBeTruthy();
        const ok = await s.client.callTool({ name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token: s.lastToken() } });
        expect(ok.isError).toBeUndefined();
      }
      // both registrations stay (different pid per instanceId)
      const peers = await (
        await fetch(`http://127.0.0.1:${port}/list-peers`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify({ scope: "all" }),
        })
      ).text();
      expect(peers).toContain("httpx1");
      expect(peers).toContain("httpx2");
      await send("httpx1", "pull for 1", "pull");
      await send("httpx2", "pull for 2", "pull");
      expect(await until(() => a.kinds().includes("unread") && b.kinds().includes("unread"), 5000)).toBe(true);
      await send("httpx1", "push for 1", "push");
      await send("httpx2", "push for 2", "push");
      expect(await until(() => a.kinds().includes("message") && b.kinds().includes("message"), 5000)).toBe(true);
      await sleep(200);
      const pushed = (s: typeof a) => s.notes.filter((x) => x.params?.meta?.kind === "message").map((x) => x.params.content);
      expect(pushed(a)).toEqual(["push for 1"]);
      expect(pushed(b)).toEqual(["push for 2"]);
      const unread = (s: typeof a) => JSON.stringify(s.notes.filter((x) => x.params?.meta?.kind === "unread"));
      expect(unread(a)).not.toContain("pull for 2");
      expect(unread(b)).not.toContain("pull for 1");
    } finally {
      await host.done();
    }
  });
});
