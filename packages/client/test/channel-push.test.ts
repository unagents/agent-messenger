/**
 * channel-push end to end: library clients (child processes, test/fixtures/push-peer.mjs) against the real
 * broker. Isolation like library.test.ts: 127.0.0.1, ports from 17960-17969, discovery off, temp state dir.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseEnv, sleep, startBroker } from "./helpers.js";

const TOKEN = "push-test-token";
const PORTS = [17960, 17961, 17962, 17963, 17964, 17965, 17966, 17967, 17968, 17969];
const FIXTURE = fileURLToPath(new URL("./fixtures/push-peer.mjs", import.meta.url));
const WORK = fileURLToPath(new URL("../.test-work/", import.meta.url));

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createNetServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

async function freePorts(n: number): Promise<number[]> {
  const out: number[] = [];
  for (const p of PORTS) {
    if (out.length === n) break;
    if (await canListen(p)) out.push(p);
  }
  if (out.length < n) throw new Error("no free port in 17960-17969");
  return out;
}

/** Measured latencies: appended to `$CHANNEL_PUSH_METRICS` when set (the test log is quiet otherwise). */
function metric(s: string) {
  if (process.env.CHANNEL_PUSH_METRICS) appendFileSync(process.env.CHANNEL_PUSH_METRICS, `${s}\n`);
}

type Line ={ type: string; t: number; [k: string]: unknown };

interface Peer {
  proc: ChildProcess;
  lines: Line[];
  send(to: string, text: string): void;
  wait(pred: (l: Line) => boolean, ms?: number): Promise<Line>;
}

function startPeer(env: Record<string, string | undefined>): Peer {
  const proc = spawn(process.execPath, [FIXTURE], { env, stdio: ["pipe", "pipe", "ignore"] });
  const lines: Line[] = [];
  let rest = "";
  proc.stdout!.on("data", (d: Buffer) => {
    rest += d.toString();
    const parts = rest.split("\n");
    rest = parts.pop()!;
    for (const p of parts) if (p.trim()) lines.push(JSON.parse(p));
  });
  return {
    proc,
    lines,
    send: (to, text) => proc.stdin!.write(JSON.stringify({ op: "send", to, text }) + "\n"),
    async wait(pred, ms = 10_000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const l = lines.find(pred);
        if (l) return l;
        await sleep(20);
      }
      throw new Error(`timeout; lines=${JSON.stringify(lines)}`);
    },
  };
}

async function stopPeer(p: Peer | null) {
  if (!p || p.proc.exitCode !== null || p.proc.signalCode !== null) return;
  const done = new Promise((r) => p.proc.once("exit", r));
  p.proc.kill("SIGTERM");
  await Promise.race([done, sleep(3000)]);
  if (p.proc.exitCode === null) p.proc.kill("SIGKILL");
}

async function post(port: number, path: string, body: unknown) {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return r.json();
}

let dir = "";
let port = 0;
let fakePort = 0;
let broker: ChildProcess | null = null;
const peers: Peer[] = [];

function clientEnv(p: number, name: string) {
  return {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(p),
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
    AGENT_MESSENGER_NAME: name,
  };
}

function brokerEnv() {
  return {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_PORT: String(port),
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_STATE: join(dir, "broker.json"),
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
  };
}

function peer(name: string, p = port): Peer {
  const x = startPeer(clientEnv(p, name));
  peers.push(x);
  return x;
}

async function stopBroker() {
  if (!broker) return;
  const b = broker;
  broker = null;
  const done = new Promise((r) => b.once("exit", r));
  b.kill("SIGTERM");
  await Promise.race([done, sleep(3000)]);
}

beforeAll(async () => {
  [port, fakePort] = await freePorts(2);
  mkdirSync(WORK, { recursive: true });
  dir = mkdtempSync(join(WORK, "push-"));
  broker = await startBroker(brokerEnv());
}, 15_000);

afterAll(async () => {
  for (const p of peers) await stopPeer(p);
  await stopBroker();
  rmSync(dir, { recursive: true, force: true });
}, 20_000);

