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
      expect(a.id).toMatch(/^msg_[0-9a-f]{32}$/); // webhook-id is per delivery, not the event id
      expect(a.id).not.toBe(a.body.eventId);
      expect(a.body.eventId).toMatch(/^evt_[0-9a-f]{32}$/);
      expect(a.body.name).toBe(EVENT_MESSAGE_RECEIVED);
      expect(a.body.data).toMatchObject({ from_name: "web-e2e-alice", to_name: WEB_NAME });
      expect(typeof a.body.data.message_id).toBe("number");
      // the delivered payload has exactly the fields events/list declares (payloadSchema: required, additionalProperties false)
      expect(Object.keys(a.body.data).sort()).toEqual(["from_id", "from_name", "message_id", "mode", "sent_at", "to_id", "to_name"]);
      for (const k of ["from_id", "from_name", "to_id", "to_name", "mode", "sent_at"]) expect(typeof a.body.data[k], k).toBe("string");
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

describe("web e2e: parallel calls, several clients, bulk", () => {
  const occurrences = (hay: string, needle: string) => hay.split(needle).length - 1;

  it("parallel calls on several sessions get their own replies and add no peer; a wrong token is refused alongside", async () => {
    const w = web!;
    const alice = await sender("web-e2e-alice");
    try {
      const count = async () => (textOf(await alice.callTool("list_peers", {})).match(/web-e2e\b(?!-)/g) ?? []).length;
      const before = await count();
      const sessionsBefore = w.sessionCount();
      const clients = await Promise.all(Array.from({ length: 5 }, () => open(w.port)));
      expect(new Set(clients.map((c) => c.session)).size).toBe(5);
      expect(w.sessionCount()).toBe(sessionsBefore + 5);

      const calls: Promise<{ id: number; tag: string; sent: boolean; r: HttpReply }>[] = [];
      for (const [ci, c] of clients.entries()) {
        for (let i = 0; i < 8; i++) {
          const id = 10_000 + ci * 100 + i;
          const tag = `par-${ci}-${i}#`;
          const sent = i % 2 === 0;
          const body = sent ? { method: "tools/call", params: { name: "send_message", arguments: { to: "web-e2e-alice", message: tag } } } : { method: "tools/list" };
          calls.push(http(w.port, "POST", { jsonrpc: "2.0", id, ...body }, c.session).then((r) => ({ id, tag, sent, r })));
        }
      }
      const denied = Promise.all(clients.map((c) => http(w.port, "POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }, c.session, "wrong-token-0123456789")));
      const done = await Promise.all(calls);
      for (const d of done) {
        expect(d.r.status).toBe(200);
        expect(d.r.json.id).toBe(d.id); // each caller gets its own reply
        if (d.sent) {
          expect(textOf(d.r.json.result)).not.toMatch(/"isError":true/);
          expect(textOf(d.r.json.result)).toMatch(/Message sent to web-e2e-alice/);
        } else {
          expect(d.r.json.result.tools).toHaveLength(TOOLS.length);
        }
      }
      for (const r of await denied) expect(r.status).toBe(401);
      expect(await count()).toBe(before); // 5 clients, still one peer

      // the other peer got every message once
      const tags = done.filter((d) => d.sent).map((d) => d.tag);
      expect(tags).toHaveLength(20);
      let got = "";
      for (let k = 0; k < 50 && !tags.every((t) => got.includes(t)); k++) {
        got += textOf(await alice.callTool("check_messages", {}));
        await sleep(100);
      }
      await sleep(300);
      got += textOf(await alice.callTool("check_messages", {}));
      for (const t of tags) expect(occurrences(got, t), t).toBe(1);

      const closed = await Promise.all(clients.map((c) => http(w.port, "DELETE", undefined, c.session)));
      for (const r of closed) expect(r.status).toBeLessThan(300);
      expect(w.sessionCount()).toBe(sessionsBefore);
      expect(await count()).toBe(before);
    } finally {
      await alice.close();
    }
  }, 60_000);

  it("a burst from two senders becomes one event per message, in order per sender, and every text is read once", async () => {
    const w = web!;
    const { session } = await open(w.port);
    await rpc(w.port, session, "tools/call", { name: "check_messages", arguments: {} });
    const sub = await rpc<{ id: string }>(w.port, session, "events/subscribe", target(`${base}/burst`));
    const droppedBefore = w.stats().dropped;
    const alice = await sender("web-e2e-alice");
    const carol = await sender("web-e2e-carol");
    try {
      const N = 30;
      const send = async (c: typeof alice, who: string) => {
        for (let i = 0; i < N; i++) expect(textOf(await c.callTool("send_message", { to: WEB_NAME, message: `burst-${who}-${i}#` }))).not.toMatch(/"isError":true/);
      };
      await Promise.all([send(alice, "a"), send(carol, "c")]);
      await until(() => hook.accepted("/burst").length >= 2 * N, "all burst events", 30_000);
      await sleep(500);
      const ok = hook.accepted("/burst");
      expect(ok).toHaveLength(2 * N);
      expect(new Set(ok.map((a) => a.id)).size).toBe(2 * N);
      expect(new Set(ok.map((a) => a.body.data.message_id)).size).toBe(2 * N);
      expect(ok.every((a) => a.subscription === sub.id && a.signed && a.fresh)).toBe(true);
      for (const who of ["web-e2e-alice", "web-e2e-carol"]) {
        const ids: number[] = ok.filter((a) => a.body.data.from_name === who).map((a) => a.body.data.message_id);
        expect(ids).toHaveLength(N);
        expect(ids).toEqual([...ids].sort((x, y) => x - y));
      }
      expect(hook.attempts.filter((a) => a.path === "/burst" && a.status !== 204)).toHaveLength(0);
      expect(hook.accepted("/bob")).toHaveLength(0);
      expect(w.stats().queued).toBe(0);
      expect(w.stats().dropped).toBe(droppedBefore);

      const tags = ["a", "c"].flatMap((who) => Array.from({ length: N }, (_, i) => `burst-${who}-${i}#`));
      let got = "";
      for (let k = 0; k < 30 && !tags.every((t) => got.includes(t)); k++) got += textOf(await rpc(w.port, session, "tools/call", { name: "check_messages", arguments: {} }));
      got += textOf(await rpc(w.port, session, "tools/call", { name: "check_messages", arguments: {} }));
      for (const t of tags) expect(occurrences(got, t), t).toBe(1);
    } finally {
      await alice.close();
      await carol.close();
    }
  }, 90_000);

  it("a refresh extends the same subscription; a callback that rejects the signature, a bad callback and a wrong token change nothing", async () => {
    const w = web!;
    const { session } = await open(w.port);
    const n = w.stats().subscriptions;
    const short = await rpc<{ id: string; refreshBefore: string }>(w.port, session, "events/subscribe", { ...target(`${base}/burst`), ttlMs: 60_000 });
    const long = await rpc<{ id: string; refreshBefore: string }>(w.port, session, "events/subscribe", { ...target(`${base}/burst`), ttlMs: 3_600_000 });
    expect(long.id).toBe(short.id);
    expect(Date.parse(long.refreshBefore)).toBeGreaterThan(Date.parse(short.refreshBefore));
    expect(w.stats().subscriptions).toBe(n);

    // the receiver does not know this secret: it answers 401 to the challenge, so nothing is registered
    const other = "whsec_" + randomBytes(32).toString("base64");
    await expect(rpc(w.port, session, "events/subscribe", { name: EVENT_MESSAGE_RECEIVED, arguments: {}, delivery: { mode: "webhook", url: `${base}/forged`, secret: other } })).rejects.toMatchObject({ code: -32027 });
    for (const url of ["not a url", "file:///etc/passwd"]) {
      await expect(rpc(w.port, session, "events/subscribe", { name: EVENT_MESSAGE_RECEIVED, arguments: {}, delivery: { mode: "webhook", url, secret: SECRET } })).rejects.toMatchObject({ code: expect.any(Number) });
    }
    expect(w.stats().subscriptions).toBe(n);

    // a wrong token can neither subscribe nor unsubscribe
    for (const method of ["events/subscribe", "events/unsubscribe", "events/list"]) {
      expect((await http(w.port, "POST", { jsonrpc: "2.0", id: 1, method, params: target(`${base}/burst`) }, session, "wrong-token-0123456789")).status).toBe(401);
    }
    expect(w.stats().subscriptions).toBe(n);

    const alice = await sender("web-e2e-alice");
    try {
      const before = hook.accepted("/burst").length;
      await alice.callTool("send_message", { to: WEB_NAME, message: "after refusals" });
      await until(() => hook.accepted("/burst").length === before + 1, "the subscription still delivers");
      await sleep(300);
      expect(hook.accepted("/burst")).toHaveLength(before + 1);
      expect(hook.attempts.filter((a) => a.path === "/forged")).toHaveLength(0);
      expect(await rpc(w.port, session, "events/unsubscribe", target(`${base}/burst`))).toEqual({});
      expect(w.stats().subscriptions).toBe(n - 1);
      expect(textOf(await rpc(w.port, session, "tools/call", { name: "check_messages", arguments: {} }))).toMatch(/after refusals/);
    } finally {
      await alice.close();
    }
  }, 60_000);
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

  it("serves MCP and Events through the secret path and the query token without Authorization, as the bearer principal", async () => {
    const GATE = `g${randomBytes(20).toString("hex")}`;
    const QT = `q${randomBytes(20).toString("hex")}`;
    const NAME = "web-e2e-gate";
    const r = run(
      {
        AGENT_MESSENGER_NAME: NAME,
        AGENT_MESSENGER_WEB_STATE: join(dir, "gate-events.json"),
        AGENT_MESSENGER_WEB_TOKEN: WEB_TOKEN,
        AGENT_MESSENGER_WEB_PATH_SECRET: GATE,
        AGENT_MESSENGER_WEB_QUERY_TOKEN: QT,
        AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS: "1",
      },
      ["--port", "0"],
    );
    const alice = await sender("web-e2e-alice");
    try {
      await until(() => /on http:\/\/127\.0\.0\.1:\d+\/mcp/.test(r.err()), "the listening line", 15_000);
      const port = Number(/on http:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(r.err())![1]);
      expect(r.err()).toMatch(/query token: on, secret path: on/);
      // no Authorization unless a bearer token is passed
      const call = async (path: string, method: string, body?: unknown, session?: string, bearer?: string) => {
        const headers: Record<string, string> = { accept: "application/json, text/event-stream" };
        if (body !== undefined) headers["content-type"] = "application/json";
        if (session) headers["mcp-session-id"] = session;
        if (bearer) headers.authorization = `Bearer ${bearer}`;
        const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await res.text();
        let json: any = undefined;
        try {
          json = text ? JSON.parse(text) : undefined;
        } catch {
          // not JSON
        }
        return { status: res.status, session: res.headers.get("mcp-session-id"), json };
      };
      const req = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: rpcId++, method, params });
      const INIT = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } };
      const gate = `/mcp/${GATE}`;
      const query = `/mcp?token=${QT}`;

      // refused: no secret, a wrong path, a wrong bearer token next to the right path, a repeated query token
      expect((await call("/mcp", "POST", req("initialize", INIT))).status).toBe(401);
      expect((await call(`${gate}x`, "POST", req("initialize", INIT))).status).toBe(404);
      expect((await call(gate, "POST", req("initialize", INIT), undefined, "wrong-token-0123456789")).status).toBe(401);
      expect((await call(`${query}&token=${QT}`, "POST", req("initialize", INIT))).status).toBe(401);

      // the secret path: initialize, notification, tools/list, events/subscribe
      const init = await call(gate, "POST", req("initialize", INIT));
      expect(init.status).toBe(200);
      const session = init.session!;
      expect(typeof session).toBe("string");
      expect(init.json.result.serverInfo.name).toBe("agent-messenger");
      expect((await call(gate, "POST", { jsonrpc: "2.0", method: "notifications/initialized" }, session)).status).toBe(202);
      const tools = await call(gate, "POST", req("tools/list"), session);
      expect(tools.json.result.tools.map((t: { name: string }) => t.name)).toContain("check_messages");
      const sub = await call(gate, "POST", req("events/subscribe", target(`${base}/gate`)), session);
      expect(sub.status).toBe(200);
      expect(sub.json.error).toBeUndefined();
      const id = sub.json.result.id as string;
      expect(typeof id).toBe("string");

      // the query token and the bearer token reach the same session and the same subscription: one principal
      const viaQuery = await call(query, "POST", req("events/subscribe", target(`${base}/gate`)), session);
      expect(viaQuery.json.result.id).toBe(id);
      const viaBearer = await call("/mcp", "POST", req("events/subscribe", target(`${base}/gate`)), session, WEB_TOKEN);
      expect(viaBearer.json.result.id).toBe(id);
      // a second session, opened with the query token alone
      const init2 = await call(query, "POST", req("initialize", INIT));
      expect(init2.status).toBe(200);
      const session2 = init2.session!;
      expect(session2).not.toBe(session);

      // a message becomes one webhook delivery; its text is read through the query token
      expect(textOf(await alice.callTool("send_message", { to: NAME, message: "hello through the gate" }))).not.toMatch(/"isError":true/);
      await until(() => hook.accepted("/gate").length === 1, "event for /gate");
      const a = hook.accepted("/gate")[0];
      expect(a.signed && a.fresh).toBe(true);
      expect(a.subscription).toBe(id);
      expect(a.body.data).toMatchObject({ from_name: "web-e2e-alice", to_name: NAME });
      const read = await call(query, "POST", req("tools/call", { name: "check_messages", arguments: {} }), session2);
      expect(textOf(read.json.result)).toMatch(/hello through the gate/);

      // unsubscribe through the bearer token, end both sessions through the URL secrets
      const unsub = await call("/mcp", "POST", req("events/unsubscribe", target(`${base}/gate`)), session, WEB_TOKEN);
      expect(unsub.json.result).toEqual({});
      expect((await call(gate, "DELETE", undefined, session)).status).toBe(204);
      expect((await call(gate, "POST", req("tools/list"), session)).status).toBe(404);
      expect((await call(query, "DELETE", undefined, session2)).status).toBe(204);
      expect((await call("/mcp", "POST", req("tools/list"), session2, WEB_TOKEN)).status).toBe(404);
    } finally {
      await alice.close();
      r.p.kill("SIGTERM");
    }
    expect(await r.exit).toBe(0);
    for (const s of [WEB_TOKEN, GATE, QT]) expect(r.err()).not.toContain(s);
  }, 60_000);
});
