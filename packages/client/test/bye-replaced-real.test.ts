/**
 * bye(replaced) with a real broker (design 形80, OS-picked port, discovery off, temp state): the stream closes
 * quietly and reconnects after the next registration check with the (new) id; a process whose name was inherited
 * does not get the new holder's pushes and ends in failed (state failed, NAME_TAKEN), not in resolving.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { StreamState } from "@unagents/messenger-protocol";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import type { CodedError } from "../../core/src/peer.js";
import { baseEnv, sleep, startBrokerPort } from "./helpers.js";

const TOKEN = "bye-replaced-real-token";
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
  dir = mkdtempSync(join(tmpdir(), "am-bye-real-"));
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
  // a holder silent past the NAME_PENDING wait (a stalled process): set directly, the env value is capped at 15 s (形87)
  cfg.heartbeatIntervalMs = heartbeatMs;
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

it("(a) unregistered by someone else: bye(replaced) → the heartbeat re-registers → /events with the new id, pushes arrive", async () => {
  const { client, rec } = makeClient("bre-a", 300, "a");
  try {
    await client.connect();
    expect(await until(() => client.streamState().state === "streaming", 5000)).toBe(true);
    const oldId = client.peer.id;
    await post("/unregister", { id: oldId });
    expect(await until(() => client.peer.id !== oldId && client.streamState().state === "streaming", 8000)).toBe(true);
    const from = await sender("bre-a-from", 999_301);
    await pushTo(from, "bre-a-from", "bre-a", "after re-register");
    expect(await until(() => rec.events.length > 0, 5000)).toBe(true);
    expect(rec.failed).toEqual([]);
  } finally {
    await client.close();
  }
}, 30_000);

it("(b) a /register with the same pid@hostname removes our id: the stream comes back with the re-registered id, pushes arrive", async () => {
  const { client, rec } = makeClient("bre-b", 300, "b");
  try {
    await client.connect();
    expect(await until(() => client.streamState().state === "streaming", 5000)).toBe(true);
    const oldId = client.peer.id;
    // same pid@hostname as this process: the broker removes our registration (bye(replaced) to our stream)
    const imp = await post<{ id: string }>("/register", { pid: process.pid, hostname: client.peer.hostname, cwd: "/", git_root: null, tty: null, name: "bre-b-imp", summary: "" });
    expect(imp.id).not.toBe(oldId);
    expect(await until(() => client.peer.id !== oldId && client.streamState().state === "streaming", 8000)).toBe(true);
    const from = await sender("bre-b-from", 999_302);
    await pushTo(from, "bre-b-from", "bre-b", "after same pid");
    expect(await until(() => rec.events.length > 0, 5000)).toBe(true);
    expect(rec.failed).toEqual([]);
  } finally {
    await client.close();
  }
}, 30_000);

it("(c) name inherited: the previous process gets no push for the new holder and ends in failed (NAME_TAKEN), not resolving", async () => {
  // heartbeat longer than the NAME_PENDING wait (20 s): the holder stays silent, so the takeover happens; the next
  // heartbeat tick (after the bye) registers again and waits NAME_PENDING once more
  const { client, rec } = makeClient("bre-c", 22_000, "c");
  let hb: ReturnType<typeof setInterval> | null = null;
  try {
    await client.connect();
    expect(await until(() => client.streamState().state === "streaming", 5000)).toBe(true);
    const oldId = client.peer.id;
    const req = { pid: 999_303, hostname: "other-host", cwd: "/", git_root: null, tty: null, name: "bre-c", summary: "" };
    const first = await post<{ ok?: boolean; code?: string; retry_after_ms?: number }>("/register", req);
    expect(first.code).toBe("NAME_PENDING");
    await sleep((first.retry_after_ms ?? 20_000) + 200);
    const heir = await post<{ id: string }>("/register", req);
    expect(heir.id).toBe(oldId); // the takeover: the heir continues with the previous id (design 00 chapter 7)
    // design 形82: the previous process's pid@hostname no longer matches the registration of that id
    const hbOld = await post<{ ok: boolean; error?: string }>("/heartbeat", { id: oldId, pid: process.pid, hostname: client.peer.hostname });
    expect(hbOld).toEqual({ ok: false, error: "unknown peer (re-register)" });
    const evOld = await fetch(`http://127.0.0.1:${port}/events?id=${oldId}&pid=${process.pid}&hostname=${encodeURIComponent(client.peer.hostname)}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(evOld.status).toBe(404);
    await evOld.body?.cancel();
    // the new holder is alive: it heartbeats, so the old process's re-registration ends in NAME_TAKEN
    hb = setInterval(() => void post("/heartbeat", { id: heir.id }).catch(() => {}), 500);
    // the old process's stream was closed by bye(replaced) (quietly, no reconnect)
    expect(await until(() => client.streamState().state === "resolving", 5000)).toBe(true);
    const from = await sender("bre-c-from", 999_304);
    await pushTo(from, "bre-c-from", "bre-c", "for the heir");
    await sleep(500);
    expect(rec.events).toEqual([]);
    // the next registration check (the heartbeat tick registers again → NAME_PENDING → NAME_TAKEN) decides it
    expect(await until(() => rec.failed.length > 0, 30_000)).toBe(true);
    expect(rec.failed[0].code).toBe("NAME_TAKEN");
    expect(rec.events).toEqual([]);
    expect(rec.states.filter((s) => s === "streaming").length).toBe(1);
  } finally {
    if (hb) clearInterval(hb);
    await client.close();
  }
}, 90_000);

it("(d) name inherited through set_name: the previous process's stream closes (bye(replaced)) and only the heir gets the push", async () => {
  const old = makeClient("bre-d", 25_000, "d-old"); // silent during the NAME_PENDING wait
  const heir = makeClient("bre-d-heir", 25_000, "d-heir");
  try {
    await old.client.connect();
    await heir.client.connect();
    expect(await until(() => old.client.streamState().state === "streaming" && heir.client.streamState().state === "streaming", 5000)).toBe(true);
    const oldId = old.client.peer.id;
    await heir.client.setName("bre-d"); // NAME_PENDING → wait → takeover
    expect(heir.client.peer.id).toBe(oldId);
    expect(await until(() => old.client.streamState().state === "resolving", 5000)).toBe(true);
    expect(await until(() => heir.client.streamState().state === "streaming", 5000)).toBe(true);
    const from = await sender("bre-d-from", 999_305);
    await pushTo(from, "bre-d-from", "bre-d", "for the heir");
    expect(await until(() => heir.rec.events.length > 0, 5000)).toBe(true);
    expect(old.rec.events).toEqual([]);
  } finally {
    await heir.client.close();
    await old.client.close();
  }
}, 60_000);
