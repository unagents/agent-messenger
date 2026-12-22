/**
 * `web` end to end: a loopback broker (child process), the web host (startWeb, in this process: one library client
 * per process), stdio clients as senders (child processes) and a loopback webhook receiver.
 * Checks the lifetime split (HTTP sessions come and go, the peer and its subscriptions stay), and that reconnects,
 * failed deliveries and a restart neither misroute, repeat nor lose an event.
 * Isolation: 127.0.0.1 only, OS-picked ports, discovery off, state in a temp dir, env from baseEnv().
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startWeb, WEB_CAPABILITIES } from "../src/hosts/web.js";
import type { WebHandle } from "../src/hosts/web.js";
import { TOOLS } from "../src/index.js";
import { EVENT_MESSAGE_RECEIVED } from "../src/web/events.js";
import { signWebhook } from "../src/web/webhook.js";
import { baseEnv, sleep, startBrokerPort, startClientProcess } from "./helpers.js";

const WEB_MAIN = fileURLToPath(new URL("../dist/web.mjs", import.meta.url));
const BROKER_TOKEN = "test-token";
const WEB_TOKEN = "web-e2e-token-0123456789abcdef";
const SECRET = "whsec_" + randomBytes(32).toString("base64");
const WEB_NAME = "web-e2e";
const dir = mkdtempSync(join(tmpdir(), "am-web-e2e-"));
const STATE = join(dir, "events.json");

const env: Record<string, string | undefined> = {
  ...baseEnv(),
  AGENT_MESSENGER_HOST: "127.0.0.1",
  AGENT_MESSENGER_PORT: "0",
  AGENT_MESSENGER_BIND: "127.0.0.1",
  AGENT_MESSENGER_TOKEN: BROKER_TOKEN,
  AGENT_MESSENGER_STATE: join(dir, "broker.json"),
  AGENT_MESSENGER_DISCOVERY: "off",
  AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
};

function webEnv(extra: Record<string, string> = {}): Record<string, string | undefined> {
  return {
    ...env,
    AGENT_MESSENGER_NAME: WEB_NAME,
    AGENT_MESSENGER_WEB_TOKEN: WEB_TOKEN,
    AGENT_MESSENGER_WEB_STATE: STATE,
    AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS: "1",
    ...extra,
  };
}

interface Attempt {
  path: string;
  id: string;
  subscription: string;
  signed: boolean;
  fresh: boolean;
  status: number;
  body: any;
}

/** Webhook receiver: answers the challenge, checks the signature, records every attempt. */
function receiver() {
  const attempts: Attempt[] = [];
  let verifications = 0;
  let failing = 0; // answer 500 to this many event posts
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => (raw += c));
    req.on("end", () => {
      const id = String(req.headers["webhook-id"] ?? "");
      const ts = Number(req.headers["webhook-timestamp"]);
      const sig = String(req.headers["webhook-signature"] ?? "");
      const signed = sig.split(" ").includes(signWebhook(SECRET, id, ts, raw));
      const fresh = Math.abs(Date.now() / 1000 - ts) < 300;
      let body: any = null;
      try {
        body = JSON.parse(raw);
      } catch {
        // recorded as null
      }
      if (body?.type === "verification") {
        verifications++;
        if (!signed) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ challenge: body.challenge }));
        return;
      }
      let status = 204;
      if (!signed || !fresh) status = 401;
      else if (failing > 0) {
        failing--;
        status = 500;
      }
      attempts.push({ path: req.url ?? "", id, subscription: String(req.headers["x-mcp-subscription-id"] ?? ""), signed, fresh, status, body });
      res.writeHead(status).end();
    });
  });
  return {
    attempts,
    accepted: (path?: string) => attempts.filter((a) => a.status === 204 && (path === undefined || a.path === path)),
    verifications: () => verifications,
    fail(n: number) {
      failing = n;
    },
    async listen(): Promise<string> {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(20);
  }
}

interface HttpReply {
  status: number;
  session: string | null;
  json: any;
}

async function http(port: number, method: string, body?: unknown, session?: string, token = WEB_TOKEN): Promise<HttpReply> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session) headers["mcp-session-id"] = session;
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: unknown = undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    // not JSON
  }
  return { status: res.status, session: res.headers.get("mcp-session-id"), json };
}