describe("channel-push end to end (real broker)", () => {
  it("a: A -> B arrives on B's onMessage in under 1 s", async () => {
    const a = peer("cp-a");
    const b = peer("cp-b");
    await a.wait((l) => l.type === "ready");
    await b.wait((l) => l.type === "ready");
    await b.wait((l) => l.type === "state" && l.state === "streaming");
    const t0 = Date.now();
    a.send("cp-b", "hello-a");
    let got: Line;
    try {
      got = await b.wait((l) => l.type === "msg" && l.text === "hello-a", 5000);
    } catch (e) {
      const listed = await post(port, "/list-peers", { scope: "all", cwd: "/" });
      const bufs = [];
      for (const l of listed as Array<{ id: string }>) bufs.push([l.id, await post(port, "/get-buffered-messages", { id: l.id })]);
      throw new Error(`DIAG a=${JSON.stringify(a.lines)} peers=${JSON.stringify(listed)} bufs=${JSON.stringify(bufs)} ${String(e).slice(0, 2000)}`);
    }
    const ms = got.t - t0;
    metric(`a: delivered in ${ms} ms`);
    expect(ms).toBeLessThan(1000);
    // acked: nothing is left buffered at the broker
    const id = (b.lines.find((l) => l.type === "ready")!.id as string);
    const buf = (await post(port, "/get-buffered-messages", { id })) as { messages: unknown[] };
    expect(buf.messages).toHaveLength(0);
  }, 20_000);

  it("b/c: killing B tells the waiting A at once (disconnected); B reconnects with the same id and gets what arrived meanwhile", async () => {
    const a = peers[0];
    const b = peers[1];
    const aId = a.lines.find((l) => l.type === "ready")!.id as string;
    const bId = b.lines.find((l) => l.type === "ready")!.id as string;
    expect((await post(port, "/watch", { id: aId, target: bId })) as { ok: boolean }).toMatchObject({ ok: true });
    const t0 = Date.now();
    b.proc.kill("SIGKILL");
    const down = await a.wait((l) => l.type === "msg" && l.mode === "peer_down", 5000);
    const ms = down.t - t0;
    metric(`b: peer_down in ${ms} ms`);
    expect(ms).toBeLessThan(1000);
    expect(String(down.text)).toContain("disconnected");

    // c: a message sent while B is away waits for it; an /events reopened for the same id brings B online again
    a.send(bId, "while-away");
    await a.wait((l) => l.type === "sent");
    const res = await fetch(`http://127.0.0.1:${port}/events?id=${encodeURIComponent(bId)}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const end = Date.now() + 5000;
    while (!text.includes("while-away") && !/"type":"message"/.test(text) && Date.now() < end) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
    expect(text).toMatch(/"type":"message"/);
    const listed = (await post(port, "/list-peers", { scope: "all", cwd: "/" })) as Array<{ id: string }>;
    expect(listed.some((p) => p.id === bId)).toBe(true);
    const buf = (await post(port, "/get-buffered-messages", { id: bId })) as { messages: Array<{ text: string }> };
    expect(buf.messages.map((m) => m.text)).toContain("while-away");
    await reader.cancel();
  }, 20_000);

  it("d: the broker restarts; the client reconnects and keeps receiving", async () => {
    const a = peers[0];
    const c = peer("cp-c");
    await c.wait((l) => l.type === "state" && l.state === "streaming");
    await stopBroker();
    await c.wait((l) => l.type === "state" && l.state === "backoff", 5000);
    // counted before the start: the client may be streaming again before startBroker() returns
    const reopened = c.lines.length;
    broker = await startBroker(brokerEnv());
    await c.wait((l) => l.type === "state" && l.state === "streaming" && c.lines.indexOf(l) >= reopened, 15_000);
    await sleep(300);
    const aFrom = a.lines.length;
    a.send("cp-c", "after-restart");
    try {
      await c.wait((l) => l.type === "msg" && l.text === "after-restart", 15_000);
    } catch (e) {
      const listed = await post(port, "/list-peers", { scope: "all", cwd: "/" });
      const cIds = c.lines.filter((l) => l.type === "ready").map((l) => l.id);
      const bufs = [];
      for (const l of listed as Array<{ id: string }>) bufs.push([l.id, await post(port, "/get-buffered-messages", { id: l.id })]);
      throw new Error(`DIAG a=${JSON.stringify(a.lines.slice(aFrom))} c=${JSON.stringify(c.lines)} cIds=${JSON.stringify(cIds)} peers=${JSON.stringify(listed)} bufs=${JSON.stringify(bufs)} ${String(e).slice(0, 50)}`);
    }
  }, 40_000);

  it("e: an old client (no /events, /poll-messages only) still works", async () => {
    const reg = (await post(port, "/register", {
      pid: 999_001,
      hostname: "old-client-host",
      cwd: "/",
      git_root: null,
      tty: null,
      name: "cp-old",
      summary: "",
    })) as { id: string };
    expect(reg.id).toBeTruthy();
    peers[0].send("cp-old", "to-old");
    await peers[0].wait((l) => l.type === "sent" && l.to_name === "cp-old");
    const polled = (await post(port, "/poll-messages", { id: reg.id })) as { messages: Array<{ id: number; text: string }> };
    expect(polled.messages.map((m) => m.text)).toContain("to-old");
    const ids = polled.messages.map((m) => m.id);
    await post(port, "/acknowledge-messages", { id: reg.id, message_ids: ids });
    const again = (await post(port, "/get-buffered-messages", { id: reg.id })) as { messages: unknown[] };
    expect(again.messages).toHaveLength(0);
  }, 20_000);

  it("f: a broker without events in features puts the client in BROKER_TOO_OLD (no polling fallback)", async () => {
    let polls = 0;
    const fake = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/health")) {
        res.end(JSON.stringify({ status: "ok", version: "0.11.0", id: "fake", features: [] }));
        return;
      }
      if (req.url?.startsWith("/poll-messages")) polls++;
      if (req.url?.startsWith("/register")) {
        res.end(JSON.stringify({ id: "fake-peer" }));
        return;
      }
      if (req.url?.startsWith("/events")) {
        res.statusCode = 404;
        res.end("{}");
        return;
      }
      res.end(JSON.stringify({ ok: true, messages: [] }));
    });
    await new Promise<void>((r) => fake.listen(fakePort, "127.0.0.1", () => r()));
    try {
      const o = peer("cp-old-broker", fakePort);
      const st = await o.wait((l) => l.type === "state" && l.state === "old_broker", 10_000);
      expect(st.code).toBe("BROKER_TOO_OLD");
      await sleep(1500);
      expect(polls).toBe(0);
      await stopPeer(o);
    } finally {
      fake.closeAllConnections();
      await new Promise((r) => fake.close(r));
    }
  }, 20_000);
});
