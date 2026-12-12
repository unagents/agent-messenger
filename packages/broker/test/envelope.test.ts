import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FEATURE_ENVELOPE, INVALID_ENVELOPE } from "@unagents/messenger-protocol";
import { configFromEnv, resolveConfig } from "../src/config.js";
import { BrokerHandlers } from "../src/handlers.js";
import { relayUndelivered } from "../src/relay.js";
import { BrokerState } from "../src/state.js";
import { startBroker, type BrokerHandle } from "../src/index.js";
import { checkEnvelope } from "../src/protocol.js";

const TOKEN = "test-token";
// state files live next to the package (not the system temp dir)
const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];
const brokers: BrokerHandle[] = [];

async function boot() {
  mkdirSync(ROOT, { recursive: true });
  const dir = mkdtempSync(join(ROOT, "envelope-"));
  dirs.push(dir);
  const stateFile = join(dir, "broker.json");
  const b = await startBroker({ port: 0, bind: "127.0.0.1", token: TOKEN, id: "test-broker", stateFile, discovery: false });
  brokers.push(b);
  const url = `http://127.0.0.1:${b.port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  const a = (await post("/register", { pid: 1, hostname: "h", cwd: "/a", name: "alpha" })).json;
  return { b, url, post, a, stateFile };
}

afterEach(async () => {
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const call = { v: 1, kind: "call", id: "c1", protocol: "demo", version: "1.0.0", tool: "do_it" };

describe("checkEnvelope (design 5.18)", () => {
  test("accepts a good envelope and drops unknown keys", () => {
    const r = checkEnvelope({ ...call, extra: 1 });
    expect(r).toEqual({ ok: true, envelope: call });
  });

  test.each([
    ["not an object", "x"],
    ["array", []],
    ["v", { ...call, v: 2 }],
    ["kind", { ...call, kind: "nope" }],
    ["id", { ...call, id: "a.b" }],
    ["reply_to", { ...call, reply_to: "" }],
    ["protocol", { ...call, protocol: "Bad" }],
    ["version", { ...call, version: "x".repeat(129) }],
    ["tool", { ...call, tool: "a b" }],
    ["error", { ...call, error: false }],
    ["call without tool", { v: 1, kind: "call", id: "c1", protocol: "demo" }],
    ["call_result without reply_to", { v: 1, kind: "call_result", id: "r1", protocol: "demo", tool: "t" }],
    ["list_result without reply_to", { v: 1, kind: "list_result", id: "r1", protocol: "demo" }],
  ])("refuses: %s", (_why, env) => {
    const r = checkEnvelope(env);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.startsWith(INVALID_ENVELOPE)).toBe(true);
  });

  test("list, event and an error call_result pass", () => {
    expect(checkEnvelope({ v: 1, kind: "list", id: "l1", protocol: "demo" }).ok).toBe(true);
    expect(checkEnvelope({ v: 1, kind: "event", id: "e1", protocol: "demo" }).ok).toBe(true);
    expect(checkEnvelope({ v: 1, kind: "call_result", id: "r1", reply_to: "c1", protocol: "demo", tool: "t", error: true }).ok).toBe(true);
  });
});

describe("broker carries the envelope", () => {
  test("/health has features envelope", async () => {
    const { url } = await boot();
    const h = (await (await fetch(`${url}/health`)).json()) as any;
    expect(h.features).toContain(FEATURE_ENVELOPE);
  });

  test("/send-message stores it; /poll-messages and broker.json return it", async () => {
    const { b, post, a, stateFile } = await boot();
    const r = await post("/send-message", { to: "alpha", text: "hi", envelope: { ...call, junk: true } });
    expect(r.json.ok).toBe(true);
    const polled = (await post("/poll-messages", { id: a.id })).json.messages;
    expect(polled[0].envelope).toEqual(call);
    await b.close();
    brokers.length = 0;
    const saved = JSON.parse(readFileSync(stateFile, "utf8"));
    expect(saved.messages[0].envelope).toEqual(call);
  });

  test("a bad envelope is refused with INVALID_ENVELOPE and nothing is queued", async () => {
    const { post, a } = await boot();
    const r = await post("/send-message", { to: "alpha", text: "hi", envelope: { ...call, v: 9 } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: false, code: INVALID_ENVELOPE });
    expect((await post("/poll-messages", { id: a.id })).json.messages).toEqual([]);
  });

  test("an envelope with mode push is refused", async () => {
    const { post, a } = await boot();
    const r = await post("/send-message", { to: "alpha", text: "hi", mode: "push", envelope: call });
    expect(r.json).toMatchObject({ ok: false, code: INVALID_ENVELOPE });
    expect((await post("/poll-messages", { id: a.id })).json.messages).toEqual([]);
  });

  test("/relay-messages keeps a good envelope and drops a bad one", async () => {
    const { post, a } = await boot();
    const base = { from_id: "x", from_name: "x", to_name: "alpha", text: "t", sent_at: new Date().toISOString() };
    await post("/relay-messages", { messages: [{ ...base, envelope: call }, { ...base, envelope: { ...call, kind: "bad" } }] });
    const polled = (await post("/poll-messages", { id: a.id })).json.messages;
    expect(polled).toHaveLength(2);
    expect(polled[0].envelope).toEqual(call);
    expect(polled[1].envelope).toBeUndefined();
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

describe("mesh carries the envelope", () => {
  test("a message sent on one broker reaches the peer of the other with its envelope", async () => {
    mkdirSync(ROOT, { recursive: true });
    const ports = [await freePort(), await freePort()]; // not fixed numbers: a fixed port taken by another process fails the test at once
    const members = ports.map((p) => `http://127.0.0.1:${p}`);
    const posts = [];
    for (const [i, port] of ports.entries()) {
      const dir = mkdtempSync(join(ROOT, "mesh-"));
      dirs.push(dir);
      const h = await startBroker({
        port, bind: "127.0.0.1", token: TOKEN, id: `m${i}`, stateFile: join(dir, "broker.json"),
        discovery: false, mesh: true, meshIntervalMs: 100, meshBrokers: members,
      });
      brokers.push(h);
      posts.push(async (path: string, body: unknown) => {
        const res = await fetch(`${members[i]}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify(body),
        });
        return (await res.json()) as any;
      });
    }
    const [p0, p1] = posts;
    const bob = (await p1("/register", { pid: 2, hostname: "h1", cwd: "/b", name: "bob" })).id;
    let sent: any;
    for (let i = 0; i < 50; i++) {
      sent = await p0("/send-message", { to: "bob", text: "hi", envelope: call });
      if (sent.ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(sent.ok).toBe(true);
    let got: any[] = [];
    for (let i = 0; i < 50 && got.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      got = (await p1("/poll-messages", { id: bob })).messages;
    }
    expect(got).toHaveLength(1);
    expect(got[0].envelope).toEqual(call);
  }, 20000);
});

describe("fallback joins the mesh (form 55)", () => {
  test("AGENT_MESSENGER_FALLBACK=1 turns mesh on whatever AGENT_MESSENGER_MESH says", () => {
    expect(configFromEnv({ AGENT_MESSENGER_FALLBACK: "1" }).mesh).toBe(true);
    expect(configFromEnv({ AGENT_MESSENGER_FALLBACK: "1", AGENT_MESSENGER_MESH: "off" }).mesh).toBe(true);
    expect(configFromEnv({}).mesh).toBe(false);
    expect(configFromEnv({ AGENT_MESSENGER_MESH: "on" }).mesh).toBe(true);
  });

  test("startBroker({fallback:true}) turns mesh on also through the option", () => {
    expect(resolveConfig({ fallback: true, mesh: false }).mesh).toBe(true);
    expect(resolveConfig({ fallback: false, mesh: false }).mesh).toBe(false);
  });
});

describe("envelope review fixes", () => {
  test("the 1024 byte limit is measured on the envelope as received (unknown keys included)", () => {
    const r = checkEnvelope({ ...call, junk: "x".repeat(1100) });
    expect(r.ok).toBe(false);
  });

  test("0.12 / 0.13 clients (no envelope) work next to a 0.14 client", async () => {
    const { post, a } = await boot();
    const old = (await post("/register", { pid: 3, hostname: "h", cwd: "/o", name: "old" })).json;
    expect((await post("/send-message", { from_id: old.id, to: "alpha", text: "plain" })).json.ok).toBe(true);
    expect((await post("/send-message", { from_id: a.id, to: "old", text: "with env", envelope: call })).json.ok).toBe(true);
    expect((await post("/send-message", { from_id: a.id, to: "old", text: "push", mode: "push" })).json.ok).toBe(true);
    const toAlpha = (await post("/poll-messages", { id: a.id })).json.messages;
    expect(toAlpha).toHaveLength(1);
    expect("envelope" in toAlpha[0]).toBe(false);
    const toOld = (await post("/poll-messages", { id: old.id })).json.messages;
    expect(toOld.map((m: any) => m.text)).toEqual(["with env", "push"]);
    expect(toOld[0].envelope).toEqual(call);
  });

  test("mesh: a bad envelope is dropped, the message is kept", () => {
    mkdirSync(ROOT, { recursive: true });
    const dir = mkdtempSync(join(ROOT, "meshacc-"));
    dirs.push(dir);
    const h = new BrokerHandlers(new BrokerState(join(dir, "broker.json")), { id: "me" });
    const bob = h.register({ pid: 1, hostname: "h", cwd: "/b", name: "bob" } as any) as any;
    const base = { from_id: "x", from_name: "x", to_id: bob.id, text: "t", sent_at: new Date().toISOString(), delivered: 0, acknowledged: 0 };
    const taken = h.meshAccept("other", [
      { ...base, id: 1, envelope: { ...call, kind: "bad" } } as any,
      { ...base, id: 2, envelope: call } as any,
    ]);
    expect(taken).toEqual([1, 2]);
    const got = h.undeliveredFor(bob.id);
    expect(got).toHaveLength(2);
    expect(got[0].envelope).toBeUndefined();
    expect(got[1].envelope).toEqual(call);
  });

  test("relayUndelivered copies the envelope", async () => {
    const { post, a } = await boot();
    const dir = mkdtempSync(join(ROOT, "relay-"));
    dirs.push(dir);
    const state = new BrokerState(join(dir, "broker.json"));
    const h = new BrokerHandlers(state, { id: "fb" });
    h.register({ pid: 9, hostname: "h", cwd: "/a", name: "alpha" } as any);
    expect(h.sendMessage({ to: "alpha", text: "relayed", envelope: call } as any).ok).toBe(true);
    const r = await relayUndelivered(state, `http://127.0.0.1:${brokers[0]!.port}`, TOKEN);
    expect(r.sent).toBe(1);
    const polled = (await post("/poll-messages", { id: a.id })).json.messages;
    expect(polled[0].text).toBe("relayed");
    expect(polled[0].envelope).toEqual(call);
  });

  test("/get-buffered-messages returns the envelope", async () => {
    mkdirSync(ROOT, { recursive: true });
    const dir = mkdtempSync(join(ROOT, "buf-"));
    dirs.push(dir);
    const h = new BrokerHandlers(new BrokerState(join(dir, "broker.json")), { id: "me" });
    const bob = h.register({ pid: 1, hostname: "h", cwd: "/b", name: "bob" } as any) as any;
    expect(h.sendMessage({ to: "bob", text: "t", envelope: call } as any).ok).toBe(true);
    for (const m of h.undeliveredFor(bob.id)) h.markDelivered(m);
    const buf = h.getBufferedMessages({ id: bob.id } as any).messages;
    expect(buf).toHaveLength(1);
    expect(buf[0]!.envelope).toEqual(call);
  });
});
