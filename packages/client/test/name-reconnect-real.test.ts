/**
 * 0.14.3 (a): a 0.13+ client that is re-opening its /events stream (longer than the fast takeover time of 1.5 s) keeps
 * its name. A TCP proxy between the client and a real broker (OS-picked ports, discovery off, temp state) cuts the
 * stream; the client waits `reconnectMinMs` (4 s) before it connects again. A second process asking for the name
 * meanwhile must not get the registration; a client that is really gone (closed without unregister) is still taken over.
 */
import type { ChildProcess } from "node:child_process";
import { createServer, connect as netConnect, type Server, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import { baseEnv, sleep, startBrokerPort } from "./helpers.js";

const TOKEN = "name-reconnect-token";
const ROOT = new URL("../.test-tmp/", import.meta.url).pathname;
let dir = "";
let proc: ChildProcess | null = null;
let port = 0;
let proxy: Server;
let proxyPort = 0;
const socks = new Set<Socket>();

async function post<T = any>(path: string, body: unknown): Promise<T> {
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

function cutAll() {
  for (const s of [...socks]) s.destroy();
  socks.clear();
}

beforeAll(async () => {
  const { mkdirSync } = await import("node:fs");
  mkdirSync(ROOT, { recursive: true });
  dir = mkdtempSync(join(ROOT, "namerc-"));
  const r = await startBrokerPort({
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_PORT: "0",
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_STATE: join(dir, "broker.json"),
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
  });
  proc = r.proc;
  port = r.port;
  proxy = createServer((c) => {
    const u = netConnect(port, "127.0.0.1");
    socks.add(c);
    socks.add(u);
    c.pipe(u);
    u.pipe(c);
    const end = () => {
      c.destroy();
      u.destroy();
      socks.delete(c);
      socks.delete(u);
    };
    c.on("error", end);
    u.on("error", end);
    c.on("close", end);
    u.on("close", end);
  });
  await new Promise<void>((res) => proxy.listen(0, "127.0.0.1", res));
  proxyPort = (proxy.address() as { port: number }).port;
}, 30_000);

afterAll(async () => {
  cutAll();
  try {
    proxy?.close();
  } catch {
    // already closed
  }
  if (proc) {
    const done = new Promise((r) => proc!.once("exit", r));
    proc.kill("SIGTERM");
    await Promise.race([done, sleep(3000)]);
  }
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

function makeClient(name: string, n: string) {
  const cfg = loadConfig({
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(proxyPort),
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_HEARTBEAT_MS: "15000",
    AGENT_MESSENGER_CONFIG: join(dir, `c-${n}.json`),
    AGENT_MESSENGER_CLIENT_STATE: join(dir, `s-${n}.json`),
  });
  const client = createMessengerClient({
    config: cfg,
    log: () => {},
    name,
    notifier: { unread: async () => true, ping: async () => {}, push: async () => false },
    streamTiming: { reconnectMinMs: 4000 },
  });
  client.peer.hostname = `h-${n}`;
  return client;
}

const claim = (name: string, pid: number) => post<any>("/register", { pid, hostname: "other-host", cwd: "/", git_root: null, tty: null, name, summary: "" });

describe("a client re-opening its stream keeps its name (0.14.3 a)", () => {
  it("another process asking for the name 2 s into a 4 s reconnect gets NAME_PENDING, not the registration", async () => {
    const client = makeClient("nrc-live", "a");
    try {
      await client.connect();
      expect(await until(() => client.streamState().state === "streaming", 5000)).toBe(true);
      const id = client.peer.id;
      cutAll(); // the stream is gone; the client reconnects in 4 s
      await sleep(2200); // past the fast takeover time (1.5 s)
      expect(client.streamState().state).not.toBe("streaming");
      const r = await claim("nrc-live", 999_501);
      expect(r.id).toBeUndefined();
      expect(r.code).toBe("NAME_PENDING");
      // the client is back on its own id
      expect(await until(() => client.streamState().state === "streaming", 8000)).toBe(true);
      expect(client.peer.id).toBe(id);
    } finally {
      await client.close();
    }
  }, 30_000);

  it("a client that is gone (connection cut, never comes back) is still taken over at once", async () => {
    const client = makeClient("nrc-gone", "b");
    await client.connect();
    expect(await until(() => client.streamState().state === "streaming", 5000)).toBe(true);
    const id = client.peer.id;
    // nothing reaches the broker from this client any more (no unregister either): the registration is left behind
    proxy.close();
    cutAll();
    await sleep(2200);
    const r = await claim("nrc-gone", 999_502);
    expect(r).toEqual({ id });
    await client.close().catch(() => {});
  }, 30_000);
});
