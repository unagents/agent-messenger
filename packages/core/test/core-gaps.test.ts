/**
 * 0.14.0 test gaps (design 6.5, settled form 110 (1)): the principle (routes while idle, heartbeat clock), the handler
 * redelivery clock, close() during set_name, the order of close(), the start failure codes BROKER_START_FAILED and
 * UNAUTHORIZED, and the data of get_protocol / set_* against the tool. A fake broker (brokerClient seam), a tiny /events
 * server and fake timers. The import boundary of core's src is in import-boundary.test.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { AgentMessenger, BROKER_START_FAILED, createMessengerClient, loadConfig } from "../src/index.js";
import { createInbox } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";
import { cfgEnv, eventsServer, fakeBroker, noLog, until } from "./helpers/fake-broker.js";
import type { LogEntry } from "./helpers/fake-broker.js";

const dir = mkdtempSync(join(tmpdir(), "am-core-gaps-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const c of cleanups.splice(0)) await c();
});

function msg(id: number, mode: "pull" | "push" = "pull") {
  return { id, from_id: "b1", from_name: "bob", text: `m${id}`, sent_at: "2026-12-01T00:00:00Z", mode };
}

function protocolRepo(name: string): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "protocol.json"), JSON.stringify({ name, version: "1.0.0", description: "demo", messages: { ping: { type: "object" } } }));
  return d;
}

async function setup(over: Parameters<typeof fakeBroker>[2] = {}, opts: { heartbeatIntervalMs?: number; name?: string } = {}) {
  const log: LogEntry[] = [];
  const srv = await eventsServer(log);
  const b = fakeBroker(srv.url, log, over);
  const config = { ...loadConfig(cfgEnv), stateDir: dir, clientFile: join(dir, "client.json"), ...(opts.heartbeatIntervalMs ? { heartbeatIntervalMs: opts.heartbeatIntervalMs } : {}) };
  const m = new AgentMessenger({ env: cfgEnv, log: noLog, name: opts.name, config, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 600_000 } });
  cleanups.push(async () => {
    await m.close();
    await srv.close();
  });
  return { log, srv, b, m };
}

describe("6.5 principle: what core sends while nothing is called (form 110 (1))", () => {
  it("only /heartbeat, /events, keep-up routes and /acknowledge-messages; no /send-message; a failing handler leaves the heartbeat clock alone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    let served = false;
    const { b, srv, m } = await setup(
      { "/poll-messages": () => (served ? { messages: [] } : ((served = true), { messages: [msg(1)] })) },
      { heartbeatIntervalMs: 1000 }
    );
    let calls = 0;
    m.on("message", () => {
      calls++;
      if (calls <= 3) throw new Error("boom");
      // returns: acknowledged
    });
    await m.set_protocol({ repo: protocolRepo("demo-proto") }); // noted: declared by connect (keep-up route /set-protocol)
    await m.connect();
    await until(() => calls >= 1);
    const hb = () => b.routes().filter((r) => r === "/heartbeat").length;
    // 8 heartbeat periods: the handler fails at 0, 1 s, 3 s and succeeds at 7 s; one heartbeat per period all along
    for (let i = 1; i <= 8; i++) {
      const before = hb();
      await vi.advanceTimersByTimeAsync(1000);
      expect(hb(), `period ${i}`).toBe(before + 1);
    }
    expect(calls).toBe(4);
    const routes = b.routes();
    expect(routes.filter((r) => r === "/send-message")).toHaveLength(0);
    expect(b.bodies("/acknowledge-messages")).toEqual([{ id: "me", message_ids: [1] }]);
    expect(b.bodies("/set-protocol")).toHaveLength(1);
    expect(routes.filter((r) => r === "/register")).toHaveLength(1);
    expect(srv.openCount()).toBe(1);
    // the routes design 6.5 names, plus the reads core makes to take what arrived (hello / message event):
    // /poll-messages, /get-buffered-messages and /list-peers (sender lookup). Nothing else.
    const named = ["/heartbeat", "/register", "/set-protocol", "/acknowledge-messages"];
    const reads = ["/poll-messages", "/get-buffered-messages", "/list-peers"];
    expect([...new Set(routes)].filter((r) => !named.includes(r) && !reads.includes(r))).toEqual([]);
  });
});

describe("6.5 redelivery clock: a failing handler is retried 1 → 2 → 4 … → 30 s, back to 1 s on success (form 110 (1))", () => {
  it("doubles up to 30 s while it fails and starts again at 1 s after a success", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const posted: { route: string; body: any }[] = [];
    let next: ReturnType<typeof msg>[] = [];
    const broker = {
      post: async (route: string, body: any) => {
        posted.push({ route, body });
        if (route === "/poll-messages") {
          const out = next;
          next = [];
          return { messages: out };
        }
        if (route === "/get-buffered-messages") return { messages: [] };
        if (route === "/list-peers") return [];
        return { ok: true };
      },
    };
    const peer = createPeerState({ name: "me" });
    peer.id = "me";
    const inbox = createInbox({ broker: broker as never, peer, log: noLog });
    const seen: [number, number][] = [];
    let failLeft = 0;
    inbox.onMessage((m: InboundMessage) => {
      seen.push([m.id, Date.now()]);
      if (failLeft > 0) {
        failLeft--;
        throw new Error("boom");
      }
    });
    const gaps = (id: number) => {
      const t = seen.filter((s) => s[0] === id).map((s) => s[1]);
      return t.slice(1).map((x, i) => x - t[i]);
    };

    failLeft = 7;
    next = [msg(1)];
    await inbox.poll(false);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(gaps(1)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(posted.filter((p) => p.route === "/acknowledge-messages").map((p) => p.body.message_ids)).toEqual([[1]]);

    failLeft = 2;
    next = [msg(2)];
    await inbox.poll(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(gaps(2)).toEqual([1000, 2000]);
    expect(posted.filter((p) => p.route === "/acknowledge-messages").map((p) => p.body.message_ids)).toEqual([[1], [2]]);
    inbox.stop();
  });
});

describe("6.5 set_name during close() (form 110 (1))", () => {
  it("set_name ends with ABORTED; the routes go /register, /set-name, /unregister", async () => {
    const pending = { ok: false, code: "NAME_PENDING", error: "name pending", retry_after_ms: 60_000 };
    const { b, m } = await setup({ "/set-name": pending }, { name: "x" });
    await m.connect();
    const s = m.set_name("y");
    await until(() => b.routes().includes("/set-name"));
    await m.close();
    await expect(s).rejects.toMatchObject({ code: "ABORTED" });
    expect(b.routes().filter((r) => ["/register", "/set-name", "/unregister"].includes(r))).toEqual(["/register", "/set-name", "/unregister"]);
    expect(b.bodies("/unregister")).toEqual([{ id: "me" }]);
  });
});

describe("6.5 the order of close() (form 110 (1))", () => {
  it("/unset-protocol → /unregister → /events closed", async () => {
    const { b, log, m } = await setup({ "/unset-protocol": { ok: true, removed: 1 } });
    await m.set_protocol({ repo: protocolRepo("close-proto") });
    await m.connect();
    await m.close();
    await until(() => log.some((e) => e.kind === "events-close"));
    const order = log.flatMap((e) =>
      e.kind === "events-close" ? ["events-close"] : e.kind === "post" && (e.route === "/unset-protocol" || e.route === "/unregister") ? [e.route] : []
    );
    expect(order).toEqual(["/unset-protocol", "/unregister", "events-close"]);
    expect(b.bodies("/unset-protocol")).toEqual([{ id: "me" }]);
  });
});

describe("6.5 start failure codes (form 110 (1))", () => {
  it("BROKER_START_FAILED: a local broker that does not come up within the wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const log: LogEntry[] = [];
    const b = fakeBroker("http://127.0.0.1:1", log);
    b.health = async () => null; // never comes up
    const config = { ...loadConfig(cfgEnv), stateDir: join(dir, "state"), clientFile: join(dir, "client.json"), brokerCmd: "true" };
    const c = createMessengerClient({ env: cfgEnv, log: noLog, config, brokerClient: b as never, autoStartBroker: true });
    const p = c.connect().catch((e) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await p;
    expect(err).toMatchObject({ code: BROKER_START_FAILED });
    expect(b.routes()).toEqual([]); // nothing registered
    await c.close();
  });

  it("UNAUTHORIZED: /events answers 401; connect rejects and the registration is undone", async () => {
    const log: LogEntry[] = [];
    const srv = await eventsServer(log, { status: 401 });
    cleanups.push(() => srv.close());
    const b = fakeBroker(srv.url, log);
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 600_000 } });
    await expect(m.connect()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(b.routes()).toEqual(["/register", "/unregister"]);
    expect(m.state()).toMatchObject({ state: "idle", error: { code: "UNAUTHORIZED" } });
  });
});

describe("6.5 get_protocol and the 5 set_* after connect: the data matches the tool's result (form 110 (1))", () => {
  const toolText = async (m: AgentMessenger, name: string, args: Record<string, unknown>) => {
    const r = await m.registry.call(name, args);
    expect(r.isError === true, `${name}: ${r.content[0]?.text}`).toBe(false);
    return r.content[0]?.text ?? "";
  };
  /** the request bodies the method sent and the ones the tool sent: the same */
  const sameRequests = (b: ReturnType<typeof fakeBroker>, route: string) => {
    const bodies = b.bodies(route);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
  };

  it("set_name, set_summary", async () => {
    const { b, m } = await setup({ "/set-name": { ok: true } });
    await m.connect();
    expect(await m.set_name({ name: "alice" })).toEqual({ name: "alice" });
    expect(await toolText(m, "set_name", { name: "alice" })).toContain("alice");
    sameRequests(b, "/set-name");
    expect(m.peer.name).toBe("alice");
    expect(await m.set_summary({ summary: "doing x" })).toEqual({ summary: "doing x" });
    expect(await toolText(m, "set_summary", { summary: "doing x" })).toContain("doing x");
    sameRequests(b, "/set-summary");
  });

  it("set_protocol, get_protocol, unset_protocol", async () => {
    const repo = protocolRepo("gp-proto");
    const manifest = { name: "gp-proto", version: "1.0.0", description: "demo", messages: { ping: { type: "object" } } };
    const def = { name: "gp-proto", version: "1.0.0", hash: "h", definition: { manifest, doc: "the doc", source: repo, ref: null } };
    const { b, m } = await setup({ "/unset-protocol": { ok: true, removed: 1 }, "/get-protocol": { ok: true, protocol: def, servers: [{ id: "b1", name: "bob" }] } });
    await m.connect();
    const info = await m.set_protocol({ repo });
    expect(info).toMatchObject({ name: "gp-proto", version: "1.0.0" });
    const sp = await toolText(m, "set_protocol", { repo });
    expect(sp).toContain((info as { name: string }).name);
    expect(sp).toContain((info as { version: string }).version);
    sameRequests(b, "/set-protocol");
    const gp = await m.get_protocol({ name: "gp-proto" });
    const gpText = await toolText(m, "get_protocol", { name: "gp-proto" });
    expect(gp).toMatchObject({ name: "gp-proto", version: "1.0.0", hash: "h", doc: "the doc", manifest });
    expect(gpText).toContain(gp.name);
    expect(gpText).toContain(gp.version);
    expect(gpText).toContain(gp.doc as string);
    sameRequests(b, "/get-protocol");
    expect(await m.unset_protocol({ name: "gp-proto" })).toEqual({ removed: 1 });
    await m.set_protocol({ repo }); // declare again so the tool has the same thing to take back
    expect(await toolText(m, "unset_protocol", { name: "gp-proto" })).toContain("gp-proto");
    sameRequests(b, "/unset-protocol");
  });

  it("set_broker", async () => {
    const { b, m } = await setup();
    await m.connect();
    const info = await m.set_broker({ url: b.getUrl() });
    expect(info).toMatchObject({ pinned: true });
    const text = await toolText(m, "set_broker", { url: b.getUrl() });
    expect(text).toContain(new URL(b.getUrl()).host);
  });
});
