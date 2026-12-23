/**
 * `web` reconnects: what an HTTP client gets back after it drops, deletes its session or the web process restarts.
 * Fixtures are synthetic: a loopback broker (child process), the web host (startWeb, in this process), stdio senders
 * and a loopback webhook receiver. Pins the current behavior (unread recovery, no duplicates, no misdelivery).
 * Isolation: 127.0.0.1 only, OS-picked ports, discovery off, state under wt .scratch/, env from baseEnv().
 */
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startWeb } from "../src/hosts/web.js";
import type { WebHandle } from "../src/hosts/web.js";
import { EVENT_MESSAGE_RECEIVED } from "../src/web/events.js";
import { signWebhook } from "../src/web/webhook.js";
import { baseEnv, sleep, startBrokerPort, startClientProcess } from "./helpers.js";

const SCRATCH = fileURLToPath(new URL("../../../.scratch/", import.meta.url));
mkdirSync(SCRATCH, { recursive: true });
const dir = mkdtempSync(join(SCRATCH, "am-web-reconnect-"));
const STATE = join(dir, "events.json");
const BROKER_TOKEN = "test-token";
const WEB_TOKEN = "web-reconnect-token-fedcba98765432";
const WRONG_TOKEN = "web-reconnect-wrong-0123456789";
const SECRET = "whsec_" + randomBytes(32).toString("base64");
const WEB_NAME = "web-reconnect";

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

function webEnv(): Record<string, string | undefined> {
  return {
    ...env,
    AGENT_MESSENGER_NAME: WEB_NAME,
    AGENT_MESSENGER_WEB_TOKEN: WEB_TOKEN,
    AGENT_MESSENGER_WEB_STATE: STATE,
    AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS: "1",
  };
}

interface Attempt {
  path: string;
  id: string;
  signed: boolean;
  status: number;
  body: any;
}

function receiver() {
  const attempts: Attempt[] = [];
  let failing = 0;
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => (raw += c));
    req.on("end", () => {
      const id = String(req.headers["webhook-id"] ?? "");
      const ts = Number(req.headers["webhook-timestamp"]);
      const sig = String(req.headers["webhook-signature"] ?? "");
      const signed = sig.split(" ").includes(signWebhook(SECRET, id, ts, raw));
      let body: any = null;
      try {
        body = JSON.parse(raw);
      } catch {
        // recorded as null
      }
      if (body?.type === "verification") {
        if (!signed) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ challenge: body.challenge }));
        return;
      }
      let status = 204;
      if (!signed) status = 401;
      else if (failing > 0) {
        failing--;
        status = 500;
      }
      attempts.push({ path: req.url ?? "", id, signed, status, body });
      res.writeHead(status).end();
    });
  });
  return {
    attempts,
    accepted: (path?: string) => attempts.filter((a) => a.status === 204 && (path === undefined || a.path === path)),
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

let rpcId = 500;
async function open(port: number): Promise<string> {
  const r = await http(port, "POST", { jsonrpc: "2.0", id: rpcId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  expect(r.status).toBe(200);
  expect(typeof r.session).toBe("string");
  await http(port, "POST", { jsonrpc: "2.0", method: "notifications/initialized" }, r.session!);
  return r.session!;
}

async function rpc<T = any>(port: number, session: string, method: string, params?: unknown): Promise<T> {
  const r = await http(port, "POST", { jsonrpc: "2.0", id: rpcId++, method, params }, session);
  if (r.status !== 200) throw Object.assign(new Error(`http ${r.status}`), { status: r.status });
  if (r.json.error) throw Object.assign(new Error(r.json.error.message), r.json.error);
  return r.json.result as T;
}

const target = (url: string, from?: string) => ({ name: EVENT_MESSAGE_RECEIVED, arguments: from === undefined ? {} : { from }, delivery: { mode: "webhook", url, secret: SECRET } });
const textOf = (result: any): string => JSON.stringify(result);
const occurrences = (hay: string, needle: string) => hay.split(needle).length - 1;
const HUB = { retryMinMs: 40, retryMaxMs: 150 };

async function sender(name: string) {
  const c = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: name });
  await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  c.notify("notifications/initialized");
  await c.confirm();
  return c;
}

/** POST check_messages on a raw socket and destroy it as soon as the request is written: the reply is never read. */
function dropMidCall(port: number, session: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name: "check_messages", arguments: {} } });
    const head = [
      "POST /mcp HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      `Authorization: Bearer ${WEB_TOKEN}`,
      "Accept: application/json, text/event-stream",
      "Content-Type: application/json",
      `Mcp-Session-Id: ${session}`,
      `Content-Length: ${Buffer.byteLength(body)}`,
      "Connection: close",
      "",
      "",
    ].join("\r\n");
    const sock = connect(port, "127.0.0.1", () => {
      sock.write(head + body, () => {
        sock.destroy();
        resolve();
      });
    });
    sock.on("error", () => resolve());
  });
}

