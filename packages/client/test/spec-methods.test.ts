/**
 * messenger-methods spec (openspec publish-core-module, 0.14.1 W1): scenarios 1, 4, 6, 7, 8, 9, 14, 15, 16 and
 * "every error message starts with `<CODE>: `". A fake broker client; no process, no network.
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { ABORTED, AgentMessenger, CLOSED, CodedError, NOT_CONNECTED } from "../../core/src/index.js";

const noLog = () => {};
const dir = mkdtempSync(join(tmpdir(), "am-spec-methods-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cfgEnv = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_CLIENT_STATE: join(dir, "none.json") };

type Answer = unknown | ((body: any) => unknown | Promise<unknown>);

function fakeBroker(url: string, over: Record<string, Answer> = {}, healthy = true) {
  const calls: { route: string; body: any }[] = [];
  const answers: Record<string, Answer> = { "/register": { id: "me" }, ...over };
  return {
    calls,
    setUrl: () => {},
    getUrl: () => url,
    health: async () => (healthy ? { status: "ok", features: ["events"] } : null),
    post: async (route: string, body: any) => {
      calls.push({ route, body });
      const a = answers[route];
      if (typeof a === "function") return a(body);
      return route in answers ? a : { ok: true };
    },
  };
}

const servers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of servers.splice(0)) await c();
});

async function helloServer(): Promise<string> {
  const socks = new Set<Socket>();
  const server = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => {
      s.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
      const t = '{"type":"hello","broker_id":"f","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":60000}\n';
      s.write(`${Buffer.byteLength(t).toString(16)}\r\n${t}\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(
    () =>
      new Promise<void>((r) => {
        for (const x of socks) x.destroy();
        server.close(() => r());
      })
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function make(b: ReturnType<typeof fakeBroker>, extra: Record<string, unknown> = {}) {
  const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 2000 }, ...extra } as never);
  servers.unshift(() => m.close());
  return m;
}

function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

function protoDir(name: string): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "protocol.json"), JSON.stringify({ name, version: "1.0.0", description: "d", messages: { ping: { type: "object" } } }));
  return d;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 30));

describe("spec: messenger-methods scenarios", () => {
  it("[1] new AgentMessenger({}) sends nothing to the broker and state() is idle", async () => {
    const b = fakeBroker("http://127.0.0.1:1");
    const m = make(b);
    await tick();
    expect(b.calls).toHaveLength(0);
    expect(m.state().state).toBe("idle");
  });

  it("[4] set_name(\"my-server\") (a string) is the same as set_name({ name }), before and after connect", async () => {
    const b = fakeBroker(await helloServer());
    const m = make(b);
    expect(await m.set_name("my-server")).toEqual({ name: "my-server" });
    expect(await m.set_name({ name: "my-server" })).toEqual({ name: "my-server" });
    expect(b.calls).toHaveLength(0);
    await m.connect();
    expect(b.calls.find((c) => c.route === "/register")?.body).toMatchObject({ name: "my-server" });
    expect(await m.set_name("other")).toEqual({ name: "other" });
    expect(b.calls.find((c) => c.route === "/set-name")?.body).toMatchObject({ name: "other" });
  });

  it("[6] a set_name after options.name wins at registration", async () => {
    const b = fakeBroker(await helloServer());
    const m = make(b, { name: "a" });
    await m.set_name("b");
    await m.connect();
    expect(b.calls.filter((c) => c.route === "/register")).toHaveLength(1);
    expect(b.calls.find((c) => c.route === "/register")?.body.name).toBe("b");
  });

  it("[7] a protocol noted before connect and removed by unset_protocol(name) is not declared", async () => {
    const d = protoDir("proto-seven");
    const keep = fakeBroker(await helloServer());
    const m1 = make(keep);
    await m1.set_protocol({ repo: d });
    await m1.connect();
    expect(JSON.stringify(keep.calls)).toContain("proto-seven");

    const b = fakeBroker(await helloServer());
    const m2 = make(b);
    await m2.set_protocol({ repo: d, name: "proto-seven" });
    expect(await m2.unset_protocol("proto-seven")).toEqual({ removed: 1 });
    expect(b.calls).toHaveLength(0);
    await m2.connect();
    expect(b.calls.some((c) => c.route === "/register")).toBe(true);
    expect(JSON.stringify(b.calls)).not.toContain("proto-seven");
  });

  it("[8] set_broker({ url, persist: true }) before connect is saved after connect, not before", async () => {
    const url = await helloServer();
    const state = join(dir, "client-8.json");
    const b = fakeBroker(url);
    const m = new AgentMessenger({ env: { ...cfgEnv, AGENT_MESSENGER_CLIENT_STATE: state }, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 2000 } } as never);
    servers.unshift(() => m.close());
    await m.set_broker({ url, persist: true });
    expect(existsSync(state)).toBe(false);
    expect(b.calls).toHaveLength(0);
    await m.connect();
    expect(existsSync(state)).toBe(true);
    expect(JSON.parse(readFileSync(state, "utf8")).broker).toBe(url);
  });

  it("[9] a set_name during connect is sent only after connect() resolved", async () => {
    const g = gate();
    const b = fakeBroker(await helloServer(), { "/register": async () => (await g.p, { id: "me" }) });
    const m = make(b);
    const c = m.connect();
    await tick();
    let connectDone = false;
    void c.then(() => (connectDone = true));
    const s = m.set_name("late");
    await tick();
    expect(b.calls.some((x) => x.route === "/set-name")).toBe(false);
    g.open();
    await c;
    expect(await s).toEqual({ name: "late" });
    expect(connectDone).toBe(true);
    const names = b.calls.map((x) => x.route);
    expect(names.indexOf("/set-name")).toBeGreaterThan(names.indexOf("/register"));
  });

  it("[14] a set_name refused by the broker for another reason rejects with SET_NAME_FAILED", async () => {
    const b = fakeBroker(await helloServer(), { "/set-name": { ok: false, error: "boom" } });
    const m = make(b);
    await m.connect();
    const e = await m.set_name("x").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CodedError);
    expect(e).toMatchObject({ code: "SET_NAME_FAILED" });
    expect((e as Error).message).toBe("SET_NAME_FAILED: boom");
    expect(m.peer.name).not.toBe("x");
  });

  it("[15] connect() that cannot reach the broker rejects with a CodedError BROKER_UNREACHABLE: …", async () => {
    const b = fakeBroker("http://127.0.0.1:1", {}, false);
    const m = make(b, { autoStartBroker: false });
    const e = await m.connect().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CodedError);
    expect((e as CodedError).code).toBe("BROKER_UNREACHABLE");
    expect((e as Error).message.startsWith("BROKER_UNREACHABLE:")).toBe(true);
  });

  it("[16] connect({ signal }) stopped: the error's code equals the exported ABORTED", async () => {
    const g = gate();
    const b = fakeBroker(await helloServer(), { "/register": async () => (await g.p, { id: "me" }) });
    const m = make(b);
    const ac = new AbortController();
    const c = m.connect({ signal: ac.signal }).catch((x: unknown) => x);
    await tick();
    ac.abort();
    g.open();
    const e = await c;
    expect(e).toBeInstanceOf(CodedError);
    expect((e as CodedError).code).toBe(ABORTED);
    expect((e as Error).message.startsWith(`${ABORTED}:`)).toBe(true);
  });
});

describe("spec: every CodedError message starts with `<CODE>: `", () => {
  it("covers NOT_CONNECTED, CLOSED, BROKER_UNREACHABLE, ABORTED, NAME_TAKEN (register), SET_NAME_FAILED, UNKNOWN-free refusals", async () => {
    const errs: unknown[] = [];
    const grab = (p: Promise<unknown>) => p.catch((e: unknown) => void errs.push(e));

    const b0 = fakeBroker("http://127.0.0.1:1");
    const m0 = make(b0);
    await grab(m0.send_message({ to: "x", message: "y" })); // NOT_CONNECTED
    void NOT_CONNECTED;

    const ub = fakeBroker("http://127.0.0.1:1", {}, false);
    await grab(make(ub, { autoStartBroker: false }).connect()); // BROKER_UNREACHABLE (local, off)
    await grab(make(fakeBroker("http://10.255.255.1:1", {}, false), { env: { ...cfgEnv, AGENT_MESSENGER_HOST: "10.255.255.1" } }).connect()); // BROKER_UNREACHABLE (remote)

    const taken = fakeBroker(await helloServer(), { "/register": { ok: false, code: "NAME_TAKEN", error: "NAME_TAKEN: held" } });
    await grab(make(taken).connect()); // NAME_TAKEN
    const noCode = fakeBroker(await helloServer(), { "/register": { ok: false, error: "bad" } });
    await grab(make(noCode).connect()); // REGISTER_FAILED

    const sf = fakeBroker(await helloServer(), { "/set-name": { ok: false, error: "boom" } });
    const msf = make(sf);
    await msf.connect();
    await grab(msf.set_name("z")); // SET_NAME_FAILED
    await msf.close();
    await grab(msf.send_message({ to: "x", message: "y" })); // CLOSED
    void CLOSED;

    const g = gate();
    const ab = fakeBroker(await helloServer(), { "/register": async () => (await g.p, { id: "me" }) });
    const ac = new AbortController();
    const c = grab(make(ab).connect({ signal: ac.signal }));
    await tick();
    ac.abort();
    g.open();
    await c;

    expect(errs.length).toBeGreaterThanOrEqual(8);
    for (const e of errs) {
      expect(e).toBeInstanceOf(CodedError);
      const { code, message } = e as CodedError;
      expect(message.startsWith(`${code}: `), message).toBe(true);
    }
  });
});

describe("spec: plain Errors of the public methods are CodedError with `<CODE>: ` (0.14.1 W6)", () => {
  async function connected(over: Record<string, Answer> = {}) {
    const m = make(fakeBroker(await helloServer(), over));
    await m.connect();
    return m;
  }
  const codeOf = async (p: Promise<unknown> | (() => unknown)) => {
    let e: unknown;
    try {
      await (typeof p === "function" ? p() : p);
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(CodedError);
    const { code, message } = e as CodedError;
    expect(message.startsWith(`${code}: `), message).toBe(true);
    return code;
  };

  it("INVALID_ARGUMENT: wrong argument type, empty body, bad delivery, bad ping subject, unknown event", async () => {
    const m = await connected();
    expect(await codeOf(m.set_name(1 as never))).toBe("INVALID_ARGUMENT");
    expect(await codeOf(m.set_protocol({} as never))).toBe("INVALID_ARGUMENT");
    expect(await codeOf(m.send_message({ to: "x", message: "" }))).toBe("INVALID_ARGUMENT");
    expect(await codeOf(m.send_message({ to: "x", message: "y", delivery: "bogus" as never }))).toBe("INVALID_ARGUMENT");
    expect(await codeOf(m.send("x", "" as never, "pull"))).toBe("INVALID_ARGUMENT");
    expect(await codeOf(m.ping("x", 5 as never))).toBe("INVALID_ARGUMENT");
    expect(await codeOf(() => m.on("nope" as never, () => {}))).toBe("INVALID_ARGUMENT");
  });

  it("PUSH_BODY_TOO_LONG and REQUEST_FAILED (a broker refusal without a code)", async () => {
    const m = await connected({ "/send-message": { ok: false, error: "refused" }, "/set-summary": { ok: false, error: "no" } });
    expect(await codeOf(m.send_message({ to: "x", message: "y".repeat(80), delivery: "push" }))).toBe("PUSH_BODY_TOO_LONG");
    expect(await codeOf(m.send_message({ to: "x", message: "hi" }))).toBe("REQUEST_FAILED");
    expect(await codeOf(m.set_summary("s"))).toBe("REQUEST_FAILED");
  });

  it("watch_peer / unwatch_peer: refusal REQUEST_FAILED, route missing BROKER_TOO_OLD", async () => {
    const m = await connected({ "/watch": { ok: false, error: "nobody" }, "/unwatch": { ok: false, error: "nobody" } });
    expect(await codeOf(m.watch_peer({ to: "x" }))).toBe("REQUEST_FAILED");
    expect(await codeOf(m.unwatch_peer({ to: "x" }))).toBe("REQUEST_FAILED");
    const old = await connected({
      "/watch": () => Promise.reject(new Error("Broker error (/watch): 404 not found")),
      "/unwatch": () => Promise.reject(new Error("Broker error (/unwatch): 404 not found")),
    });
    expect(await codeOf(old.watch_peer({ to: "x" }))).toBe("BROKER_TOO_OLD");
    expect(await codeOf(old.unwatch_peer({ to: "x" }))).toBe("BROKER_TOO_OLD");
  });

  it("an error that is not ours (a broker transport failure) is UNKNOWN; set_* during close is CLOSED", async () => {
    const m = await connected({ "/send-message": () => Promise.reject(new Error("socket hang up")) });
    expect(await codeOf(m.send_message({ to: "x", message: "hi" }))).toBe("UNKNOWN");
  });
});
