/**
 * Generic transport check (issue #1): synthetic protocols `gen-a` / `gen-b` (no product-specific schema, agent,
 * model, auth or launch) against one real broker. The transport must route and store what it is given without
 * interpreting it. Style as in protocol-flow.test.ts: 127.0.0.1 only, broker child on an OS-picked port (the
 * 19300-19399 range of the sibling files is not used), discovery off, temp HOME / config / state, env from baseEnv().
 * No polling: waits are on events (onMessage, the client log line).
 */
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { protocolHash } from "../../core/src/hash.js";
import type { InboundMessage } from "../../core/src/inbox.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import { baseEnv, startBrokerPort } from "./helpers.js";

const TOKEN = "gen-token";
let dir: string;
let port: number;
let broker: ChildProcess;
let origHome: string | undefined;

const envFor = (p: number, name: string, extra: Record<string, string> = {}) => ({
  ...baseEnv(),
  HOME: dir,
  AGENT_MESSENGER_HOST: "127.0.0.1",
  AGENT_MESSENGER_PORT: String(p),
  AGENT_MESSENGER_TOKEN: TOKEN,
  AGENT_MESSENGER_DISCOVERY: "off",
  AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
  AGENT_MESSENGER_NAME: name,
  ...extra,
});
const brokerEnv = (p: number, state: string) => ({
  ...baseEnv(),
  HOME: dir,
  AGENT_MESSENGER_PORT: String(p),
  AGENT_MESSENGER_BIND: "127.0.0.1",
  AGENT_MESSENGER_TOKEN: TOKEN,
  AGENT_MESSENGER_STATE: state,
  AGENT_MESSENGER_DISCOVERY: "off",
  AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
});

async function raw<T = any>(path: string, body: unknown, p = port): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${p}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return (await r.json()) as T;
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
  });
}

function manifestOf(name: string, version: string) {
  return { name, version, description: `synthetic ${name}`, messages: { item: { type: "object" } } };
}

function repo(dirName: string, name: string, version: string, doc: string): string {
  const d = join(dir, dirName);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "protocol.json"), JSON.stringify(manifestOf(name, version)));
  writeFileSync(join(d, "PROTOCOL.md"), doc);
  return d;
}

/** A raw peer that declares `name@version` (what a server does), without a library client. */
async function rawServer(peer: string, pid: number, name: string, version: string, doc: string, p = port) {
  const { id } = await raw<{ id: string }>("/register", { pid, hostname: "raw-host", cwd: "/", git_root: null, tty: null, summary: "", name: peer }, p);
  const manifest = manifestOf(name, version);
  const hash = protocolHash(manifest, doc);
  const r = await raw("/set-protocol", { id, name, version, hash, definition: { manifest, doc, source: "file:/synthetic", ref: "local" } }, p);
  return { id, hash, ok: r.ok as boolean, code: r.code as string | undefined };
}

/** Typed JSON: nested object, numbers, booleans, null, arrays, unknown fields, non-ASCII. Transport never reads it. */
const PAYLOAD = {
  kind: "item",
  n: { int: 42, neg: -7, float: 3.5, big: 9007199254740991, exp: 1.5e-7, zero: 0 },
  flags: { yes: true, no: false },
  nothing: null,
  list: [1, "two", null, false, [3, [4]], { five: 5 }],
  nested: { a: { b: { c: [{ d: null }] } } },
  empty: { obj: {}, arr: [], str: "" },
  unknown_future_field: { anything: ["goes", 1, true, null], "ключ": "値" },
  text: "line1\nline2 \"quoted\" \\ back",
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "am-pgen-"));
  origHome = process.env.HOME;
  process.env.HOME = dir;
  ({ proc: broker, port } = await startBrokerPort(brokerEnv(0, join(dir, "broker.json"))));
});

