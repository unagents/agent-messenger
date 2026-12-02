/**
 * core stage 2, unit 1 (design 5.2, 6.5 "name and before connect"): AgentMessenger notes set_* before connect (nothing
 * to the broker), registers with the noted values, connect's signal / close() stop a NAME_PENDING wait with ABORTED,
 * and the startup failure carries a code. A fake broker client (no process, no socket).
 */
import { NAME_PENDING } from "@unagents/messenger-protocol";
import { describe, expect, it } from "vitest";
import { AgentMessenger, BROKER_UNREACHABLE } from "../../core/src/index.js";

const noLog = () => {};
const cfgEnv = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off" };

function fakeBroker(answer: (route: string, body: unknown) => unknown, healthy = true) {
  const calls: { route: string; body: unknown }[] = [];
  let url = "";
  return {
    calls,
    setUrl: (u: string) => {
      url = u;
    },
    getUrl: () => url,
    health: async () => (healthy ? { status: "ok", features: ["events"] } : null),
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
