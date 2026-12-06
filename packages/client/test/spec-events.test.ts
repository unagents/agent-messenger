/**
 * inbound-events spec (openspec publish-core-module, inbound-events.md) scenarios, through AgentMessenger with a fake
 * broker client and a tiny /events server. Scenario numbers follow the spec's order:
 *  1 起動の前に on する   2 外す   3 attach して message を定義しない   4 attach して push を定義しない
 *  5 attach して ping を定義しない   6 attach して peer_down を定義しない   7 attach していない
 *  8 色々届く   9 next を呼ぶ   10 next を呼ばない   11 重ねた順   12 handler が成功する
 *  13 handler が失敗する   14 順に呼ぶ   15 起動の後に流れが切れる   16 keepalive は出さない
 * (this file: 1, 6, 7, 8, 10, 11, 14, 15, 16; 5 and 13 are left out: they differ from the spec, see the report)
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { AgentMessenger } from "../../core/src/index.js";
import { CONFIRM_TOOL_DESCRIPTOR } from "../../core/src/channel.js";

const noLog = () => {};
const cfgEnv = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off" };
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await tick(10);
  }
}

const msg = (id: number, mode: string, text = `t${id}`) => ({ id, from_id: "b1", from_name: "bob", to_id: "me", text, mode, sent_at: "2026-12-01T00:00:00Z", delivered: 1 });
const ALL = [msg(1, "pull"), msg(2, "push"), msg(3, "ping"), msg(4, "peer_down")];

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

/** /events: hello, then whatever `send` writes; `drop` cuts every connection */
async function eventsServer() {
  const socks = new Set<Socket>();
  const server = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => {
      s.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
      s.write(chunk({ type: "hello", broker_id: "f", version: "0", server_time: "2026-12-01T00:00:00Z", keepalive_ms: 60000 }));
    });
  });
  const chunk = (o: unknown) => {
    const t = JSON.stringify(o) + "\n";
    return `${Buffer.byteLength(t).toString(16)}\r\n${t}\r\n`;
  };
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        for (const x of socks) x.destroy();
        server.close(() => r());
      })
  );
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    send: (o: unknown) => {
      for (const x of socks) x.write(chunk(o));
    },
    drop: () => {
      for (const x of socks) x.destroy();
      socks.clear();
    },
  };
}

/** /poll-messages hands `initial` once; every request and every acknowledge is recorded */
async function setup(initial: ReturnType<typeof msg>[] = ALL) {
  const srv = await eventsServer();
  const acked: number[] = [];
  const calls: string[] = [];
  let polled = false;
  const b = {
    setUrl: () => {},
    getUrl: () => srv.url,
    health: async () => ({ status: "ok", features: ["events"] }),
    post: async (route: string, body: { message_ids?: number[] }) => {
      calls.push(route);
      if (route === "/register") return { id: "me" };
      if (route === "/list-peers") return [];
      if (route === "/poll-messages") {
        const out = polled ? [] : initial;
        polled = true;
        return { messages: out };
      }
      if (route === "/get-buffered-messages") return { messages: [] };
      if (route === "/acknowledge-messages") acked.push(...(body.message_ids ?? []));
      return { ok: true };
    },
  };
  const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 2000, reconnectMinMs: 30, reconnectMaxMs: 30 } });
  cleanups.unshift(() => m.close());
  return { m, srv, acked, calls, isPolled: () => polled };
}

/** setup() with an SDK Server attached (channel on) and an SDK Client that records the channel notices */
async function attached(initial?: ReturnType<typeof msg>[]) {
  const s = await setup(initial);
  const server = new Server({ name: "t", version: "0" }, { capabilities: {}, instructions: s.m.instructions() });
  await s.m.attach(server);
  const notes: { method: string; params?: any }[] = [];
  const client = new Client({ name: "c", version: "0" });
  client.fallbackNotificationHandler = async (n) => void notes.push(n as any);
  const [a, bb] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(bb);
  cleanups.unshift(() => client.close().catch(() => {}));
  const channel = () => notes.filter((n) => n.method === "notifications/claude/channel");
  const kinds = () => channel().map((n) => n.params.meta.kind as string);
  const confirm = async () => {
    await until(() => kinds().includes("confirm"), 3000);
    const token = channel().find((n) => n.params.meta.kind === "confirm")!.params.meta.token;
    const r = await client.callTool({ name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token } });
    expect(r.isError).toBeUndefined();
  };
  return { ...s, channel, kinds, confirm };
}

