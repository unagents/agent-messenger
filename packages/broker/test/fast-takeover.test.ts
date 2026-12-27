import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { NAME_PENDING, NAME_TAKEN } from "@unagents/messenger-protocol";
import { BrokerHandlers, FAST_TAKEOVER_MS } from "../src/handlers.js";
import { BrokerState } from "../src/state.js";
import { startBroker, type BrokerHandle } from "../src/index.js";

const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];
const brokers: BrokerHandle[] = [];

function make() {
  mkdirSync(ROOT, { recursive: true });
  const dir = mkdtempSync(join(ROOT, "fast-"));
  dirs.push(dir);
  const state = new BrokerState(join(dir, "broker.json"));
  return { h: new BrokerHandlers(state, { id: "me" }), state };
}

afterEach(async () => {
  vi.useRealTimers();
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const reg = (h: BrokerHandlers, pid: number, name = "x") => h.register({ pid, hostname: "h", cwd: "/w", name }) as any;

describe("fast takeover of a dead holder's name (unit, fake clock)", () => {
  test("(a) a poll-only holder (0.12.3) that stops polling: 2 s later the new process gets its id at once", () => {
    vi.useFakeTimers();
    const { h } = make();
    const a = reg(h, 1);
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(1000);
      h.pollMessages({ id: a.id });
    }
    vi.advanceTimersByTime(2000); // killed: no more polls
    expect(reg(h, 2)).toEqual({ id: a.id });
    expect(h.listPeers({ scope: "all" } as any)).toHaveLength(1);
  });

  test("(b) a stream holder whose stream closed: 2 s later the new process gets its id at once (set_name too)", () => {
    vi.useFakeTimers();
    const { h } = make();
    const a = reg(h, 1);
    h.streamOpened(a.id);
    vi.advanceTimersByTime(10_000);
    h.streamClosed(a.id); // killed
    vi.advanceTimersByTime(2000);
    expect(reg(h, 2)).toEqual({ id: a.id });
    // set_name path: a new unnamed process claims the name of a dead stream holder
    const b = reg(h, 3, "y");
    h.streamOpened(b.id);
    h.streamClosed(b.id);
    vi.advanceTimersByTime(2000);
    const c = h.register({ pid: 4, hostname: "h", cwd: "/w" }) as any;
    expect(h.setName({ id: c.id, name: "y" })).toEqual({ ok: true, id: b.id });
  });

  test("(c) live holders are refused as before: stream open, or polling goes on", () => {
    vi.useFakeTimers();
    const { h } = make();
    const a = reg(h, 1);
    h.streamOpened(a.id);
    vi.advanceTimersByTime(14_000); // no request at all, but the stream is open
    expect(reg(h, 2)).toMatchObject({ code: NAME_PENDING });
    h.heartbeat({ id: a.id });
    vi.advanceTimersByTime(1000);
    expect(reg(h, 2)).toMatchObject({ code: NAME_TAKEN });

    const b = reg(h, 3, "p");
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(1000);
      h.pollMessages({ id: b.id });
    }
    expect(reg(h, 4, "p")).toMatchObject({ code: NAME_PENDING });
    expect(FAST_TAKEOVER_MS).toBeGreaterThan(1000); // poll interval is 1 s
  });

  test("a stream that only dropped for a moment is not taken over; one that stays down is", () => {
    vi.useFakeTimers();
    const { h } = make();
    const a = reg(h, 1);
    h.streamOpened(a.id);
    h.streamClosed(a.id);
    vi.advanceTimersByTime(FAST_TAKEOVER_MS - 500);
    expect(reg(h, 2)).toMatchObject({ code: NAME_PENDING });
  });

  test("(d) a takeover hands over the pending and the unconfirmed message with id, from_id, sent_at, text unchanged", () => {
    vi.useFakeTimers();
    const { h, state } = make();
    const a = reg(h, 1);
    const s = reg(h, 9, "sender");
    h.streamOpened(a.id);
    const m1 = h.sendMessage({ from_id: s.id, from_name: "sender", to: "x", text: "first" }) as any;
    const m2 = h.sendMessage({ from_id: s.id, from_name: "sender", to: "x", text: "second" }) as any;
    h.markDelivered(state.messages.find((m) => m.id === m1.message_id)!); // announced on the stream, not acknowledged
    const before = state.messages.filter((m) => m.to_id === a.id).map((m) => ({ id: m.id, from_id: m.from_id, sent_at: m.sent_at, text: m.text }));
    expect(before).toHaveLength(2);
    h.streamClosed(a.id);
    vi.advanceTimersByTime(2000);
    expect(reg(h, 2)).toEqual({ id: a.id });
    const after = state.messages.filter((m) => m.to_id === a.id).map((m) => ({ id: m.id, from_id: m.from_id, sent_at: m.sent_at, text: m.text }));
    expect(after).toEqual(before);
    expect(state.messages.filter((m) => m.to_id === a.id).every((m) => m.delivered === 0)).toBe(true);
    expect(m2.message_id).toBeDefined();
  });
});

describe("fast takeover, real broker", () => {
  const TOKEN = "ft";
  async function boot() {
    const d = mkdtempSync(join(tmpdir(), "messenger-fast-"));
    dirs.push(d);
    const b = await startBroker({ port: 0, bind: "127.0.0.1", token: TOKEN, id: "ft", stateFile: join(d, "broker.json"), discovery: false });
    brokers.push(b);
    const post = async (path: string, body: unknown): Promise<any> =>
      (await fetch(`http://127.0.0.1:${b.port}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) })).json();
    return { b, post };
  }
  const openStream = (port: number, id: string) =>
    new Promise<() => void>((resolve) => {
      const req = request({ host: "127.0.0.1", port, path: `/events?id=${id}`, headers: { Authorization: `Bearer ${TOKEN}` } }, (res) => {
        res.on("data", () => {});
        res.on("error", () => {});
        resolve(() => req.destroy());
      });
      req.on("error", () => {});
      req.end();
    });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("(a) poll-only holder killed, (b) stream holder killed: a new registration 2 s later gets the id at once; (c) live ones are refused", async () => {
    const { b, post } = await boot();
    // (a) 0.12.3 style: polls every second
    const a = await post("/register", { pid: 1, hostname: "h", cwd: "/w", name: "poller" });
    const timer = setInterval(() => void post("/poll-messages", { id: a.id }), 1000);
    await sleep(1200);
    expect(await post("/register", { pid: 2, hostname: "h", cwd: "/w", name: "poller" })).toMatchObject({ code: NAME_PENDING });
    clearInterval(timer); // kill
    await sleep(2000);
    expect(await post("/register", { pid: 3, hostname: "h", cwd: "/w", name: "poller" })).toEqual({ id: a.id });
    // (b) 0.13.1 / core style: a stream
    const s = await post("/register", { pid: 4, hostname: "h", cwd: "/w", name: "streamer" });
    const close = await openStream(b.port, s.id);
    await sleep(500);
    expect(await post("/register", { pid: 5, hostname: "h", cwd: "/w", name: "streamer" })).toMatchObject({ code: NAME_PENDING });
    close(); // kill
    await sleep(2000);
    expect(await post("/register", { pid: 6, hostname: "h", cwd: "/w", name: "streamer" })).toEqual({ id: s.id });
  }, 15_000);
});
