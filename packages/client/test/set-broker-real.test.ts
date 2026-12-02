/**
 * set_broker between two real brokers (OS-picked ports, discovery off, temp state): an unread message of the
 * old broker is carried over and still gets its unread notice next to a new message of the new broker.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import { baseEnv, sleep, startBrokerPort } from "./helpers.js";

const TOKEN = "setbroker-real-token";
let dir = "";
const procs: ChildProcess[] = [];
const ports: number[] = [];

async function post<T = any>(port: number, path: string, body: unknown): Promise<T> {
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
  dir = mkdtempSync(join(tmpdir(), "am-setbroker-real-"));
  for (const n of [1, 2]) {
    const { proc, port } = await startBrokerPort({
      ...baseEnv(),
      HOME: dir,
      AGENT_MESSENGER_PORT: "0",
      AGENT_MESSENGER_BIND: "127.0.0.1",
      AGENT_MESSENGER_TOKEN: TOKEN,
      AGENT_MESSENGER_STATE: join(dir, `broker-${n}.json`),
      AGENT_MESSENGER_DISCOVERY: "off",
      AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
    });
    procs.push(proc);
    ports.push(port);
  }
}, 30_000);

afterAll(async () => {
  for (const p of procs) {
    const done = new Promise((r) => p.once("exit", r));
    p.kill("SIGTERM");
    await Promise.race([done, sleep(3000)]);
  }
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

it("set_broker between two real brokers: the carried message and a new one both get an unread notice", async () => {
  const [p1, p2] = ports;
  const notices: { latest: string; count: number }[] = [];
  const notifier = {
    unread: async (latest: { text: string }, count: number) => (notices.push({ latest: latest.text, count }), true),
    ping: async () => {},
    push: async () => false,
  };
  const cfg = loadConfig({
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(p1),
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_CONFIG: join(dir, "c.json"),
    AGENT_MESSENGER_CLIENT_STATE: join(dir, "s.json"),
  });
  const client = createMessengerClient({ config: cfg, log: () => {}, name: "sbr-alice", notifier });
  try {
    await client.connect();
    const s1 = await post<{ id: string }>(p1, "/register", { pid: 999_101, hostname: "h", cwd: "/", git_root: null, tty: null, name: "sbr-s1", summary: "" });
    await post(p1, "/send-message", { from_id: s1.id, from_name: "sbr-s1", to: "sbr-alice", text: "left on 1" });
    expect(await until(() => notices.some((n) => n.latest === "left on 1"), 5000)).toBe(true);

    await client.setBroker(`http://127.0.0.1:${p2}`);
    const s2 = await post<{ id: string }>(p2, "/register", { pid: 999_102, hostname: "h", cwd: "/", git_root: null, tty: null, name: "sbr-s2", summary: "" });
    await sleep(300); // let the new stream say hello
    await post(p2, "/send-message", { from_id: s2.id, from_name: "sbr-s2", to: "sbr-alice", text: "arrived on 2" });
    const ok = await until(() => notices.some((n) => n.latest === "arrived on 2"), 5000);
    expect(ok, `notices=${JSON.stringify(notices)}`).toBe(true);
    expect(notices.at(-1)).toEqual({ latest: "arrived on 2", count: 2 });
    const read = await client.checkMessages();
    expect(read.map((m) => m.text)).toEqual(["left on 1", "arrived on 2"]);
  } finally {
    await client.close();
  }
}, 30_000);
