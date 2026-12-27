/**
 * Issue #36 (BR-F): a started web host keeps its MCP HTTP session, its Events subscription and its process while the
 * broker is down, answers the tools with a connection failure (not an empty list, not INVALID_ARGUMENT), and the same
 * session works again after the broker is back: new messages (pull and push) reach the authorized loopback callback
 * with no host restart, no new initialize and no new subscribe. Recovery itself is core's (BR-D).
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files, synthetic tokens of this run only.
 */
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import type { Server } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startWeb } from "../src/hosts/web.js";
import { EVENT_MESSAGE_RECEIVED } from "../src/web/events.js";
import { signWebhook } from "../src/web/webhook.js";
import { baseEnv, listenFree, sleep, startBrokerPort } from "./helpers.js";

const WEB_TOKEN = randomBytes(24).toString("base64url");
const SECRET = "whsec_" + randomBytes(32).toString("base64");
const WEB_NAME = "host-recovery-web";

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

interface Attempt {
  path: string;
  id: string;
  signed: boolean;
  body: any;
}

/** loopback webhook receiver: answers the signed challenge, records every signed event */
function receiver() {
  const attempts: Attempt[] = [];
  let verifications = 0;
  const server: Server = createHttpServer((req, res) => {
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
      if (!signed) {
        res.writeHead(401).end();
        return;
      }
      if (body?.type === "verification") {
        verifications++;
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ challenge: body.challenge }));
        return;
      }
      attempts.push({ path: req.url ?? "", id, signed, body });
      res.writeHead(204).end();
    });
  });
  return {
    attempts,
    verifications: () => verifications,
    async listen(): Promise<string> {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "am-host-recovery-web-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, "config.json");
  const common = {
    ...baseEnv(),
    HOME: dir,
    // the client state file is inside the test's own directory too: nothing of this test is written outside it
    AGENT_MESSENGER_CLIENT_STATE: join(dir, "client-state.json"),
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_DISCOVERY_PORT: String(await freeUdpPort()),
    AGENT_MESSENGER_DISCOVERY_ADDR: "127.0.0.1",
    AGENT_MESSENGER_CONFIG: config,
  };
  const env0 = { ...common, AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: join(dir, "original.json"), AGENT_MESSENGER_BROKER_ID: "original" };
  // the stop is registered when the broker is spawned, before the wait for its port
  const first = await startBrokerPort(env0, (p) => cleanups.push(() => stop(p)));
  const PORT = first.port;
  writeFileSync(config, JSON.stringify({ brokers: [`http://127.0.0.1:${PORT}`] }));
  const webEnv = {
    ...common,
    AGENT_MESSENGER_PORT: String(await freeTcpPort()),
    AGENT_MESSENGER_STATE: join(dir, "local.json"),
    AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300",
    // long grace: the outage of this test never reaches the local fallback, the host waits on the same URL
    AGENT_MESSENGER_GRACE_MS: "60000",
    AGENT_MESSENGER_NAME: WEB_NAME,
    AGENT_MESSENGER_WEB_TOKEN: WEB_TOKEN,
    AGENT_MESSENGER_WEB_STATE: join(dir, "events.json"),
    AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS: "1",
  };
  return { dir, common, proc: first.proc, brokerEnv: { ...env0, AGENT_MESSENGER_PORT: String(PORT) }, webEnv, PORT };
}

describe("web host across a broker outage (#36)", () => {
  it("keeps the MCP HTTP session and the Events subscription, answers a connection failure while the broker is down, and delivers again after it is back", async () => {
    const { proc, brokerEnv, webEnv, PORT } = await setup();
    const post = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${PORT}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);

    const hook = receiver();
    const base = await hook.listen();
    cleanups.push(() => hook.close());
    const logs: string[] = [];
    const fatals: string[] = [];
    const web = await startWeb({ env: webEnv as never, port: 0, log: (m: string) => void logs.push(m), hub: { retryMinMs: 40, retryMaxMs: 150 }, onFatal: (r) => void fatals.push(r) });
    cleanups.push(() => web.close());

    let rpcId = 1;
    let initializes = 0;
    let subscribes = 0;
    async function http(method: string, body?: unknown, session?: string) {
      const headers: Record<string, string> = { authorization: `Bearer ${WEB_TOKEN}`, accept: "application/json, text/event-stream" };
      if (body !== undefined) headers["content-type"] = "application/json";
      if (session) headers["mcp-session-id"] = session;
      const res = await fetch(`http://127.0.0.1:${web.port}/mcp`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      let json: any = undefined;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        // not JSON
      }
      return { status: res.status, session: res.headers.get("mcp-session-id"), json };
    }
    initializes++;
    const init = await http("POST", { jsonrpc: "2.0", id: rpcId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    expect(init.status).toBe(200);
    const session = init.session!;
    expect(typeof session).toBe("string");
    await http("POST", { jsonrpc: "2.0", method: "notifications/initialized" }, session);

    /** every later call goes through the one session opened above */
    async function rpc(method: string, params?: unknown) {
      const r = await http("POST", { jsonrpc: "2.0", id: rpcId++, method, params }, session);
      expect(r.status, `${method} http status`).toBe(200);
      return r.json as { result?: any; error?: { code: number; message: string } };
    }
    async function tool(name: string, args: Record<string, unknown> = {}) {
      const r = await rpc("tools/call", { name, arguments: args });
      expect(r.error, name).toBeUndefined();
      const text = ((r.result?.content ?? []) as { text?: string }[]).map((c) => c.text ?? "").join("\n");
      return { isError: r.result?.isError === true, text };
    }

    subscribes++;
    const subscribed = await rpc("events/subscribe", { name: EVENT_MESSAGE_RECEIVED, arguments: {}, delivery: { mode: "webhook", url: `${base}/all`, secret: SECRET } });
    expect(subscribed.error).toBeUndefined();
    expect(hook.verifications()).toBe(1);
    expect(web.stats().subscriptions).toBe(1);

    const ghost = (await post("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name: "ghost" })).id as string;
    const idOfWeb = async () => ((await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string; id: string }[]).find((p) => p.name === WEB_NAME)?.id;
    const webIdBefore = await idOfWeb();
    expect(webIdBefore).toBeDefined();

    // before the outage
    const preList = await tool("list_peers");
    expect(preList.isError).toBe(false);
    expect(preList.text).toContain("Name: ghost");
    expect((await tool("send_message", { to: "ghost", message: "before outage" })).isError).toBe(false);
    expect((await post("/send-message", { to: webIdBefore, from_id: ghost, from_name: "ghost", text: "before outage in", mode: "pull" })).ok).toBe(true);
    expect(await until(() => hook.attempts.length === 1, 10000)).toBe(true);
    expect((await tool("check_messages")).text).toContain("before outage in");
    const sessionsBefore = web.sessionCount();

    // broker down: each tool answers a connection failure on the same HTTP session
    await stop(proc);
    expect(await until(async () => (await tool("list_peers")).isError, 8000)).toBe(true);
    const during: Record<string, string> = {};
    for (const [name, args] of [["list_peers", {}], ["send_message", { to: "ghost", message: "during outage" }], ["check_messages", {}]] as const) {
      const r = await tool(name, args as Record<string, unknown>);
      during[name] = r.text;
      expect(r.isError, name).toBe(true);
      expect(r.text, name).toMatch(new RegExp(`^Error \\(${name}\\): .*ECONNREFUSED`));
      expect(r.text, name).not.toMatch(/INVALID_ARGUMENT|Found \d+ peer|No peers|No new messages|Message sent/);
    }
    console.log("WEB_DURING_OUTAGE", JSON.stringify(during));
    // the session, the subscription and the process are all still there, and Events answers locally
    expect(web.sessionCount()).toBe(sessionsBefore);
    expect(web.stats().subscriptions).toBe(1);
    expect((await rpc("events/list")).error).toBeUndefined();
    expect((await rpc("tools/list")).result.tools.length).toBeGreaterThan(0);
    expect(fatals).toEqual([]);

    // broker back on the same port and state: no web restart, no new initialize, no new subscribe
    const t0 = Date.now();
    const again = await startBrokerPort(brokerEnv, (p) => cleanups.push(() => stop(p)));
    expect(await until(async () => !(await tool("list_peers")).isError, 30000)).toBe(true);
    console.log("WEB_RECOVERED_MS", Date.now() - t0);
    let webIdAfter: string | undefined;
    expect(await until(async () => (webIdAfter = await idOfWeb()) !== undefined, 10000)).toBe(true);

    const upList = await tool("list_peers");
    expect(upList.isError).toBe(false);
    expect(upList.text).toContain("Name: ghost");
    const upSend = await tool("send_message", { to: "ghost", message: "after outage" });
    expect(upSend.isError).toBe(false);
    expect(upSend.text).toContain("Message sent to ghost");

    // new messages after the recovery reach the callback subscribed before the outage: pull and push
    const before = hook.attempts.length;
    const pull = await post("/send-message", { to: webIdAfter, from_id: ghost, from_name: "ghost", text: "after recovery pull", mode: "pull" });
    expect(pull.ok).toBe(true);
    const push = await post("/send-message", { to: webIdAfter, from_id: ghost, from_name: "ghost", text: "after recovery push", mode: "push" });
    expect(push.ok).toBe(true);
    expect(await until(() => hook.attempts.length >= before + 2, 15000)).toBe(true);
    await sleep(800);
    const fresh = hook.attempts.slice(before);
    console.log("WEB_EVENTS_AFTER", JSON.stringify(fresh.map((a) => ({ path: a.path, mode: a.body?.data?.mode, from: a.body?.data?.from_name, to: a.body?.data?.to_name }))));
    expect(fresh.length).toBe(2);
    expect(fresh.every((a) => a.signed && a.path === "/all")).toBe(true);
    expect(fresh.map((a) => a.body.data.mode).sort()).toEqual(["pull", "push"]);
    expect(fresh.every((a) => a.body.data.from_name === "ghost" && a.body.data.to_name === WEB_NAME)).toBe(true);
    // no event id repeats across the outage
    expect(new Set(hook.attempts.map((a) => a.id)).size).toBe(hook.attempts.length);

    let got = "";
    expect(await until(async () => {
      const r = await tool("check_messages");
      got += r.text;
      return !r.isError && got.includes("after recovery pull");
    }, 10000)).toBe(true);
    expect(got.split("after recovery pull").length - 1).toBe(1);
    expect(got).not.toContain("before outage in");

    // one initialize, one subscribe, one challenge for the whole run; the web process never reported a fatal state
    expect(initializes).toBe(1);
    expect(subscribes).toBe(1);
    expect(hook.verifications()).toBe(1);
    expect(web.stats().subscriptions).toBe(1);
    expect(web.sessionCount()).toBe(sessionsBefore);
    expect(fatals).toEqual([]);

    // the send refused during the outage was not sent later on its own
    await sleep(1500);
    const inbox = (await post("/poll-messages", { id: ghost })).messages as { text: string }[];
    expect(inbox.map((m) => m.text)).toEqual(["before outage", "after outage"]);
    console.log("WEB_IDS", JSON.stringify({ samePeerId: webIdBefore === webIdAfter }));
  }, 120_000);

  it("after a switch to an independent broker that gives the same message id, the same HTTP session and subscription get one event per message, each with its own event id", async () => {
    const { dir, common, webEnv, PORT } = await setup();
    // a second broker that shares nothing with the first: own state, own id, no discovery, no mesh config
    const second = await startBrokerPort(
      { ...common, AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_CONFIG: join(dir, "second-config.json"), AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: join(dir, "second.json"), AGENT_MESSENGER_BROKER_ID: "second" },
      (p) => cleanups.push(() => stop(p)),
    );
    const poster = (port: number) => (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);
    const postA = poster(PORT);
    const postB = poster(second.port);
    const idOn = async (post: typeof postA) => ((await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string; id: string }[]).find((p) => p.name === WEB_NAME)?.id;

    const hook = receiver();
    const base = await hook.listen();
    cleanups.push(() => hook.close());
    const fatals: string[] = [];
    const web = await startWeb({ env: webEnv as never, port: 0, log: () => {}, hub: { retryMinMs: 40, retryMaxMs: 150 }, onFatal: (r) => void fatals.push(r) });
    cleanups.push(() => web.close());

    let rpcId = 1;
    let initializes = 0;
    let subscribes = 0;
    async function http(body: unknown, session?: string) {
      const headers: Record<string, string> = { authorization: `Bearer ${WEB_TOKEN}`, accept: "application/json, text/event-stream", "content-type": "application/json" };
      if (session) headers["mcp-session-id"] = session;
      const res = await fetch(`http://127.0.0.1:${web.port}/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
      const text = await res.text();
      let json: any = undefined;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        // not JSON
      }
      return { status: res.status, session: res.headers.get("mcp-session-id"), json };
    }
    initializes++;
    const init = await http({ jsonrpc: "2.0", id: rpcId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    expect(init.status).toBe(200);
    const session = init.session!;
    expect(typeof session).toBe("string");
    await http({ jsonrpc: "2.0", method: "notifications/initialized" }, session);
    /** every later call goes through the one session opened above */
    async function rpc(method: string, params?: unknown) {
      const r = await http({ jsonrpc: "2.0", id: rpcId++, method, params }, session);
      expect(r.status, `${method} http status`).toBe(200);
      return r.json as { result?: any; error?: { code: number; message: string } };
    }

    subscribes++;
    const subscribed = await rpc("events/subscribe", { name: EVENT_MESSAGE_RECEIVED, arguments: {}, delivery: { mode: "webhook", url: `${base}/all`, secret: SECRET } });
    expect(subscribed.error).toBeUndefined();
    expect(hook.verifications()).toBe(1);
    const sessionsBefore = web.sessionCount();

    // one message on the original broker
    const webOnA = await idOn(postA);
    expect(webOnA).toBeDefined();
    const ghostA = (await postA("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name: "ghost" })).id as string;
    const sentA = await postA("/send-message", { to: webOnA, from_id: ghostA, from_name: "ghost", text: "from original", mode: "push" });
    expect(sentA.ok).toBe(true);
    expect(await until(() => hook.attempts.length === 1, 10000)).toBe(true);

    // switch on the same HTTP session: no web restart, no new initialize, no new subscribe
    const sw = await rpc("tools/call", { name: "set_broker", arguments: { url: `http://127.0.0.1:${second.port}` } });
    expect(sw.error).toBeUndefined();
    expect(sw.result?.isError, JSON.stringify(sw.result?.content)).not.toBe(true);
    let webOnB: string | undefined;
    expect(await until(async () => (webOnB = await idOn(postB)) !== undefined, 15000)).toBe(true);

    // one message on the second broker
    const ghostB = (await postB("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name: "ghost" })).id as string;
    const sentB = await postB("/send-message", { to: webOnB, from_id: ghostB, from_name: "ghost", text: "from second", mode: "push" });
    expect(sentB.ok).toBe(true);
    expect(await until(() => hook.attempts.length >= 2, 15000)).toBe(true);
    await sleep(800);

    console.log("WEB_SWITCH_EVENTS", JSON.stringify({ brokerMessageIds: [sentA.message_id, sentB.message_id], events: hook.attempts.map((a) => ({ eventId: a.id, path: a.path, message_id: a.body?.data?.message_id, from_id: a.body?.data?.from_id, to_id: a.body?.data?.to_id })) }));
    // the collision was really there: both brokers gave the same message id
    expect(sentA.message_id).toBeDefined();
    expect(sentB.message_id).toBe(sentA.message_id);
    // exactly one event per message, on the subscription made before the switch
    expect(hook.attempts.length).toBe(2);
    expect(hook.attempts.every((a) => a.signed && a.path === "/all")).toBe(true);
    expect(hook.attempts.map((a) => a.body.data.message_id)).toEqual([sentA.message_id, sentB.message_id]);
    expect(hook.attempts.map((a) => a.body.data.from_id)).toEqual([ghostA, ghostB]);
    // the two events do not share an event id
    expect(hook.attempts[0]!.id).not.toBe("");
    expect(hook.attempts[1]!.id).not.toBe("");
    expect(hook.attempts[1]!.id).not.toBe(hook.attempts[0]!.id);

    // one initialize, one subscribe, one challenge; same session, same subscription, no fatal state
    expect(initializes).toBe(1);
    expect(subscribes).toBe(1);
    expect(hook.verifications()).toBe(1);
    expect(web.stats().subscriptions).toBe(1);
    expect(web.sessionCount()).toBe(sessionsBefore);
    expect(fatals).toEqual([]);
  }, 90_000);
});
