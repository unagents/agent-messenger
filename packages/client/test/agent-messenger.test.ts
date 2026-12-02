/**
 * core stage 2, unit 1 (design 5.2, 6.5 "name and before connect"): AgentMessenger notes set_* before connect (nothing
 * to the broker), registers with the noted values, connect's signal / close() stop a NAME_PENDING wait with ABORTED,
 * and the startup failure carries a code. A fake broker client (no process, no socket).
 */
import { NAME_PENDING } from "@unagents/messenger-protocol";
import { describe, expect, it } from "vitest";
import { AgentMessenger, BROKER_TOO_OLD, BROKER_UNREACHABLE, PROTOCOL_LOAD_FAILED } from "../../core/src/index.js";

const noLog = () => {};
const cfgEnv = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off" };

function fakeBroker(answer: (route: string, body: unknown) => unknown, healthy = true, features = ["events"]) {
  const calls: { route: string; body: unknown }[] = [];
  let url = "";
  return {
    calls,
    setUrl: (u: string) => {
      url = u;
    },
    getUrl: () => url,
    health: async () => (healthy ? { status: "ok", features } : null),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    post: (async (route: string, body: unknown) => {
      calls.push({ route, body });
      return answer(route, body);
    }) as any,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const make = (b: ReturnType<typeof fakeBroker>, opts: Record<string, unknown> = {}) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as any, ...opts });

describe("AgentMessenger: before connect", () => {
  it("set_name / set_summary (object or string) send nothing and connect registers with them", async () => {
    const b = fakeBroker(() => new Promise(() => {}));
    const m = make(b);
    expect(await m.set_name({ name: "alice" })).toEqual({ name: "alice" });
    expect(await m.set_summary("works on x")).toEqual({ summary: "works on x" });
    expect(b.calls).toHaveLength(0);
    expect(m.peer.name).toBe("alice");
    expect(m.peer.summary).toBe("works on x");
    void m.connect();
    await new Promise((r) => setTimeout(r, 20));
    expect(b.calls[0]?.route).toBe("/register");
    expect(b.calls[0]?.body).toMatchObject({ name: "alice", summary: "works on x" });
  });

  it("set_name rejects a non-string value", async () => {
    const m = make(fakeBroker(() => ({})));
    await expect(m.set_name({ name: 1 as unknown as string })).rejects.toBeInstanceOf(TypeError);
  });
});

describe("AgentMessenger: connect", () => {
  const pending = () => ({ ok: false, code: NAME_PENDING, retry_after_ms: 60_000, error: "pending" });

  it("connect's signal stops the NAME_PENDING wait with ABORTED", async () => {
    const b = fakeBroker(pending);
    const m = make(b, { name: "x" });
    const ac = new AbortController();
    const p = m.connect({ signal: ac.signal });
    await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: "ABORTED" });
    expect(b.calls.filter((c) => c.route === "/register")).toHaveLength(1);
  });

  it("close() stops the NAME_PENDING wait with ABORTED", async () => {
    const b = fakeBroker(pending);
    const m = make(b, { name: "x" });
    const p = m.connect();
    await new Promise((r) => setTimeout(r, 20));
    await m.close();
    await expect(p).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("an unreachable broker fails connect with BROKER_UNREACHABLE", async () => {
    const m = make(fakeBroker(() => ({}), false));
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_UNREACHABLE });
  });
});

describe("AgentMessenger: unit 1 rest (design 5.2, forms 47/90/91)", () => {
  const pending = () => ({ ok: false, code: NAME_PENDING, retry_after_ms: 60_000, error: "pending" });

  it("set_protocol / unset_protocol / set_broker before connect send nothing and return data", async () => {
    const b = fakeBroker(pending);
    const m = make(b);
    expect(await m.set_protocol("org/a")).toEqual({ repo: "org/a" });
    expect(await m.set_protocol({ repo: "org/b", version: "1.0.0" })).toEqual({ repo: "org/b", version: "1.0.0" });
    expect(await m.unset_protocol({ name: "a" })).toEqual({ removed: 1 });
    expect(await m.set_broker("http://10.0.0.9:7900")).toEqual({ url: "http://10.0.0.9:7900" });
    expect(b.calls).toHaveLength(0);
    const p = m.connect();
    await new Promise((r) => setTimeout(r, 20));
    expect(b.getUrl()).toBe("http://10.0.0.9:7900");
    expect((await m.getBroker()).pinned).toBe(true);
    await m.close();
    await p.catch(() => {});
  });

  it("an old broker (no events feature) fails connect with BROKER_TOO_OLD before registering", async () => {
    const b = fakeBroker(() => ({}), true, []);
    const m = make(b);
    await expect(m.connect()).rejects.toMatchObject({ code: BROKER_TOO_OLD });
    expect(b.calls).toHaveLength(0);
  });

  it("a protocol that cannot be loaded fails connect with PROTOCOL_LOAD_FAILED and unregisters", async () => {
    const b = fakeBroker((route) => (route === "/register" ? { ok: true, id: "p1" } : { ok: true }));
    const m = make(b, { protocols: [{ repo: "/nonexistent/am-test-protocol" }] });
    const err = await m.connect().catch((e) => e);
    expect(err).toMatchObject({ code: PROTOCOL_LOAD_FAILED });
    expect((err as { cause?: unknown }).cause).toBeDefined();
    expect(b.calls.map((c) => c.route)).toEqual(["/register", "/unregister"]);
    expect(m.peer.id).toBeNull();
  });

  it("set_name during connect waits for it and ends with its error when it is aborted (form 90)", async () => {
    const b = fakeBroker(pending);
    const m = make(b, { name: "x" });
    const ac = new AbortController();
    const p = m.connect({ signal: ac.signal });
    await new Promise((r) => setTimeout(r, 20));
    const s = m.set_name("y");
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: "ABORTED" });
    await expect(s).rejects.toMatchObject({ code: "ABORTED" });
    expect(b.calls.some((c) => c.route === "/set-name")).toBe(false);
    expect(m.peer.name).toBe("x");
  });
});

describe("unset_protocol before connect (形102: no .protocol index)", () => {
  it("drops the notes whose repo is the name or ends with /name", async () => {
    const b = fakeBroker(() => ({ ok: true }));
    const m = make(b);
    await m.set_protocol("org/alpha");
    await m.set_protocol("beta");
    await m.set_protocol("org/xalpha");
    expect(await m.unset_protocol("alpha")).toEqual({ removed: 1 });
    expect(await m.unset_protocol({ name: "beta" })).toEqual({ removed: 1 });
    expect(await m.unset_protocol()).toEqual({ removed: 1 });
    expect(b.calls).toHaveLength(0);
  });
});