afterAll(async () => {
  if (broker) await stop(broker);
  if (origHome === undefined) delete process.env.HOME;
  else process.env.HOME = origHome;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("synthetic protocols gen-a / gen-b on one broker", () => {
  let lib: ReturnType<typeof createMessengerClient>;
  const logs: string[] = [];
  let a10: Awaited<ReturnType<typeof rawServer>>;
  let a11: Awaited<ReturnType<typeof rawServer>>;
  let b20: Awaited<ReturnType<typeof rawServer>>;

  beforeAll(async () => {
    a10 = await rawServer("gen-a-1-0", 91001, "gen-a", "1.0.0", "doc a 1.0");
    a11 = await rawServer("gen-a-1-1", 91002, "gen-a", "1.1.0", "doc a 1.1");
    b20 = await rawServer("gen-b-2-0", 91003, "gen-b", "2.0.0", "doc b 2.0");
    lib = createMessengerClient({ env: envFor(port, "gen-lib"), log: (m) => logs.push(m) });
    await lib.connect();
  });
  afterAll(async () => {
    await lib?.close().catch(() => {});
  });

  it("discovers peers of different minors; list_peers filters by protocol and version", async () => {
    expect([a10.ok, a11.ok, b20.ok]).toEqual([true, true, true]);
    expect((await lib.listPeers("all", { protocol: "gen-a" })).map((p) => p.name).sort()).toEqual(["gen-a-1-0", "gen-a-1-1"]);
    expect((await lib.listPeers("all", { protocol: "gen-a", version: "1.0.0" })).map((p) => p.name)).toEqual(["gen-a-1-0"]);
    expect((await lib.listPeers("all", { protocol: "gen-a", version: "v1.1.0" })).map((p) => p.name)).toEqual(["gen-a-1-1"]);
    expect((await lib.listPeers("all", { protocol: "gen-b" })).map((p) => p.name)).toEqual(["gen-b-2-0"]);
    expect(await lib.listPeers("all", { protocol: "gen-b", version: "1.0.0" })).toEqual([]);
    expect(await lib.listPeers("all", { protocol: "gen-c" })).toEqual([]);
  });

  it("send: meta (protocol, version) reaches the receiver untouched; no warning without a declaration of ours", async () => {
    const r = await lib.send("gen-a-1-0", "hello", "pull", { protocol: "gen-a", version: "1.0.0" });
    expect(r.warning).toBeUndefined();
    const polled = await raw<{ messages: { text: string; meta?: unknown }[] }>("/poll-messages", { id: a10.id });
    expect(polled.messages.map((m) => [m.text, m.meta])).toEqual([["hello", { protocol: "gen-a", version: "1.0.0" }]]);
  });

  it("typed JSON survives sender → broker → receiver exactly (text byte-equal, parsed deep-equal), both directions", async () => {
    const text = JSON.stringify(PAYLOAD);
    await lib.send("gen-a-1-1", text, "pull", { protocol: "gen-a", version: "1.1.0" });
    const polled = await raw<{ messages: { text: string; meta?: unknown }[] }>("/poll-messages", { id: a11.id });
    expect(polled.messages).toHaveLength(1);
    expect(polled.messages[0].text).toBe(text);
    expect(JSON.parse(polled.messages[0].text)).toEqual(PAYLOAD);
    expect(polled.messages[0].meta).toEqual({ protocol: "gen-a", version: "1.1.0" });

    // inbound: raw peer → library handler
    const got = new Promise<InboundMessage>((resolve) => {
      const off = lib.onMessage((m) => {
        off();
        resolve(m);
      });
    });
    await raw("/send-message", { to: "gen-lib", from_id: a11.id, from_name: "gen-a-1-1", text, meta: { protocol: "gen-a", version: "1.1.0" } });
    const m = await got;
    expect(m.text).toBe(text);
    expect(JSON.parse(m.text)).toEqual(PAYLOAD);
    expect(m.meta).toEqual({ protocol: "gen-a", version: "1.1.0" });
  });

  it("reply to a call: the callee answers the caller with meta, and the caller receives it unchanged", async () => {
    const call = JSON.stringify({ kind: "call", id: 7, args: PAYLOAD });
    const reply = JSON.stringify({ kind: "reply", id: 7, ok: true, result: { echoed: PAYLOAD, none: null } });
    await lib.send("gen-b-2-0", call, "pull", { protocol: "gen-b", version: "2.0.0" });
    const polled = await raw<{ messages: { text: string; from_id: string }[] }>("/poll-messages", { id: b20.id });
    expect(polled.messages[0].text).toBe(call);
    const got = new Promise<InboundMessage>((resolve) => {
      const off = lib.onMessage((m) => {
        off();
        resolve(m);
      });
    });
    await raw("/send-message", { to: "gen-lib", from_id: b20.id, from_name: "gen-b-2-0", text: reply, meta: { protocol: "gen-b", version: "2.0.0" } });
    const m = await got;
    expect(JSON.parse(m.text)).toEqual({ kind: "reply", id: 7, ok: true, result: { echoed: PAYLOAD, none: null } });
    expect(m.from_name).toBe("gen-b-2-0");
  });

  it("transport does not interpret content: text that looks like meta / commands / other protocols is just text", async () => {
    const text = JSON.stringify({ protocol: "gen-b", version: "9.9.9", meta: { protocol: "x" }, cmd: "set_protocol", token: "not-a-secret" });
    await lib.send("gen-a-1-0", text, "pull", { protocol: "gen-a", version: "1.0.0" });
    const polled = await raw<{ messages: { text: string; meta?: unknown }[] }>("/poll-messages", { id: a10.id });
    expect(polled.messages.map((m) => [m.text, m.meta])).toEqual([[text, { protocol: "gen-a", version: "1.0.0" }]]);
  });

  it("same name@version with a different definition is PROTOCOL_CONFLICT (raw and library); the held one is kept", async () => {
    const dup = await rawServer("gen-a-dup", 91004, "gen-a", "1.0.0", "a different doc");
    expect(dup.ok).toBe(false);
    expect(dup.code).toBe("PROTOCOL_CONFLICT");
    await expect(lib.setProtocol(repo("conflict", "gen-a", "1.0.0", "another body"))).rejects.toMatchObject({ code: "PROTOCOL_CONFLICT" });
    const held = await raw("/get-protocol", { name: "gen-a", version: "1.0.0" });
    expect(held.protocol.hash).toBe(a10.hash);
  });

  it("version mismatch: the receiver marks the message and the reply carries a warning and its own version", async () => {
    const info = await lib.setProtocol(repo("gen-b-lib", "gen-b", "2.1.0", "doc b 2.1"));
    expect(info).toMatchObject({ name: "gen-b", version: "2.1.0" });
    const got = new Promise<InboundMessage>((resolve) => {
      const off = lib.onMessage((m) => {
        off();
        resolve(m);
      });
    });
    await raw("/send-message", { to: "gen-lib", from_id: b20.id, from_name: "gen-b-2-0", text: "old", meta: { protocol: "gen-b", version: "2.0.0" } });
    expect((await got).protocol_line).toBe("Protocol: gen-b@2.0.0 (this server: 2.1.0, mismatch)");
    const r = await lib.send("gen-b-2-0", "answer");
    const warning = "[agent-messenger warning] protocol version mismatch: you sent gen-b@2.0.0, this server serves gen-b@2.1.0";
    expect(r.warning).toBe(warning);
    const polled = await raw<{ messages: { text: string; meta?: unknown }[] }>("/poll-messages", { id: b20.id });
    expect(polled.messages.map((m) => [m.text, m.meta])).toEqual([[`${warning}\nanswer`, { protocol: "gen-b", version: "2.1.0" }]]);
    await lib.unsetProtocol("gen-b");
  });
});

describe("registration restore after the broker restarts", () => {
  it("a broker that lost the bodies gets them back by heartbeat resend; typed JSON still passes", async () => {
    const state = join(dir, "restore-broker.json");
    let { proc: b, port: p } = await startBrokerPort(brokerEnv(0, state));
    const logs: string[] = [];
    let seen!: () => void;
    const resent = new Promise<void>((r) => (seen = r));
    const c = createMessengerClient({
      env: envFor(p, "gen-restore", { AGENT_MESSENGER_HEARTBEAT_MS: "300" }),
      log: (m) => {
        logs.push(m);
        if (m === "Protocol gen-a@3.0.0 re-sent to the broker") seen();
      },
    });
    try {
      await c.connect();
      const info = await c.setProtocol(repo("restore", "gen-a", "3.0.0", "restore doc"));
      expect((await raw("/get-protocol", { name: "gen-a" }, p)).ok).toBe(true);
      await stop(b);
      const saved = JSON.parse(readFileSync(state, "utf8")) as Record<string, unknown>;
      expect(Array.isArray(saved.protocols)).toBe(true);
      delete saved.protocols;
      writeFileSync(state, JSON.stringify(saved));
      b = (await startBrokerPort(brokerEnv(p, state))).proc;
      await resent; // bounded by the test timeout
      const back = await raw("/get-protocol", { name: "gen-a" }, p);
      expect(back.protocol.hash).toBe(info.hash);
      const listed = await raw<{ name: string }[]>("/list-peers", { scope: "all", cwd: "/", git_root: null, protocol: "gen-a", version: "3.0.0" }, p);
      expect(listed.map((x) => x.name)).toEqual(["gen-restore"]);
      // transport still works after the restore
      const peer = await rawServer("gen-after", 91010, "gen-a", "3.0.0", "restore doc", p);
      expect(peer.ok).toBe(true);
      const text = JSON.stringify(PAYLOAD);
      await c.send("gen-after", text, "pull", { protocol: "gen-a", version: "3.0.0" });
      const polled = await raw<{ messages: { text: string }[] }>("/poll-messages", { id: peer.id }, p);
      expect(JSON.parse(polled.messages[0].text)).toEqual(PAYLOAD);
    } finally {
      await c.close().catch(() => {});
      await stop(b);
    }
  });
});
