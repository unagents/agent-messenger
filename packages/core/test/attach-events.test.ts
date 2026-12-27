// form 109: attach on the events (setDefaultAction), the ToolSet's runner checks, close
import { describe, expect, it } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { AgentMessenger } from "../src/index.js";
import { attachTo, type AttachTarget } from "../src/attach.js";
import { CONFIRM_TOOL_DESCRIPTOR } from "../src/channel.js";
import { createToolSet, CALL_CANCELLED_TEXT, createToolRegistry } from "../src/tools/index.js";
import type { InboundMessage } from "../src/inbox.js";

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
type Name = "message" | "push" | "ping" | "peer_down";
type Handler = (e: InboundMessage, next: () => Promise<void>) => unknown;
type Action = (e: InboundMessage) => "keep" | "ack" | Promise<"keep" | "ack">;

function msg(id: number, mode: string, text = "hi"): InboundMessage {
  return { id, from_id: "p1", from_name: "peer", text, sent_at: "2026-12-02T00:00:00Z", mode, from_hostname: "", from_summary: "", from_cwd: "" } as InboundMessage;
}

/** A small stand-in of AgentMessenger's events: handlers (latest outermost) down to the default action, kept ids redelivered. */
function fakeTarget() {
  const handlers: Record<Name, Handler[]> = { message: [], push: [], ping: [], peer_down: [] };
  const defaults: Record<Name, Action> = { message: () => "keep", push: () => "keep", ping: () => "ack", peer_down: () => "keep" };
  const kept = new Map<number, InboundMessage>();
  const acked: number[] = [];
  const taken: (() => void)[] = [];
  const ackFns: ((id: number) => void)[] = [];
  const switchFns: (() => void)[] = [];
  const nameOf = (m: InboundMessage): Name => (m.mode === "push" ? "push" : m.mode === "ping" ? "ping" : m.mode === "peer_down" ? "peer_down" : "message");
  async function deliver(m: InboundMessage) {
    const name = nameOf(m);
    let keep = false;
    const call = async (i: number): Promise<void> => {
      if (i < 0) {
        if ((await defaults[name]({ ...m })) === "keep") keep = true;
        return;
      }
      await handlers[name][i](m, () => call(i - 1));
    };
    await call(handlers[name].length - 1);
    if (keep) kept.set(m.id, m);
    else {
      kept.delete(m.id);
      acked.push(m.id);
      for (const fn of ackFns) fn(m.id);
    }
  }
  const target: AttachTarget = {
    tools: createToolSet({ list: () => [], call: async () => ({ content: [{ type: "text", text: "ran" }] }) }),
    log: () => {},
    on: (n, h) => {
      handlers[n].push(h);
      return () => void handlers[n].splice(handlers[n].indexOf(h), 1);
    },
    setDefaultAction: (n, a) => {
      const prev = defaults[n];
      defaults[n] = a;
      return () => void (defaults[n] = prev);
    },
    redeliverKept: async () => {
      for (const m of [...kept.values()]) await deliver(m);
    },
    onTaken: (fn) => {
      taken.push(fn);
      return () => {};
    },
    onAcked: (fn) => {
      ackFns.push(fn);
      return () => {};
    },
    onBrokerSwitch: (fn) => {
      switchFns.push(fn);
      return () => {};
    },
    onStreamState: () => {},
    close: async () => {},
  };
  return { target, handlers, deliver, kept, acked, taken, switchFns };
}

async function attached() {
  const f = fakeTarget();
  const server = new Server({ name: "t", version: "0" }, { capabilities: {} });
  const sent: { method: string; params?: any }[] = [];
  server.notification = async (n: any) => void sent.push(n);
  const prevInit = () => void (initCalls.n += 1);
  const initCalls = { n: 0 };
  server.oninitialized = prevInit;
  const detach = attachTo(f.target, server, {});
  const extra = { signal: new AbortController().signal } as any;
  const confirm = async () => {
    server.oninitialized!();
    await tick();
    const token = sent.find((n) => n.params?.meta?.kind === "confirm")!.params.meta.token;
    await server.fallbackRequestHandler!({ method: "tools/call", params: { name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token } } } as any, extra);
  };
  const kinds = () => sent.filter((n) => n.method === "notifications/claude/channel").map((n) => n.params.meta.kind);
  return { ...f, server, sent, detach, confirm, kinds, initCalls, prevInit };
}

