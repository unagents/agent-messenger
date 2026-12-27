import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configFromEnv, startBroker, type BrokerHandle } from "../src/index.js";

const TOKEN = "test-token";
const BROKER = "broker";

const dirs: string[] = [];
const brokers: BrokerHandle[] = [];

interface Msg {
  id: number;
  from_id: string;
  from_name: string;
  text: string;
  mode: string;
}

async function boot(opts: Parameters<typeof startBroker>[0] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "messenger-receipt-"));
  dirs.push(dir);
  const b = await startBroker({ port: 0, bind: "127.0.0.1", token: TOKEN, id: "test-broker", stateFile: join(dir, "broker.json"), discovery: false, ...opts });
  brokers.push(b);
  const url = `http://127.0.0.1:${b.port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) });
    return res.json() as Promise<any>;
  };
  /** Poll `id` and append what arrived to `into`. */
  const drain = async (id: string, into: Msg[]) => {
    into.push(...((await post("/poll-messages", { id })).messages as Msg[]));
    return into;
  };
  return { post, drain };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(fn: () => Promise<boolean>, what: string, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error(`timeout waiting for: ${what}`);
    await sleep(20);
  }
}

const fromBroker = (list: Msg[]) => list.filter((m) => m.from_id === BROKER);

afterEach(async () => {
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("read receipt", () => {
  test("an unopened pull message: open requests up to the limit, then the sender is told once", async () => {
    const { post, drain } = await boot({ receiptIntervalMs: 60, receiptMaxReminders: 2 });
    const a = await post("/register", { pid: 1, hostname: "hostA", cwd: "/a", name: "alpha" });
    const b = await post("/register", { pid: 2, hostname: "hostB", cwd: "/b", name: "beta" });
    const sent = await post("/send-message", { from_id: b.id, from_name: "beta", to: "alpha", text: "please read" });
    expect(sent.ok).toBe(true);

    const gotA: Msg[] = [];
    const gotB: Msg[] = [];
    // alpha polls (the text reaches its client) but never acknowledges, i.e. never runs check_messages
    await until(async () => fromBroker(await drain(a.id, gotA)).length >= 2, "two open requests");
    const requests = fromBroker(gotA);
    expect(requests.map((m) => m.mode)).toEqual(["push", "push"]);
    expect(requests[0]!.text).toContain("開封依頼（1/2 回目）");
    expect(requests[0]!.text).toContain("from beta");
    expect(requests[1]!.text).toContain("開封依頼（2/2 回目）");

    await until(async () => (await drain(b.id, gotB)).length >= 1, "unopened report");
    expect(gotB[0]).toMatchObject({ from_id: BROKER, mode: "push" });
    expect(gotB[0]!.text).toContain("未開封");
    expect(gotB[0]!.text).toContain(`message_id ${sent.message_id}`);
    expect(gotB[0]!.text).toContain("alpha@hostA");
    expect(gotB[0]!.text).toContain("please read");

    // nothing follows the report, and the broker's own notices are not tracked themselves
    await sleep(300);
    expect(fromBroker(await drain(a.id, gotA))).toHaveLength(2);
    expect(await drain(b.id, gotB)).toHaveLength(1);
  });

  test("a message that was never polled is asked for as well", async () => {
    const { post, drain } = await boot({ receiptIntervalMs: 60, receiptMaxReminders: 1 });
    const a = await post("/register", { pid: 1, hostname: "hostA", cwd: "/a", name: "alpha" });
    const b = await post("/register", { pid: 2, hostname: "hostB", cwd: "/b", name: "beta" });
    await post("/send-message", { from_id: b.id, from_name: "beta", to: a.id, text: "x" });
    const gotB: Msg[] = [];
    await until(async () => (await drain(b.id, gotB)).length >= 1, "unopened report");
    expect(gotB[0]!.text).toContain("開封依頼を 1 回送っても");
    const gotA = await drain(a.id, []);
    expect(gotA.map((m) => m.mode)).toEqual(["pull", "push"]);
  });

  test("an acknowledged (opened) message stops the requests and nothing reaches the sender", async () => {
    const { post, drain } = await boot({ receiptIntervalMs: 200, receiptMaxReminders: 2 });
    const a = await post("/register", { pid: 1, hostname: "hostA", cwd: "/a", name: "alpha" });
    const b = await post("/register", { pid: 2, hostname: "hostB", cwd: "/b", name: "beta" });
    const sent = await post("/send-message", { from_id: b.id, from_name: "beta", to: "alpha", text: "hi" });
    const gotA: Msg[] = [];
    await until(async () => fromBroker(await drain(a.id, gotA)).length >= 1, "first open request");
    await post("/acknowledge-messages", { id: a.id, message_ids: [sent.message_id] });
    await sleep(700);
    expect(fromBroker(await drain(a.id, gotA))).toHaveLength(1);
    expect(await drain(b.id, [])).toEqual([]);
  });

  test("push and ping messages are not tracked; interval 0 turns the read receipt off", async () => {
    const on = await boot({ receiptIntervalMs: 40, receiptMaxReminders: 1 });
    const a = await on.post("/register", { pid: 1, hostname: "hostA", cwd: "/a", name: "alpha" });
    const b = await on.post("/register", { pid: 2, hostname: "hostB", cwd: "/b", name: "beta" });
    await on.post("/send-message", { from_id: b.id, to: "alpha", text: "p", mode: "push" });
    await on.post("/send-message", { from_id: b.id, to: "alpha", text: "s", mode: "ping" });
    await sleep(300);
    expect(fromBroker(await on.drain(a.id, []))).toEqual([]);
    expect(await on.drain(b.id, [])).toEqual([]);

    const off = await boot({ receiptIntervalMs: 0 });
    const c = await off.post("/register", { pid: 3, hostname: "hostC", cwd: "/c", name: "gamma" });
    const d = await off.post("/register", { pid: 4, hostname: "hostD", cwd: "/d", name: "delta" });
    await off.post("/send-message", { from_id: d.id, to: "gamma", text: "x" });
    await sleep(300);
    expect(fromBroker(await off.drain(c.id, []))).toEqual([]);
    expect(await off.drain(d.id, [])).toEqual([]);
  });

  test("environment: defaults 60000 ms / 5 times, overridable", () => {
    expect(configFromEnv({})).toMatchObject({ receiptIntervalMs: 60_000, receiptMaxReminders: 5 });
    expect(configFromEnv({ AGENT_MESSENGER_RECEIPT_INTERVAL_MS: "0", AGENT_MESSENGER_RECEIPT_MAX: "3" })).toMatchObject({ receiptIntervalMs: 0, receiptMaxReminders: 3 });
    expect(configFromEnv({ AGENT_MESSENGER_RECEIPT_INTERVAL_MS: "abc" })).toMatchObject({ receiptIntervalMs: 60_000 });
  });
});

describe("no destination", () => {
  test("send to a peer id that is gone: ok:false as before, plus a notice to the sender", async () => {
    const { post, drain } = await boot();
    const a = await post("/register", { pid: 1, hostname: "hostA", cwd: "/a", name: "alpha" });
    const b = await post("/register", { pid: 2, hostname: "hostB", cwd: "/b", name: "beta" });
    await post("/unregister", { id: a.id });
    const r = await post("/send-message", { from_id: b.id, from_name: "beta", to: a.id, text: "are you there" });
    expect(r).toEqual({ ok: false, error: `Peer "${a.id}" not found (no id or name matches)` });
    const gotB = await drain(b.id, []);
    expect(gotB).toHaveLength(1);
    expect(gotB[0]).toMatchObject({ from_id: BROKER, mode: "push" });
    expect(gotB[0]!.text).toContain(`宛先なし: "${a.id}"`);

    // a sender the broker does not know (the CLI) and a ping get no notice
    expect((await post("/send-message", { from_id: "cli", to: a.id, text: "x" })).ok).toBe(false);
    expect((await post("/send-message", { from_id: b.id, to: a.id, mode: "ping" })).ok).toBe(false);
    expect(await drain(b.id, [])).toEqual([]);
  });

  test("an unnamed recipient goes away with undelivered messages: one notice per sender with the message ids", async () => {
    const { post, drain } = await boot();
    const a = await post("/register", { pid: 1, hostname: "hostA", cwd: "/a" });
    const b = await post("/register", { pid: 2, hostname: "hostB", cwd: "/b", name: "beta" });
    const m1 = await post("/send-message", { from_id: b.id, to: a.id, text: "one" });
    const m2 = await post("/send-message", { from_id: b.id, to: a.id, text: "two" });
    await post("/unregister", { id: a.id });
    const gotB = await drain(b.id, []);
    expect(gotB).toHaveLength(1);
    expect(gotB[0]).toMatchObject({ from_id: BROKER, mode: "push" });
    expect(gotB[0]!.text).toContain(`宛先なし: ${a.id}@hostA`);
    expect(gotB[0]!.text).toContain(`2 件（message_id ${m1.message_id}, ${m2.message_id}）`);
  });

  test("a named recipient goes away: its messages are held for the name, so the sender gets no notice", async () => {
    const { post, drain } = await boot();
    const a = await post("/register", { pid: 1, hostname: "hostA", cwd: "/a", name: "alpha" });
    const b = await post("/register", { pid: 2, hostname: "hostB", cwd: "/b", name: "beta" });
    const m1 = await post("/send-message", { from_id: b.id, to: "alpha", text: "kept" });
    await post("/unregister", { id: a.id });
    expect(await drain(b.id, [])).toEqual([]);
    const again = await post("/register", { pid: 3, hostname: "hostA", cwd: "/a", name: "alpha" });
    const gotA = await drain(again.id, []);
    expect(gotA.map((m) => [m.id, m.text])).toEqual([[m1.message_id, "kept"]]);
  });

  test("a held message dropped over the limit: the sender gets one notice with the message id; the rest stays held", async () => {
    const { post, drain } = await boot({ heldMaxPerName: 1 });
    const a = await post("/register", { pid: 1, hostname: "hostA", cwd: "/a", name: "alpha" });
    const b = await post("/register", { pid: 2, hostname: "hostB", cwd: "/b", name: "beta" });
    const m1 = await post("/send-message", { from_id: b.id, to: "alpha", text: "old" });
    const m2 = await post("/send-message", { from_id: b.id, to: "alpha", text: "new" });
    await post("/unregister", { id: a.id });
    const gotB = await drain(b.id, []);
    expect(gotB).toHaveLength(1);
    expect(gotB[0]).toMatchObject({ from_id: BROKER, mode: "push" });
    expect(gotB[0]!.text).toContain("宛先なし: alpha 宛てに残していた");
    expect(gotB[0]!.text).toContain(`1 件（message_id ${m1.message_id}）`);
    const again = await post("/register", { pid: 3, hostname: "hostA", cwd: "/a", name: "alpha" });
    const gotA = await drain(again.id, []);
    expect(gotA.map((m) => [m.id, m.text])).toEqual([[m2.message_id, "new"]]);
  });
});