describe("scenario 1: 起動の前に on する", () => {
  it("on() sends nothing to the broker; a pull message after connect() reaches the handler", async () => {
    const { m, calls } = await setup();
    const got: number[] = [];
    m.on("message", (e) => {
      got.push(e.id);
    });
    m.on("state", () => {});
    expect(calls).toEqual([]);
    await tick(50);
    expect(calls).toEqual([]);
    await m.connect();
    expect(calls.length).toBeGreaterThan(0);
    await until(() => got.length > 0);
    expect(got).toEqual([1]);
  });
});

describe("scenario 6: attach して peer_down を定義しない", () => {
  it("is not counted as unread, is noticed as kind=peer_down after the confirm and acknowledged then", async () => {
    const a = await attached([msg(4, "peer_down", JSON.stringify({ reason: "gone" }))]);
    await a.m.connect();
    await until(() => a.isPolled());
    await tick(100);
    expect(a.acked).not.toContain(4); // kept until the confirm
    expect(a.kinds().filter((k) => k !== "confirm")).toEqual([]);
    await a.confirm();
    await until(() => a.kinds().includes("peer_down"));
    await until(() => a.acked.includes(4));
    expect(a.kinds()).not.toContain("unread");
    expect((await a.m.check_messages()).messages).toEqual([]);
  });
});

describe("scenario 7: attach していない", () => {
  it("with no event defined: pull / push / peer_down stay unread for check_messages, ping is dropped (acknowledged)", async () => {
    const { m, acked } = await setup();
    await m.connect();
    await until(() => acked.includes(3));
    await tick(50);
    expect(acked).toEqual([3]);
    const { messages } = await m.check_messages();
    expect(messages.map((e) => e.id).sort()).toEqual([1, 2, 4]);
    expect(messages.map((e) => e.id)).not.toContain(3);
    expect(acked.sort()).toEqual([1, 2, 3, 4]);
    expect((await m.check_messages()).messages).toEqual([]);
  });
});

describe("scenario 8: 色々届く", () => {
  it("no /send-message without attach (pull, push, ping, peer_down all arrive)", async () => {
    const { m, acked, calls } = await setup();
    await m.connect();
    await until(() => acked.includes(3));
    await m.check_messages();
    expect(calls).toContain("/poll-messages");
    expect(calls.filter((r) => r === "/send-message")).toEqual([]);
  });

  it("no /send-message with attach either, before and after the confirm", async () => {
    const a = await attached();
    await a.m.connect();
    await until(() => a.isPolled());
    await tick(100);
    await a.confirm();
    await until(() => a.kinds().includes("ping") && a.kinds().includes("peer_down"));
    await a.m.check_messages();
    expect(a.calls.filter((r) => r === "/send-message")).toEqual([]);
  });
});

describe("scenario 10: next を呼ばない", () => {
  it("with attach, a message whose handler skips next() gives no unread notice, before or after the confirm", async () => {
    const a = await attached([msg(1, "pull")]);
    const seen: number[] = [];
    a.m.on("message", (e) => {
      seen.push(e.id);
    });
    await a.m.connect();
    await until(() => a.acked.includes(1));
    expect(a.kinds()).not.toContain("unread");
    await a.confirm();
    await tick(150);
    expect(a.kinds()).not.toContain("unread");
    expect(seen.length).toBeGreaterThan(0);
    expect((await a.m.check_messages()).messages).toEqual([]);
  });
});

