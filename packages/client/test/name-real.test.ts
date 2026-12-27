/**
 * Name uniqueness with a real broker (design 00 chapter 7, 形11・形47; OS-picked port, discovery off, temp state):
 * connect() takes over a silent holder's name and id, fails with NAME_TAKEN against a live holder, and close()
 * during a setName NAME_PENDING wait ends it with ABORTED and unregisters. Each test waits NAME_PENDING (20 s) once.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StreamState } from "@unagents/messenger-protocol";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import type { CodedError } from "../../core/src/peer.js";
import { baseEnv, sleep, startBrokerPort } from "./helpers.js";

const TOKEN = "name-real-token";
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
  dir = mkdtempSync(join(tmpdir(), "am-name-real-"));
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

function makeClient(name: string, heartbeatMs: number, n: string) {
  const cfg = loadConfig({
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(port),
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_HEARTBEAT_MS: String(heartbeatMs),
    AGENT_MESSENGER_CONFIG: join(dir, `c-${n}.json`),
    AGENT_MESSENGER_CLIENT_STATE: join(dir, `s-${n}.json`),
  });
  const rec = { events: [] as number[], states: [] as StreamState[], failed: [] as CodedError[] };
  const client = createMessengerClient({
    config: cfg,
    log: () => {},
    name,
    notifier: { unread: async () => true, ping: async () => {}, push: async () => false },
    streamHandlers: {
      onEvent: (ev) => {
        rec.events.push(ev.message_id);
      },
      onStreamState: (s) => {
        rec.states.push(s);
      },
    },
    onState: (e) => {
      if (e.state === "failed" && e.error) rec.failed.push(e.error);
    },
  });
  // every client here runs in this one process: give each its own hostname so a /register of one (same
  // pid@hostname) does not remove another
  client.peer.hostname = `h-${n}`;
  return { client, rec };
}

async function sender(name: string, pid: number): Promise<string> {
  const s = await post<{ id: string }>("/register", { pid, hostname: "other-host", cwd: "/", git_root: null, tty: null, name, summary: "" });
  return s.id;
}

async function pushTo(from: string, fromName: string, to: string, text: string): Promise<{ id?: number }> {
  return post("/send-message", { from_id: from, from_name: fromName, to, text, mode: "push" });
}

async function alivePeers(): Promise<{ id: string; name: string }[]> {
  const r = await post<any>("/list-peers", { scope: "all" });
  return Array.isArray(r) ? r : (r.peers ?? []);
}

describe.concurrent("name uniqueness with a real broker", () => {
  it("connect() takes over a silent holder: the previous id, and pushes to the name arrive", async () => {
    const holder = await sender("nr-take", 999_401); // never heartbeats again
    const { client, rec } = makeClient("nr-take", 15_000, "t");
    try {
      await client.connect(); // NAME_PENDING → wait → retry → takeover
      expect(client.peer.id).toBe(holder);
      expect(await until(() => client.streamState().state === "streaming", 5000)).toBe(true);
      const from = await sender("nr-take-from", 999_402);
      await pushTo(from, "nr-take-from", "nr-take", "to the heir");
      expect(await until(() => rec.events.length > 0, 5000)).toBe(true);
    } finally {
      await client.close();
    }
  }, 60_000);

  it("connect() against a live holder fails with NAME_TAKEN (no other name is made)", async () => {
    const holder = await sender("nr-live", 999_403);
    const hb = setInterval(() => void post("/heartbeat", { id: holder }).catch(() => {}), 500);
    const { client } = makeClient("nr-live", 15_000, "l");
    try {
      await expect(client.connect()).rejects.toMatchObject({ code: "NAME_TAKEN" });
      const peers = await alivePeers();
      expect(peers.filter((p) => p.name === "nr-live").map((p) => p.id)).toEqual([holder]);
    } finally {
      clearInterval(hb);
      await client.close();
    }
  }, 60_000);

  it("close() during setName's NAME_PENDING wait: setName ends with ABORTED, our id is unregistered, the holder stays", async () => {
    const holder = await sender("nr-held", 999_405);
    const { client } = makeClient("nr-closer", 15_000, "x");
    await client.connect();
    const myId = client.peer.id;
    const p = client.setName("nr-held");
    const settled = p.then(
      () => null,
      (e: unknown) => e
    );
    await sleep(500); // inside the 20 s wait
    await client.close();
    const err = (await settled) as { code?: string } | null;
    expect(err?.code, String((err as any)?.message)).toBe("ABORTED");
    const peers = await alivePeers();
    expect(peers.some((q) => q.id === myId)).toBe(false);
    expect(peers.filter((q) => q.name === "nr-held").map((q) => q.id)).toEqual([holder]);
  }, 30_000);
});