describe("attach on the events (form 109)", () => {
  it("attach adds a pass-through handler to the 4 events (not the inbox notifier)", async () => {
    const a = await attached();
    for (const n of ["message", "push", "ping", "peer_down"] as const) expect(a.handlers[n].length).toBe(1);
  });

  it("a push before the confirm is kept, and goes out once after it (form 109 (2)(3))", async () => {
    const a = await attached();
    await a.deliver(msg(1, "push", "early"));
    expect(a.kept.has(1)).toBe(true);
    expect(a.kinds()).toEqual([]);
    await a.confirm();
    expect(a.kinds().filter((k) => k === "message")).toEqual(["message"]);
    expect(a.acked).toContain(1);
    // a second redelivery does not notice it again (acknowledged, not kept)
    await a.target.redeliverKept();
    expect(a.kinds().filter((k) => k === "message").length).toBe(1);
  });

  it("an on() handler the program adds does not stop the channel notices", async () => {
    const a = await attached();
    await a.confirm();
    const seen: number[] = [];
    a.target.on("push", async (e, next) => {
      seen.push(e.id);
      await next();
    });
    await a.deliver(msg(2, "push"));
    expect(seen).toEqual([2]);
    expect(a.kinds()).toContain("message");
  });

  it("ping and peer_down before the confirm are kept and noticed once after it; pull messages are unread notices", async () => {
    const a = await attached();
    await a.deliver(msg(3, "ping"));
    await a.deliver(msg(4, "peer_down", JSON.stringify({ reason: "gone" })));
    await a.deliver(msg(5, "pull"));
    expect(a.kinds()).toEqual([]);
    await a.confirm();
    expect(a.kinds().sort()).toEqual(["confirm", "peer_down", "ping", "unread"].sort());
    expect(a.kept.has(5)).toBe(true); // left for check_messages
    await a.target.redeliverKept();
    expect(a.kinds().filter((k) => k === "unread").length).toBe(1);
  });

  it("N pull messages kept before the confirm give one unread notice after it (form 112 (2))", async () => {
    const a = await attached();
    for (const id of [11, 12, 13]) await a.deliver(msg(id, "pull", `m${id}`));
    await a.confirm();
    const unread = a.sent.filter((n) => n.params?.meta?.kind === "unread");
    expect(unread.length).toBe(1);
    expect(unread[0].params.content).toMatch(/^未読 3 件（最新 #\d+・.+・通知 \d+）。check_messages で読む$/);
    for (const id of [11, 12, 13]) expect(a.kept.has(id)).toBe(true);
    // a later one is its own notice, and the three are not noticed again
    await a.deliver(msg(14, "pull"));
    expect(a.sent.filter((n) => n.params?.meta?.kind === "unread").length).toBe(2);
    await a.target.redeliverKept();
    expect(a.sent.filter((n) => n.params?.meta?.kind === "unread").length).toBe(2);
  });

  it("close (the remover) puts back oninitialized, keeps the fallback, and cancels the confirm timer", async () => {
    const a = await attached();
    a.server.oninitialized!();
    expect(a.initCalls.n).toBe(1); // the earlier oninitialized is wrapped and called
    a.detach();
    await tick();
    expect(a.kinds()).toEqual([]); // the timer was cancelled: no confirm went out
    expect(a.server.oninitialized).toBe(a.prevInit);
    // form 112 (1): the fallback stays; tools/call goes to the runner without the gate
    const r = (await a.server.fallbackRequestHandler!({ method: "tools/call", params: { name: "whoami", arguments: {} } } as any, { signal: new AbortController().signal } as any)) as any;
    expect(r.content[0].text).toBe("ran");
  });

  it("after close, tools/call through the server is CLOSED (form 112 (1))", async () => {
    const m = new AgentMessenger({ log: () => {} });
    const server = new Server({ name: "t", version: "0" }, { capabilities: {} });
    await m.attach(server);
    await m.close();
    const r = (await server.fallbackRequestHandler!({ method: "tools/call", params: { name: "whoami", arguments: {} } } as any, { signal: new AbortController().signal } as any)) as any;
    expect(r.isError).toBe(true);
    expect(r.content[0].text.startsWith("CLOSED: ")).toBe(true);
  });
});

describe("the ToolSet's runner (form 109 (4), form 107 (1))", () => {
  it("before connect tools/call is NOT_CONNECTED, after close CLOSED", async () => {
    const m = new AgentMessenger({ log: () => {} });
    const r1 = await m.tools.call("whoami", {});
    expect(r1.content[0].text.startsWith("NOT_CONNECTED: ")).toBe(true);
    await m.close();
    const r2 = await m.tools.call("whoami", {});
    expect(r2.isError).toBe(true);
    expect(r2.content[0].text.startsWith("CLOSED: ")).toBe(true);
  });

  it("the cancel signal reaches the runner and the tool's handler", async () => {
    let got: AbortSignal | undefined;
    const ts = createToolSet({ list: () => [], call: async (_n, _a, o) => ((got = o?.signal), { content: [{ type: "text", text: "ok" }] }) });
    const ac = new AbortController();
    await ts.call("x", {}, { signal: ac.signal });
    expect(got).toBe(ac.signal);
    let ctxSignal: AbortSignal | undefined;
    const reg = createToolRegistry(
      { broker: { post: async () => ({}) } as any, peer: { id: "me" } as any, inbox: {} as any },
      [{ name: "t", description: "t", inputSchema: { type: "object", properties: {} }, requiresRegistration: false, handler: async (_a, ctx) => ((ctxSignal = ctx.signal), { content: [{ type: "text", text: "ok" }] }) }]
    );
    const ac2 = new AbortController();
    await reg.call("t", {}, { signal: ac2.signal });
    expect(ctxSignal).toBe(ac2.signal);
    ac2.abort();
    const r = await reg.call("t", {}, { signal: ac2.signal });
    expect(r.content[0].text).toBe(CALL_CANCELLED_TEXT);
  });
});

describe("attach fixes of form 114 (4)(5)", () => {
  it("(4) pruning the noticed ids keeps the unread count", async () => {
    const a = await attached();
    await a.confirm();
    const n = 1005; // past the noticed limit (1000)
    for (let i = 1; i <= n; i++) await a.deliver(msg(i, "pull"));
    const unread = a.sent.filter((x) => x.params?.meta?.kind === "unread");
    expect(unread.length).toBe(n);
    expect(unread[unread.length - 1].params.meta.count).toBe(String(n));
    // a pruned one redelivered is not noticed again
    await a.target.redeliverKept();
    expect(a.sent.filter((x) => x.params?.meta?.kind === "unread").length).toBe(n);
  });

  it("(5) initialized twice gives one confirm", async () => {
    const a = await attached();
    a.server.oninitialized!();
    a.server.oninitialized!();
    await tick();
    expect(a.kinds().filter((k) => k === "confirm")).toEqual(["confirm"]);
    expect(a.initCalls.n).toBe(2);
  });
});

describe("form 114 (6): a cancelled check_messages", () => {
  it("puts back what it took when the cancel came while it took them", async () => {
    const { TOOL_DEFS } = await import("../src/tools/defs.js");
    const def = TOOL_DEFS.find((d) => d.name === "check_messages")!;
    const ac = new AbortController();
    const restored: InboundMessage[][] = [];
    const taken = [msg(7, "pull", "keep me")];
    const inbox = {
      checkMessages: async () => {
        ac.abort(); // the cancel arrives while the messages are taken
        return taken;
      },
      restore: (l: InboundMessage[]) => void restored.push(l),
    };
    const r = await def.handler({}, { inbox, signal: ac.signal } as any);
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe(CALL_CANCELLED_TEXT);
    expect(restored).toEqual([taken]);
  });
});

describe("M2 decision 2: a pull that comes while the kept ones are redelivered after the confirm", () => {
  it("joins the one unread notice of the kept ones (form 112 (2))", async () => {
    const a = await attached();
    await a.deliver(msg(1, "pull"));
    await a.deliver(msg(2, "pull"));
    expect(a.kinds().filter((k) => k === "unread")).toEqual([]);
    // during the redelivery (inside the confirm's batch) a new pull arrives
    let during: Promise<void> | null = null;
    let confirmed = false;
    a.target.on("message", async (e, next) => {
      if (confirmed && e.id === 1 && !during) {
        during = a.deliver(msg(3, "pull"));
        await tick(10);
      }
      await next();
    });
    confirmed = true;
    await a.confirm();
    await during;
    await tick();
    const unread = a.sent.filter((n) => n.params?.meta?.kind === "unread");
    expect(unread.map((n) => n.params.meta.count)).toEqual(["3"]);
  });
});