let rpcId = 100;
async function open(port: number): Promise<{ session: string; init: any }> {
  const r = await http(port, "POST", { jsonrpc: "2.0", id: rpcId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  expect(r.status).toBe(200);
  expect(typeof r.session).toBe("string");
  await http(port, "POST", { jsonrpc: "2.0", method: "notifications/initialized" }, r.session!);
  return { session: r.session!, init: r.json.result };
}

async function rpc<T = any>(port: number, session: string, method: string, params?: unknown): Promise<T> {
  const r = await http(port, "POST", { jsonrpc: "2.0", id: rpcId++, method, params }, session);
  if (r.status !== 200) throw Object.assign(new Error(`http ${r.status}`), { status: r.status });
  if (r.json.error) throw Object.assign(new Error(r.json.error.message), r.json.error);
  return r.json.result as T;
}

const target = (url: string, from?: string) => ({ name: EVENT_MESSAGE_RECEIVED, arguments: from === undefined ? {} : { from }, delivery: { mode: "webhook", url, secret: SECRET } });

async function sender(name: string) {
  const c = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: name });
  await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  c.notify("notifications/initialized");
  await c.confirm();
  return c;
}

const textOf = (result: any): string => JSON.stringify(result);
const HUB = { retryMinMs: 40, retryMaxMs: 150 };

let broker: ChildProcess;
let hook: ReturnType<typeof receiver>;
let base = "";
let web: WebHandle | null = null;
const logs: string[] = [];

async function boot(): Promise<WebHandle> {
  web = await startWeb({ env: webEnv() as never, port: 0, log: (m: string) => void logs.push(m), hub: HUB });
  return web;
}

beforeAll(async () => {
  const started = await startBrokerPort(env);
  broker = started.proc;
  env.AGENT_MESSENGER_PORT = String(started.port);
  hook = receiver();
  base = await hook.listen();
});

afterAll(async () => {
  if (web) await web.close();
  await hook.close();
  await new Promise<void>((r) => {
    broker.once("exit", () => r());
    broker.kill("SIGTERM");
  });
  rmSync(dir, { recursive: true, force: true });
});

