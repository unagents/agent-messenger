/**
 * close({ handover: true }) with a real broker (Issue #9; OS-picked port, discovery off, temp state):
 * the registration stays at the broker, so a successor that registers the same name takes over the id and the
 * unread (sent before the stop, during the gap to the name and to the old id), in order and once. The default
 * close() still unregisters: a successor gets a new id.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import { baseEnv, sleep, startBrokerPort } from "./helpers.js";

const TOKEN = "close-handover-token";
/** longer than the broker's FAST_TAKEOVER_MS (1.5 s): the stopped holder is taken over without the NAME_PENDING wait */
const GAP_MS = 2_000;
let dir = "";
let proc: ChildProcess | null = null;
let port = 0;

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

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "am-close-handover-"));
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
}, 30_000);

afterAll(async () => {
  if (proc) {
    const done = new Promise((r) => proc!.once("exit", r));
    proc.kill("SIGTERM");
    await Promise.race([done, sleep(3000)]);
  }
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

/** `instanceId`: another pid for the broker (a restarted process; the same pid@hostname would replace the registration, not take it over) */
function makeClient(name: string, n: string, instanceId?: number) {
  const cfg = loadConfig({
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(port),
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_HEARTBEAT_MS: "15000",
    AGENT_MESSENGER_CONFIG: join(dir, `c-${n}.json`),
    AGENT_MESSENGER_CLIENT_STATE: join(dir, `s-${n}.json`),
  });
  const client = createMessengerClient({
    config: cfg,
    log: () => {},
    name,
    ...(instanceId ? { instanceId } : {}),
    notifier: { unread: async () => true, ping: async () => {}, push: async () => false },
  });
  // every client here runs in this one process: its own hostname, like a successor on another host
  client.peer.hostname = `h-${n}`;
  return client;
}

async function sender(name: string, pid: number): Promise<string> {
  const s = await post<{ id: string }>("/register", { pid, hostname: "other-host", cwd: "/", git_root: null, tty: null, name, summary: "" });
  return s.id;
}

async function pullTo(from: string, fromName: string, to: string, text: string): Promise<number> {
  const r = await post<{ ok?: boolean; message_id?: number; error?: string }>("/send-message", { from_id: from, from_name: fromName, to, text, mode: "pull" });
  expect(r.ok, String(r.error)).toBe(true);
  return r.message_id as number;
}

async function alivePeers(): Promise<{ id: string; name: string }[]> {
  const r = await post<any>("/list-peers", { scope: "all" });
  return Array.isArray(r) ? r : (r.peers ?? []);
}

describe.concurrent("close() with handover", () => {
  it("handover: the registration stays, the successor gets the same id and the unread (before, gap by name, gap by old id, after) in order, once", async () => {
    const from = await sender("ch-from-1", 999_501);
    const a = makeClient("ch-take", "a1");
    await a.connect();
    const idA = a.peer.id as string;
    expect(await until(() => a.streamState().state === "streaming", 5000)).toBe(true);
    const before = await pullTo(from, "ch-from-1", "ch-take", "before");

    await a.close(undefined, { handover: true });
    expect((await alivePeers()).filter((p) => p.name === "ch-take").map((p) => p.id)).toEqual([idA]);
    const gapByName = await pullTo(from, "ch-from-1", "ch-take", "gap by name");
    const gapById = await pullTo(from, "ch-from-1", idA, "gap by old id");
    await sleep(GAP_MS);

    const b = makeClient("ch-take", "b1");
    try {
      await b.connect();
      expect(b.peer.id).toBe(idA);
      expect((await alivePeers()).filter((p) => p.name === "ch-take").map((p) => p.id)).toEqual([idA]);
      const got = await b.checkMessages();
      expect(got.map((m) => m.id)).toEqual([before, gapByName, gapById]);
      expect(got.map((m) => m.text)).toEqual(["before", "gap by name", "gap by old id"]);
      const after = await pullTo(from, "ch-from-1", "ch-take", "after");
      const afterId = await pullTo(from, "ch-from-1", idA, "after by old id");
      const got2 = await b.checkMessages();
      expect(got2.map((m) => m.id)).toEqual([after, afterId]);
      expect(await b.checkMessages()).toEqual([]);
    } finally {
      await b.close();
    }
    // the successor's normal stop unregisters
    expect((await alivePeers()).some((p) => p.id === idA)).toBe(false);
  }, 60_000);

  it("rollback: after a handover stop the same host comes back with the same id and reads the unread", async () => {
    const from = await sender("ch-from-2", 999_502);
    const a = makeClient("ch-back", "a2");
    await a.connect();
    const idA = a.peer.id as string;
    await a.close(undefined, { handover: true });
    const gap = await pullTo(from, "ch-from-2", "ch-back", "gap");
    await sleep(GAP_MS);
    // the same host, a new process (another pid), as after a restart
    const a2 = makeClient("ch-back", "a2", 1);
    try {
      await a2.connect();
      expect(a2.peer.id).toBe(idA);
      expect((await a2.checkMessages()).map((m) => m.id)).toEqual([gap]);
    } finally {
      await a2.close();
    }
  }, 60_000);

  it("default close() unregisters: the name is free and a successor gets another id", async () => {
    const a = makeClient("ch-plain", "a3");
    await a.connect();
    const idA = a.peer.id as string;
    await a.close();
    expect((await alivePeers()).some((p) => p.id === idA || p.name === "ch-plain")).toBe(false);
    const b = makeClient("ch-plain", "b3");
    try {
      await b.connect();
      expect(b.peer.id).not.toBe(idA);
    } finally {
      await b.close();
    }
  }, 60_000);

  it("close({ handover: false }) is the default stop", async () => {
    const a = makeClient("ch-false", "a4");
    await a.connect();
    const idA = a.peer.id as string;
    await a.close(undefined, { handover: false });
    expect((await alivePeers()).some((p) => p.id === idA)).toBe(false);
  }, 30_000);
});
