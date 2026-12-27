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
    await expect(m.set_name({ name: 1 as unknown as string })).rejects.toMatchObject({ name: "CodedError", code: "INVALID_ARGUMENT" });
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

describe("決25 (1): set_protocol / options.protocols take name and ref", () => {
  it("notes name and ref before connect; the same repo with another name is another note", async () => {
    const b = fakeBroker(() => ({ ok: true }));
    const m = make(b, { protocols: [{ repo: "org/defs", name: "alpha", ref: "main" }] });
    expect(await m.set_protocol({ repo: "org/defs", name: "beta", ref: "v2", version: "2.0.0" })).toEqual({ repo: "org/defs", version: "2.0.0", name: "beta", ref: "v2" });
    expect(await m.set_protocol({ repo: "org/defs", name: "alpha", ref: "dev" })).toEqual({ repo: "org/defs", name: "alpha", ref: "dev" });
    expect(m.protocols()).toEqual([]);
    expect(await m.unset_protocol("alpha")).toEqual({ removed: 1 });
    expect(await m.unset_protocol("beta")).toEqual({ removed: 1 });
    expect(b.calls).toHaveLength(0);
  });
});

describe("形96 (1): unset_protocol before connect matches a note naming an index entry by that name", () => {
  it("drops only the note whose index name matches; a named note is not matched by its repo", async () => {
    const b = fakeBroker(() => ({ ok: true }));
    const m = make(b);
    await m.set_protocol({ repo: "org/defs", name: "alpha" });
    await m.set_protocol({ repo: "org/defs", name: "beta" });
    await m.set_protocol("org/gamma");
    expect(await m.unset_protocol("defs")).toEqual({ removed: 0 }); // named notes go by their name, not the repo
    expect(await m.unset_protocol({ name: "alpha" })).toEqual({ removed: 1 });
    expect(await m.unset_protocol("gamma")).toEqual({ removed: 1 }); // an unnamed note still goes by its repo
    expect(await m.unset_protocol({ name: "beta" })).toEqual({ removed: 1 });
    expect(b.calls).toHaveLength(0);
  });

  it("connect loads the named entry of a local index repo", async () => {
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "f96-"));
    try {
      mkdirSync(join(dir, ".protocol"));
      writeFileSync(join(dir, ".protocol/protocol.json"), JSON.stringify({ protocols: [{ name: "one", path: "p/one" }, { name: "two", path: "p/two" }] }));
      for (const n of ["one", "two"]) {
        mkdirSync(join(dir, "p", n), { recursive: true });
        writeFileSync(join(dir, "p", n, "protocol.json"), JSON.stringify({ name: n, description: n, version: "1.0.0" }));
      }
      const b = fakeBroker((route) => (route === "/register" ? { id: "a" } : { ok: true }));
      const m = make(b, { protocols: [{ repo: dir, name: "two" }] });
      const p = m.connect();
      p.catch(() => {});
      const t0 = Date.now();
      while (!b.calls.some((x) => x.route === "/set-protocol") && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 10));
      const sp = b.calls.find((x) => x.route === "/set-protocol");
      expect((sp?.body as { name?: string } | undefined)?.name).toBe("two");
      // connect does not finish against this fake broker (no event stream): wait for step 5 instead
      while (m.protocols().length === 0 && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 10));
      // 決25 の段 (3): what connect loaded is read back, in the shape of loadProtocol; not reloaded
      expect(m.protocols()).toEqual([{ name: "two", version: "1.0.0", ref: "local", json: { name: "two", description: "two", version: "1.0.0" }, markdown: "" }]);
      writeFileSync(join(dir, "p", "two", "protocol.json"), JSON.stringify({ name: "two", description: "changed", version: "1.0.0" }));
      expect(m.protocols()[0].json.description).toBe("two");
      await m.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