let broker: ChildProcess;
let hook: ReturnType<typeof receiver>;
let base = "";
let web: WebHandle;
let alice: Awaited<ReturnType<typeof sender>>;
let carol: Awaited<ReturnType<typeof sender>>;
let sentCount = 0;

const boot = async () => (web = await startWeb({ env: webEnv() as never, port: 0, log: () => {}, hub: HUB }));
const peers = async () => (textOf(await alice.callTool("list_peers", {})).match(/web-reconnect\b(?!-)/g) ?? []).length;
const read = async (session: string) => textOf(await rpc(web.port, session, "tools/call", { name: "check_messages", arguments: {} }));
/** send one message to the web peer and wait until its event (the /all subscription has no filter) is accepted */
async function say(who: typeof alice, message: string) {
  expect(textOf(await who.callTool("send_message", { to: WEB_NAME, message }))).not.toMatch(/"isError":true/);
  sentCount++;
  await until(() => hook.accepted("/all").length === sentCount, `event for ${message}`);
}
const noRepeats = () => {
  const ids = hook.accepted("/all").map((a) => a.body.data.message_id);
  expect(new Set(ids).size).toBe(ids.length);
};

beforeAll(async () => {
  const started = await startBrokerPort(env);
  broker = started.proc;
  env.AGENT_MESSENGER_PORT = String(started.port);
  hook = receiver();
  base = await hook.listen();
  await boot();
  alice = await sender("web-reconnect-alice");
  carol = await sender("web-reconnect-carol");
  const s = await open(web.port);
  await rpc(web.port, s, "events/subscribe", target(`${base}/all`));
  await rpc(web.port, s, "events/subscribe", target(`${base}/carol`, "web-reconnect-carol"));
  await http(web.port, "DELETE", undefined, s);
}, 30_000);

