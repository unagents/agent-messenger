/**
 * core stage 2, S2-6 unit 3 (design 5.16, 6.5): on('message' | 'push' | 'ping' | 'peer_down') with next(), the stacked
 * handlers' order, the default actions without attach and when a message is acknowledged; setDefaultAction (the seam
 * attach uses). A fake broker client and a tiny /events server (hello only; the hello makes core fetch).
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { AgentMessenger } from "../../core/src/index.js";
import type { InboundMessage } from "../../core/src/index.js";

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

const msg = (id: number, mode: string) => ({ id, from_id: "b1", from_name: "bob", to_id: "me", text: `t${id}`, mode, sent_at: "2026-12-01T00:00:00Z", delivered: 1 });
const ALL = [msg(1, "pull"), msg(2, "push"), msg(3, "ping"), msg(4, "peer_down")];

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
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
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        for (const x of socks) x.destroy();
        server.close(() => r());
      })
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** /poll-messages hands `ALL` once; every acknowledge is recorded. */
async function setup() {
  const url = await helloServer();
  const acked: number[] = [];
  let polled = false;
  const b = {
    setUrl: () => {},
    getUrl: () => url,
    health: async () => ({ status: "ok", features: ["events"] }),
    post: async (route: string, body: { message_ids?: number[] }) => {
      if (route === "/register") return { id: "me" };
      if (route === "/list-peers") return [];
      if (route === "/poll-messages") {
        const out = polled ? [] : ALL;
        polled = true;
        return { messages: out };
      }
      if (route === "/get-buffered-messages") return { messages: [] };
      if (route === "/acknowledge-messages") acked.push(...(body.message_ids ?? []));
      return { ok: true };
    },
  };
  const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 2000 } });
  cleanups.unshift(() => m.close());
  return { m, acked, isPolled: () => polled };
}

describe("on(message events) without attach (design 5.16)", () => {
  it("a handler that does not call next() takes the message (acknowledged); the other events keep their defaults", async () => {
    const { m, acked } = await setup();
    const got: InboundMessage[] = [];
    m.on("message", (e) => {
      got.push(e);
    });
    await m.connect();
    await until(() => acked.includes(1) && acked.includes(3));
    expect(got.map((e) => e.id)).toEqual([1]);
    // push / peer_down: unread (not acknowledged) until check_messages takes them; ping: dropped and acknowledged
    expect(acked).not.toContain(2);
    expect(acked).not.toContain(4);
    const { messages } = await m.check_messages();
    expect(messages.map((e) => e.id).sort()).toEqual([2, 4]);
    expect(acked).toEqual(expect.arrayContaining([2, 4]));
  });

  it("next() runs the default action: a message stays unread for check_messages", async () => {
    const { m, acked } = await setup();
    const seen: number[] = [];
    m.on("message", async (e, next) => {
      seen.push(e.id);
      await next();
    });
    await m.connect();
    await until(() => seen.length === 1 && acked.includes(3));
    await tick(50);
    expect(acked).not.toContain(1);
    const { messages } = await m.check_messages();
    expect(messages.map((e) => e.id)).toContain(1);
    expect(acked).toContain(1);
  });

  it("stacked handlers: the later is outside, next() calls the earlier one", async () => {
    const { m, acked } = await setup();
    const order: string[] = [];
    m.on("push", () => {
      order.push("first");
    });
    m.on("push", async (_e, next) => {
      order.push("second");
      await next();
    });
    await m.connect();
    await until(() => acked.includes(2));
    expect(order).toEqual(["second", "first"]);
  });

  it("off() removes a handler; with none left the event falls back to the default", async () => {
    const { m, acked } = await setup();
    const h = () => {};
    const offPing = m.on("ping", h);
    offPing();
    m.on("peer_down", () => {});
    await m.connect();
    await until(() => acked.includes(4) && acked.includes(3));
    expect(acked).not.toContain(1);
  });

  it("a throwing handler leaves the message and gets it again on the timer", async () => {
    const { m, acked } = await setup();
    let n = 0;
    m.on("message", () => {
      n++;
      if (n === 1) throw new Error("not yet");
    });
    await m.connect();
    await until(() => n >= 2, 4000);
    await until(() => acked.includes(1));
  });

  it("setDefaultAction (attach's seam) replaces the innermost action", async () => {
    const { m, acked } = await setup();
    const written: number[] = [];
    m.setDefaultAction("push", (e) => {
      written.push(e.id);
      return "ack";
    });
    m.on("push", (_e, next) => next());
    await m.connect();
    await until(() => acked.includes(2));
    expect(written).toEqual([2]);
  });
});

describe("redeliverKept (attach's seam, form 106 (3)(4))", () => {
  it("what the default actions kept before the confirm goes out again, in order, after it", async () => {
    const { m, acked } = await setup();
    let confirmed = false;
    const out: number[] = [];
    for (const name of ["message", "push", "peer_down"] as const) {
      m.setDefaultAction(name, (e) => {
        if (!confirmed) return "keep";
        out.push(e.id);
        return "ack";
      });
      m.on(name, (_e, next) => next());
    }
    await m.connect();
    await until(() => acked.includes(3));
    await tick(50);
    expect(out).toEqual([]);
    expect(acked).not.toContain(1);
    confirmed = true;
    await m.redeliverKept();
    expect(out).toEqual([1, 2, 4]);
    expect(acked).toEqual(expect.arrayContaining([1, 2, 4]));
    expect((await m.check_messages()).messages).toEqual([]);
  });

  it("called while a dispatch runs: it waits for it, then hands out what was kept (also kept during the run)", async () => {
    const { m, acked } = await setup();
    let confirmed = false;
    const out: number[] = [];
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let pushSeen = false;
    m.setDefaultAction("message", (e) => {
      if (!confirmed) return "keep";
      out.push(e.id);
      return "ack";
    });
    m.on("message", (_e, next) => next());
    m.on("push", async () => {
      pushSeen = true;
      await gate;
    });
    await m.connect();
    await until(() => pushSeen);
    confirmed = true;
    let done = false;
    const p = m.redeliverKept().then(() => (done = true));
    await tick(50);
    expect(done).toBe(false);
    release();
    await p;
    expect(out).toEqual([1]);
    await until(() => acked.includes(1));
  });

  it("a message kept again stays unread for check_messages; no handler: nothing is handed out", async () => {
    const { m, acked } = await setup();
    let calls = 0;
    m.setDefaultAction("message", () => {
      calls++;
      return "keep";
    });
    const off = m.on("message", (_e, next) => next());
    await m.connect();
    await until(() => calls === 1 && acked.includes(3));
    await m.redeliverKept();
    expect(calls).toBe(2);
    expect(acked).not.toContain(1);
    off();
    await m.redeliverKept();
    expect(calls).toBe(2);
    expect((await m.check_messages()).messages.map((e) => e.id)).toContain(1);
    expect(acked).toContain(1);
  });
});

describe("the copy onMessage(h) is in the same stack as on() (design 5.16)", () => {
  it("h takes the message (acknowledged, not returned again by check_messages) even with an on() that keeps", async () => {
    const { m, acked } = await setup();
    const got: number[] = [];
    m.on("message", (_e, next) => next());
    m.onMessage((e) => {
      got.push(e.id);
    });
    await m.connect();
    await until(() => [1, 2, 3, 4].every((id) => acked.includes(id)));
    expect(got.sort()).toEqual([1, 2, 3, 4]);
    expect((await m.check_messages()).messages).toEqual([]);
  });
});