describe("scenario 11: 重ねた順", () => {
  it("message: b is called first, b's next() calls a, a's next() calls the default action", async () => {
    const { m, acked } = await setup([msg(1, "pull")]);
    const order: string[] = [];
    m.setDefaultAction("message", (e) => {
      order.push(`default:${e.id}`);
      return "ack";
    });
    m.on("message", async (_e, next) => {
      order.push("a");
      await next();
    });
    m.on("message", async (_e, next) => {
      order.push("b");
      await next();
    });
    await m.connect();
    await until(() => acked.includes(1));
    expect(order).toEqual(["b", "a", "default:1"]);
  });

  it("message: a's next() is not called by b → neither a nor the default action runs", async () => {
    const { m, acked } = await setup([msg(1, "pull")]);
    const order: string[] = [];
    m.setDefaultAction("message", () => {
      order.push("default");
      return "ack";
    });
    m.on("message", () => {
      order.push("a");
    });
    m.on("message", () => {
      order.push("b");
    });
    await m.connect();
    await until(() => acked.includes(1));
    expect(order).toEqual(["b"]);
  });
});

describe("scenario 14: 順に呼ぶ", () => {
  it("the second message's handler starts only after the first one's handler has finished", async () => {
    const { m, acked } = await setup([msg(1, "pull"), msg(2, "pull")]);
    const log: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    m.on("message", async (e) => {
      log.push(`start${e.id}`);
      if (e.id === 1) await gate;
      log.push(`end${e.id}`);
    });
    await m.connect();
    await until(() => log.includes("start1"));
    await tick(150);
    expect(log).toEqual(["start1"]);
    release();
    await until(() => acked.includes(1) && acked.includes(2));
    expect(log).toEqual(["start1", "end1", "start2", "end2"]);
  });
});

describe("scenario 15: 起動の後に流れが切れる", () => {
  it("state gets reconnecting; there is no `error` event; no state handler → nothing thrown", async () => {
    const { m, srv } = await setup([]);
    const seen: string[] = [];
    const errs: unknown[] = [];
    process.on("unhandledRejection", (e) => errs.push(e));
    const onErr = (e: unknown) => errs.push(e);
    process.on("uncaughtException", onErr);
    try {
      expect(() => m.on("error" as never, (() => {}) as never)).toThrow(TypeError);
      const off = m.on("state", (e) => {
        seen.push(e.state);
      });
      await m.connect();
      srv.drop();
      await until(() => seen.includes("reconnecting"));
      off();
      // no state handler left: a second loss must not throw
      await until(() => m.state().state === "connected");
      srv.drop();
      await until(() => m.state().state === "reconnecting");
      await tick(100);
      expect(errs).toEqual([]);
    } finally {
      process.off("uncaughtException", onErr);
      process.removeAllListeners("unhandledRejection");
    }
  });
});

describe("scenario 16: keepalive は出さない", () => {
  it("keepalive calls no handler (message events nor state); hello and bye do not become events either", async () => {
    const { m, srv, acked } = await setup([]);
    const called: string[] = [];
    for (const n of ["message", "push", "ping", "peer_down"] as const) {
      m.on(n, (e) => {
        called.push(`${n}:${e.id}`);
      });
    }
    const states: string[] = [];
    m.on("state", (e) => {
      states.push(e.state);
    });
    await m.connect();
    const before = states.length;
    srv.send({ type: "keepalive" });
    srv.send({ type: "keepalive" });
    await tick(200);
    expect(called).toEqual([]);
    expect(states.length).toBe(before); // keepalive is not even a state change
    expect(m.state().state).toBe("connected");
    // hello (the handshake) and bye reach none of the message-event handlers; nothing was acknowledged
    srv.send({ type: "bye", reason: "shutdown" });
    await until(() => states.includes("reconnecting"));
    await until(() => m.state().state === "connected");
    expect(called).toEqual([]);
    expect(acked).toEqual([]);
  });
});