afterAll(async () => {
  await alice?.close();
  await carol?.close();
  await web?.close();
  await hook?.close();
  if (broker) {
    await new Promise<void>((r) => {
      broker.once("exit", () => r());
      broker.kill("SIGTERM");
    });
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("web reconnect", () => {
  it("a check_messages whose client dropped before the reply leaves the text unread: the next session reads it once, and no event repeats", async () => {
    const outcomes: number[] = [];
    const before = await peers();
    const subs = web.stats().subscriptions;
    for (let i = 0; i < 5; i++) {
      const tag = `lost-${i}#`;
      const s1 = await open(web.port);
      await say(alice, tag);
      await dropMidCall(web.port, s1);
      await sleep(150);
      const s2 = await open(web.port);
      const seen = occurrences(await read(s2), tag);
      expect(seen).toBe(1);
      expect(occurrences(await read(s2), tag)).toBe(0);
      outcomes.push(seen);
    }
    console.log(`lost-reply outcomes (1 = readable afterwards, 0 = lost with the dropped call): ${JSON.stringify(outcomes)}`);
    expect(hook.accepted("/all")).toHaveLength(sentCount);
    noRepeats();
    expect(await peers()).toBe(before);
    expect(web.stats().subscriptions).toBe(subs);
  }, 20_000);

  it("a DELETEd session and a web restart both leave the old id at 404; the unread text is read once on the new session; peer and subscriptions are unchanged", async () => {
    const before = await peers();
    const subs = web.stats().subscriptions;
    const old1 = await open(web.port);
    await say(alice, "reconnect-delete#");
    expect((await http(web.port, "DELETE", undefined, old1)).status).toBeLessThan(300);
    await expect(rpc(web.port, old1, "tools/list")).rejects.toMatchObject({ status: 404 });
    const new1 = await open(web.port);
    expect(new1).not.toBe(old1);
    expect(occurrences(await read(new1), "reconnect-delete#")).toBe(1);
    expect(occurrences(await read(new1), "reconnect-delete#")).toBe(0);
    expect(await peers()).toBe(before);
    expect(web.stats().subscriptions).toBe(subs);

    const old2 = await open(web.port);
    await say(alice, "reconnect-restart#");
    await web.close();
    await boot();
    await expect(rpc(web.port, old2, "tools/list")).rejects.toMatchObject({ status: 404 });
    const new2 = await open(web.port);
    expect(new2).not.toBe(old2);
    expect(occurrences(await read(new2), "reconnect-restart#")).toBe(1);
    expect(occurrences(await read(new2), "reconnect-restart#")).toBe(0);
    await sleep(400);
    expect(await peers()).toBe(before);
    expect(web.stats().subscriptions).toBe(subs);
    expect(hook.accepted("/all")).toHaveLength(sentCount);
    noRepeats();
  }, 20_000);

  it("three messages that arrive while no session is open are read in send order, once, on the first call after reconnect", async () => {
    const open0 = web.sessionCount();
    const s0 = await open(web.port);
    expect(web.sessionCount()).toBe(open0 + 1);
    expect((await http(web.port, "DELETE", undefined, s0)).status).toBeLessThan(300);
    expect(web.sessionCount()).toBe(open0); // earlier tests leave their own sessions open; only the one used for the gap is gone
    for (const t of ["gap-1#", "gap-2#", "gap-3#"]) await say(alice, t);
    const s1 = await open(web.port);
    const first = await read(s1);
    for (const t of ["gap-1#", "gap-2#", "gap-3#"]) expect(occurrences(first, t), t).toBe(1);
    expect(first.indexOf("gap-1#")).toBeLessThan(first.indexOf("gap-2#"));
    expect(first.indexOf("gap-2#")).toBeLessThan(first.indexOf("gap-3#"));
    const second = await read(s1);
    for (const t of ["gap-1#", "gap-2#", "gap-3#"]) expect(second).not.toContain(t);
    await sleep(300);
    expect(hook.accepted("/all")).toHaveLength(sentCount);
    noRepeats();
  }, 20_000);

  it("a retry that spans a web restart keeps the same event id and the same webhook-id, and is accepted once", async () => {
    const start = hook.attempts.length;
    hook.fail(1_000_000);
    await alice.callTool("send_message", { to: WEB_NAME, message: "retry-restart#" });
    sentCount++;
    await until(() => hook.attempts.slice(start).some((a) => a.path === "/all" && a.status === 500), "a failed attempt");
    await web.close();
    hook.fail(1);
    await boot();
    await until(() => hook.accepted("/all").length === sentCount, "accepted after restart");
    await sleep(500);
    const mine = hook.attempts.slice(start).filter((a) => a.path === "/all");
    expect(new Set(mine.map((a) => a.body.eventId)).size).toBe(1);
    expect(new Set(mine.map((a) => a.id)).size).toBe(1);
    expect(mine.filter((a) => a.status === 204)).toHaveLength(1);
    expect(mine.filter((a) => a.status === 500).length).toBeGreaterThanOrEqual(2);
    expect(hook.accepted("/all")).toHaveLength(sentCount);
    noRepeats();
    const s = await open(web.port);
    expect(occurrences(await read(s), "retry-restart#")).toBe(1);
  }, 20_000);

  it("another token (401) and an unknown session id (404) leave the unread text alone; the filtered subscription never gets another sender's event, before or after a reconnect", async () => {
    const carolBefore = hook.accepted("/carol").length;
    const s = await open(web.port);
    await say(alice, "guarded#");
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check_messages", arguments: {} } };
    expect((await http(web.port, "POST", call, s, WRONG_TOKEN)).status).toBe(401);
    expect((await http(web.port, "POST", call, "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await http(web.port, "POST", call, undefined)).status).toBe(400);
    expect(occurrences(await read(s), "guarded#")).toBe(1);
    expect(hook.accepted("/carol")).toHaveLength(carolBefore);

    await http(web.port, "DELETE", undefined, s);
    const s2 = await open(web.port);
    await say(alice, "guarded-2#");
    expect(hook.accepted("/carol")).toHaveLength(carolBefore);
    await say(carol, "from carol#");
    await until(() => hook.accepted("/carol").length === carolBefore + 1, "carol's event");
    await sleep(300);
    expect(hook.accepted("/carol")).toHaveLength(carolBefore + 1);
    expect(hook.accepted("/carol")[carolBefore].body.data.from_name).toBe("web-reconnect-carol");
    const text = await read(s2);
    expect(occurrences(text, "guarded-2#")).toBe(1);
    expect(occurrences(text, "from carol#")).toBe(1);
  }, 20_000);
});
