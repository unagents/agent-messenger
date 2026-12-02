/**
 * attach through AgentMessenger with the real inbox, against a loopback broker (child process). Form 109 (2)(3)(5),
 * form 112 (2), 748e887. Isolation as library.test.ts: 127.0.0.1, an OS-picked port, discovery off, autoStartBroker
 * off, HOME / config / state in a temp dir. One messenger at a time (the broker drops an earlier peer with the same
 * pid + hostname): each test closes its own.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server as NetServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentMessenger } from "../../core/src/index.js";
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

async function raw<T = any>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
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

const send = (to: string, text: string, mode: "pull" | "push") => raw("/send-message", { to, from_id: "cli", from_name: "tester", text, mode });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "am-attach-real-"));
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

describe("attach through AgentMessenger (real inbox, real broker)", () => {
  it("a push that came before the confirm goes out once after it, and is acknowledged (form 109 (2)(3))", async () => {
    const s = await setup("ar-push");
    const seen: number[] = [];
    s.m.on("push", (e, next) => (seen.push(e.id), next()));
    await send("ar-push", "early push", "push");
    expect(await until(() => seen.length === 1, 3000)).toBe(true); // came before the confirm (kept)
    await sleep(300);
    expect(s.kinds().filter((k) => k === "message")).toEqual([]);
    await s.confirm();
    expect(await until(() => s.kinds().includes("message"), 3000)).toBe(true);
    // redelivered again: the same id is not noticed twice
    await s.m.redeliverKept();
    await sleep(500);
    const msgs = s.channel().filter((n) => n.params.meta.kind === "message");
    expect(msgs.map((n) => n.params.content)).toEqual(["early push"]);
    await s.done();
  });

  it("a next() called late in a handler is awaited before the ack (form 109 (5))", async () => {
    const s = await setup("ar-late");
    const seen: number[] = [];
    // innermost of the program's: slow; middle: returns at once and calls next() late; outer: done before that step ends.
    // Without the wait the ack comes at ~200 ms and the default action's "keep" (~400 ms) is lost
    s.m.on("push", async (_e, next) => {
      await sleep(300);
      await next();
    });
    s.m.on("push", (_e, next) => void setTimeout(() => void next(), 100));
    s.m.on("push", async (e, next) => {
      seen.push(e.id);
      await next();
      await sleep(200);
    });
    await send("ar-late", "late next", "push");
    expect(await until(() => seen.length === 1, 3000)).toBe(true);
    await sleep(800);
    // before the confirm the default action keeps it: had the ack not waited for the late next(), it would be gone
    await s.confirm();
    expect(await until(() => s.kinds().includes("message"), 3000)).toBe(true);
    expect(s.channel().filter((n) => n.params.meta.kind === "message").map((n) => n.params.content)).toEqual(["late next"]);
    expect(seen.length).toBeGreaterThanOrEqual(2); // seen before and after the confirm (form 110 (3))
    await s.done();
  });

  it("N pull messages before the confirm: one unread notice after it, not repeated on a second redelivery (form 112 (2), 109 (3))", async () => {
    const s = await setup("ar-pull");
    const seen = new Set<number>();
    s.m.on("message", (e, next) => (seen.add(e.id), next()));
    for (const t of ["p1", "p2", "p3"]) await send("ar-pull", t, "pull");
    expect(await until(() => seen.size === 3, 3000)).toBe(true); // all came before the confirm
    await sleep(300);
    expect(s.kinds().filter((k) => k === "unread")).toEqual([]);
    await s.confirm();
    expect(await until(() => s.kinds().includes("unread"), 3000)).toBe(true);
    await sleep(300);
    const unread = s.channel().filter((n) => n.params.meta.kind === "unread");
    expect(unread.map((n) => n.params.content)).toEqual(["未読 3 件。check_messages で読む"]);
    await s.m.redeliverKept();
    await sleep(300);
    expect(s.kinds().filter((k) => k === "unread").length).toBe(1);
    const r = await s.client.callTool({ name: "check_messages", arguments: {} });
    for (const t of ["p1", "p2", "p3"]) expect(JSON.stringify(r.content)).toContain(t);
    await s.done();
  });
});

describe("the link error on tools/call is not doubled (748e887)", () => {
  let proxy: NetServer;
  let proxyPort: number;
  const st = { old: false, open: new Set<import("node:http").ServerResponse>() };
  beforeAll(async () => {
    // in front of the real broker; once `old`, it answers like 0.12 (no events in /health, /events 404) and the open streams are cut
    proxy = createServer((req, res) => {
      if (st.old && req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "ok", version: "0.12.4" }));
        return;
      }
      if (st.old && req.url?.startsWith("/events")) {
        res.writeHead(404).end();
        return;
      }
      const up = httpRequest({ host: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers }, (ur) => {
        res.writeHead(ur.statusCode ?? 502, ur.headers);
        ur.pipe(res);
      });
      up.on("error", () => res.destroy());
      if (req.url?.startsWith("/events")) {
        st.open.add(res);
        res.on("close", () => st.open.delete(res));
      }
      req.pipe(up);
    });
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    proxyPort = (proxy.address() as { port: number }).port;
  });
  afterAll(() => {
    proxy.closeAllConnections();
    return new Promise<void>((r) => proxy.close(() => r()));
  });

  it("a broker that turned old gives BROKER_TOO_OLD once in the text", async () => {
    const s = await setup("ar-old", proxyPort);
    await s.confirm();
    st.old = true;
    for (const r of st.open) r.destroy();
    expect(await until(() => s.m.state().state === "old_broker", 5000)).toBe(true);
    const r = await s.client.callTool({ name: "list_peers", arguments: {} });
    const text = (r.content as { text: string }[])[0].text;
    expect(r.isError).toBe(true);
    expect(text.startsWith("BROKER_TOO_OLD: ")).toBe(true);
    expect(text).not.toMatch(/BROKER_TOO_OLD: BROKER_TOO_OLD/);
    await s.done();
  });
});
