/**
 * close({ handover: true }) on a mesh of two brokers (Issue #9; loopback, fixed members, discovery off, temp state):
 * the sender is on broker A, the holder and its successor are on broker B. What the sender sent before the stop,
 * during the gap (to the name and to the old id) and after the takeover arrives at the successor in the sent
 * order, once.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startBroker, type BrokerHandle } from "../../broker/src/index.js";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import { sleep } from "./helpers.js";

const TOKEN = "close-handover-mesh-token";
/** longer than the broker's FAST_TAKEOVER_MS (1.5 s) */
const GAP_MS = 2_000;
const MESH_INTERVAL_MS = 80;
let dir = "";
const brokers: BrokerHandle[] = [];
let portA = 0;
let portB = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const p = typeof a === "object" && a ? a.port : 0;
      s.close(() => resolve(p));
    });
  });
}

async function post<T = any>(port: number, path: string, body: unknown): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return (await r.json()) as T;
}

async function until(pred: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(50);
  }
  return await pred();
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "am-close-handover-mesh-"));
  portA = await freePort();
  portB = await freePort();
  const members = [`http://127.0.0.1:${portA}`, `http://127.0.0.1:${portB}`];
  for (const [id, port] of [["chm-a", portA], ["chm-b", portB]] as const) {
    brokers.push(
      await startBroker({
        port,
        bind: "127.0.0.1",
        token: TOKEN,
        id,
        stateFile: join(dir, `${id}.json`),
        discovery: false,
        mesh: true,
        meshIntervalMs: MESH_INTERVAL_MS,
        meshBrokers: members,
      })
    );
  }
}, 30_000);

afterAll(async () => {
  while (brokers.length) await brokers.pop()!.close();
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

function makeClient(name: string, n: string) {
  const cfg = loadConfig({
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(portB),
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
  });
  client.peer.hostname = `h-${n}`;
  return client;
}

async function peersOn(port: number): Promise<{ id: string; name: string }[]> {
  const r = await post<any>(port, "/list-peers", { scope: "all" });
  return Array.isArray(r) ? r : (r.peers ?? []);
}

/** the sender is a peer of broker A: it sends through A only */
async function sendViaA(from: string, to: string, text: string): Promise<void> {
  const r = await post<{ ok?: boolean; error?: string }>(portA, "/send-message", { from_id: from, from_name: "chm-from", to, text, mode: "pull" });
  expect(r.ok, `${text}: ${String(r.error)}`).toBe(true);
}

/** read (and ack) until `n` texts came or the time is over; the mesh delivers a little after the send */
async function collect(client: ReturnType<typeof makeClient>, n: number, ms: number): Promise<string[]> {
  const out: string[] = [];
  const end = Date.now() + ms;
  while (out.length < n && Date.now() < end) {
    for (const m of await client.checkMessages()) out.push(m.text);
    if (out.length < n) await sleep(100);
  }
  return out;
}

describe("close() with handover on a mesh", () => {
  it("a sender on the other broker: before, gap by name, gap by old id and after arrive at the successor in order, once", async () => {
    const reg = await post<{ id: string }>(portA, "/register", { pid: 999_601, hostname: "other-host", cwd: "/", git_root: null, tty: null, name: "chm-from", summary: "" });
    const from = reg.id;
    const a = makeClient("chm-take", "a");
    await a.connect();
    const idA = a.peer.id as string;
    expect(await until(() => a.streamState().state === "streaming", 5000)).toBe(true);
    // the holder (on B) is known at A
    expect(await until(async () => (await peersOn(portA)).some((p) => p.id === idA), 5000)).toBe(true);

    await sendViaA(from, "chm-take", "before");
    await a.close(undefined, { handover: true });
    // the registration stays on B and stays visible at A
    expect((await peersOn(portB)).filter((p) => p.name === "chm-take").map((p) => p.id)).toEqual([idA]);
    await sendViaA(from, "chm-take", "gap by name");
    await sendViaA(from, idA, "gap by old id");
    await sleep(GAP_MS);
    expect((await peersOn(portA)).filter((p) => p.name === "chm-take").map((p) => p.id)).toEqual([idA]);

    const b = makeClient("chm-take", "b");
    try {
      await b.connect();
      expect(b.peer.id).toBe(idA);
      expect(await collect(b, 3, 10_000)).toEqual(["before", "gap by name", "gap by old id"]);
      await sendViaA(from, "chm-take", "after by name");
      await sendViaA(from, idA, "after by old id");
      expect(await collect(b, 2, 10_000)).toEqual(["after by name", "after by old id"]);
      // nothing is delivered a second time by a later mesh sync
      await sleep(MESH_INTERVAL_MS * 10);
      expect(await b.checkMessages()).toEqual([]);
      // one registration of the name on both brokers
      expect((await peersOn(portA)).filter((p) => p.name === "chm-take").map((p) => p.id)).toEqual([idA]);
      expect((await peersOn(portB)).filter((p) => p.name === "chm-take").map((p) => p.id)).toEqual([idA]);
    } finally {
      await b.close();
    }
  }, 90_000);
});