describe("web e2e", () => {
  it("serves the shared tool definitions over HTTP, without the Claude channel", async () => {
    const w = await boot();
    const { session, init } = await open(w.port);
    expect(init.capabilities).toEqual(WEB_CAPABILITIES);
    expect(init.capabilities.experimental).toBeUndefined();
    expect(init.serverInfo.name).toBe("agent-messenger");
    const tools = await rpc<{ tools: { name: string }[] }>(w.port, session, "tools/list");
    expect(tools.tools).toEqual(JSON.parse(JSON.stringify(TOOLS)));
    expect(tools.tools.map((t) => t.name)).not.toContain("confirm_channel");
    const events = await rpc<{ events: { name: string }[] }>(w.port, session, "events/list");
    expect(events.events.map((e) => e.name)).toEqual([EVENT_MESSAGE_RECEIVED]);
    expect((await http(w.port, "POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }, session, "wrong-token-0123456789")).status).toBe(401);
  });

  it("delivers one signed event per message, to the matching subscription only, and keeps the text for check_messages", async () => {
    const w = web!;
    const { session } = await open(w.port);
    const all = await rpc<{ id: string; refreshBefore: string }>(w.port, session, "events/subscribe", target(`${base}/all`));
    const onlyBob = await rpc<{ id: string }>(w.port, session, "events/subscribe", target(`${base}/bob`, "web-e2e-bob"));
    expect(all.id).not.toBe(onlyBob.id);
    expect(Date.parse(all.refreshBefore)).toBeGreaterThan(Date.now());
    expect(hook.verifications()).toBe(2);
    // the same subscription again: same id, no second record
    expect((await rpc<{ id: string }>(w.port, session, "events/subscribe", target(`${base}/all`))).id).toBe(all.id);
    expect(w.stats().subscriptions).toBe(2);

    const alice = await sender("web-e2e-alice");
    try {
      expect(textOf(await alice.callTool("send_message", { to: WEB_NAME, message: "hello from alice 1" }))).not.toMatch(/"isError":true/);
      await until(() => hook.accepted("/all").length === 1, "event for /all");
      await sleep(400);
      expect(hook.accepted("/all")).toHaveLength(1);
      expect(hook.accepted("/bob")).toHaveLength(0); // from filter: not misrouted
      const a = hook.accepted("/all")[0];
      expect(a.signed && a.fresh).toBe(true);
      expect(a.subscription).toBe(all.id);
      expect(a.id).toBe(a.body.eventId);
      expect(a.body.name).toBe(EVENT_MESSAGE_RECEIVED);
      expect(a.body.data).toMatchObject({ from_name: "web-e2e-alice", to_name: WEB_NAME });
      expect(typeof a.body.data.message_id).toBe("number");
      expect(JSON.stringify(a.body)).not.toMatch(/hello from alice/); // no text in the event

      // the message is still unread: the text comes from check_messages, once
      const first = textOf(await rpc(w.port, session, "tools/call", { name: "check_messages", arguments: {} }));
      expect(first).toMatch(/hello from alice 1/);
      const second = textOf(await rpc(w.port, session, "tools/call", { name: "check_messages", arguments: {} }));
      expect(second).not.toMatch(/hello from alice 1/);
      await sleep(300);
      expect(hook.accepted("/all")).toHaveLength(1);
    } finally {
      await alice.close();
    }
  });

  it("HTTP sessions end without touching the peer or its subscriptions", async () => {
    const w = web!;
    const alice = await sender("web-e2e-alice");
    try {
      const count = async () => (textOf(await alice.callTool("list_peers", {})).match(/web-e2e\b(?!-)/g) ?? []).length;
      const before = await count();
      expect(before).toBeGreaterThan(0);
      const s1 = await open(w.port);
      const s2 = await open(w.port);
      const s3 = await open(w.port);
      expect(await count()).toBe(before); // sessions do not register peers
      const sessions = w.sessionCount();
      for (const s of [s1, s2, s3]) expect((await http(w.port, "DELETE", undefined, s.session)).status).toBeLessThan(300);
      expect(w.sessionCount()).toBe(sessions - 3);
      await expect(rpc(w.port, s1.session, "tools/list")).rejects.toMatchObject({ status: expect.any(Number) });
      expect(await count()).toBe(before);

      // no session is open for this message: the event still leaves
      const n = hook.accepted("/all").length;
      await alice.callTool("send_message", { to: WEB_NAME, message: "hello from alice 2" });
      await until(() => hook.accepted("/all").length === n + 1, "event without a session");
      // a new session (a reconnect) reads it, once
      const again = await open(w.port);
      expect(textOf(await rpc(w.port, again.session, "tools/call", { name: "check_messages", arguments: {} }))).toMatch(/hello from alice 2/);
      expect(w.stats().subscriptions).toBe(2);
      await sleep(300);
      expect(hook.accepted("/all")).toHaveLength(n + 1);
      expect(hook.accepted("/bob")).toHaveLength(0);
    } finally {
      await alice.close();
    }
  });

  it("retries a failed delivery in order, with the same event id, until it is accepted once", async () => {
    const w = web!;
    const alice = await sender("web-e2e-alice");
    try {
      const start = hook.attempts.length;
      const n = hook.accepted("/all").length;
      hook.fail(3);
      await alice.callTool("send_message", { to: WEB_NAME, message: "retry A" });
      await alice.callTool("send_message", { to: WEB_NAME, message: "retry B" });
      await until(() => hook.accepted("/all").length === n + 2, "both events after retries");
      await sleep(400);
      const mine = hook.attempts.slice(start).filter((a) => a.path === "/all");
      expect(mine.filter((a) => a.status === 500)).toHaveLength(3);
      const ok = mine.filter((a) => a.status === 204);
      expect(ok).toHaveLength(2);
      expect(new Set(ok.map((a) => a.id)).size).toBe(2);
      // every failed attempt was for the first event: the second one never overtook it
      expect(new Set(mine.filter((a) => a.status === 500).map((a) => a.id))).toEqual(new Set([ok[0].id]));
      expect(ok[0].body.data.message_id).toBeLessThan(ok[1].body.data.message_id);
      expect(w.stats().queued).toBe(0);
      const { session } = await open(w.port);
      const text = textOf(await rpc(w.port, session, "tools/call", { name: "check_messages", arguments: {} }));
      expect(text).toMatch(/retry A/);
      expect(text).toMatch(/retry B/);
    } finally {
      await alice.close();
    }
  });

  it("a restart neither loses a queued event nor repeats a delivered one", async () => {
    let w = web!;
    const alice = await sender("web-e2e-alice");
    try {
      const delivered = hook.accepted("/all").map((a) => a.id);
      hook.fail(1_000_000);
      await alice.callTool("send_message", { to: WEB_NAME, message: "across restart" });
      await until(() => w.stats().queued === 1 && hook.attempts.some((a) => a.status === 500 && !delivered.includes(a.id)), "a failed attempt");
      await w.close();
      web = null;
      const saved = JSON.parse(readFileSync(STATE, "utf8"));
      expect(saved.subscriptions).toHaveLength(2);
      expect(saved.deliveries).toHaveLength(1);

      hook.fail(0);
      const verificationsBefore = hook.verifications();
      w = await boot();
      expect(w.stats().subscriptions).toBe(2); // no session, no re-subscribe
      await until(() => hook.accepted("/all").length === delivered.length + 1, "the queued event after the restart");
      await sleep(600); // the unread message is fetched again by the new peer: it must not become a second event
      const ok = hook.accepted("/all").map((a) => a.id);
      expect(ok).toHaveLength(delivered.length + 1);
      expect(new Set(ok).size).toBe(ok.length);
      expect(hook.verifications()).toBe(verificationsBefore);
      expect(hook.accepted("/bob")).toHaveLength(0);
      expect(w.stats().queued).toBe(0);
      const { session } = await open(w.port);
      expect(textOf(await rpc(w.port, session, "tools/call", { name: "check_messages", arguments: {} }))).toMatch(/across restart/);
    } finally {
      await alice.close();
    }
  });

  it("unsubscribe stops the deliveries; another principal's token cannot use the server", async () => {
    const w = web!;
    const { session } = await open(w.port);
    expect(await rpc(w.port, session, "events/unsubscribe", target(`${base}/all`))).toEqual({});
    expect(await rpc(w.port, session, "events/unsubscribe", target(`${base}/all`))).toEqual({}); // idempotent
    expect(w.stats().subscriptions).toBe(1);
    const alice = await sender("web-e2e-alice");
    try {
      const n = hook.attempts.length;
      await alice.callTool("send_message", { to: WEB_NAME, message: "after unsubscribe" });
      await sleep(600);
      expect(hook.attempts).toHaveLength(n);
      expect(textOf(await rpc(w.port, session, "tools/call", { name: "check_messages", arguments: {} }))).toMatch(/after unsubscribe/);
    } finally {
      await alice.close();
    }
    await expect(rpc(w.port, session, "events/subscribe", { ...target(`${base}/all`), name: "nope" })).rejects.toMatchObject({ code: -32602 });
  });
});

describe("web entry (dist/web.mjs)", () => {
  function run(extra: Record<string, string>, args: string[] = []) {
    const p = spawn(process.execPath, [WEB_MAIN, ...args], { env: { ...env, AGENT_MESSENGER_NAME: "web-e2e-entry", AGENT_MESSENGER_WEB_STATE: join(dir, "entry-events.json"), ...extra } as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stderr!.on("data", (d: Buffer) => (err += d.toString()));
    const exit = new Promise<number | null>((r) => p.once("exit", (code) => r(code)));
    return { p, exit, err: () => err };
  }

  it("refuses to start without a token", async () => {
    const r = run({});
    expect(await r.exit).toBe(1);
    expect(r.err()).toMatch(/AGENT_MESSENGER_WEB_TOKEN/);
  });

  it("starts on the given port, answers MCP over HTTP and stops on SIGTERM", async () => {
    const r = run({ AGENT_MESSENGER_WEB_TOKEN: WEB_TOKEN }, ["--port", "0"]);
    try {
      await until(() => /on http:\/\/127\.0\.0\.1:\d+\/mcp/.test(r.err()), "the listening line", 15_000);
      const port = Number(/on http:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(r.err())![1]);
      expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
      const { session } = await open(port);
      const tools = await rpc<{ tools: { name: string }[] }>(port, session, "tools/list");
      expect(tools.tools.map((t) => t.name)).toContain("check_messages");
    } finally {
      r.p.kill("SIGTERM");
    }
    expect(await r.exit).toBe(0);
    expect(r.err()).not.toContain(WEB_TOKEN);
  });
});
