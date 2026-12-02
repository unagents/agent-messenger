/**
 * Review 2 fixes (channel-push-rev2fix).
 * 1: a message buffered while a handler is running is handed over without waiting for the next event;
 *    a handler failure is retried on a timer (1 s, backing off) without the next event.
 * 4: an acknowledge that failed is retried on the next fetch.
 */
import { describe, expect, it } from "vitest";
import { createInbox } from "../../core/src/inbox.js";
import { createChannelGate, type ChannelEvent } from "../src/hosts/stdio.js";

interface Row {
  id: number;
  from_id: string;
  from_name: string;
  to_id: string;
  text: string;
  mode: string;
  sent_at: string;
  delivered: boolean;
  acked: boolean;
}

function fakeBroker() {
  const rows: Row[] = [];
  let next = 1;
  const ackCalls: number[][] = [];
  const state = { failAcks: 0 };
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const strip = (r: Row) => ({ id: r.id, from_id: r.from_id, from_name: r.from_name, to_id: r.to_id, text: r.text, mode: r.mode, sent_at: r.sent_at });
  return {
    rows,
    ackCalls,
    state,
    add(text: string, mode: string) {
      rows.push({ id: next++, from_id: "p-bob", from_name: "bob", to_id: "p-me", text, mode, sent_at: "2026-12-01T00:00:00Z", delivered: true, acked: false });
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async post(path: string, body: any): Promise<any> {
      await tick();
      if (path === "/poll-messages") return { messages: [] };
      if (path === "/get-buffered-messages") return { messages: rows.filter((r) => r.delivered && !r.acked).map(strip) };
      if (path === "/acknowledge-messages") {
        ackCalls.push(body.message_ids.slice());
        if (state.failAcks > 0) {
          state.failAcks--;
          throw new Error("ack failed");
        }
        for (const r of rows) if (body.message_ids.includes(r.id)) r.acked = true;
        return { ok: true };
      }
      if (path === "/list-peers") return [];
      throw new Error(path);
    },
  };
}

function setup() {
  const broker = fakeBroker();
  const inbox = createInbox({
    broker: broker as never,
    peer: { id: "p-me", cwd: "/", gitRoot: null } as never,
    log: () => {},
  });
  return { broker, inbox };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("rev2 1: dispatch overlap", () => {
  it("hands over a message buffered while the handler was awaiting, without another event", async () => {
    const { broker, inbox } = setup();
    const got: string[] = [];
    let release: () => void = () => {};
    const blocker = new Promise<void>((r) => (release = r));
    inbox.onMessage(async (m) => {
      got.push(m.text);
      if (m.text === "a") await blocker;
    });
    broker.add("a", "pull");
    const first = inbox.poll(true);
    await sleep(30);
    expect(got).toEqual(["a"]);
    broker.add("b", "pull");
    await inbox.poll(true); // returns while the first dispatch is still in the handler
    release();
    await first;
    await sleep(30);
    expect(got).toEqual(["a", "b"]);
    expect(broker.rows.every((r) => r.acked)).toBe(true);
    inbox.stop();
  });

  it("retries a failed handler on a timer without another event", async () => {
    const { broker, inbox } = setup();
    const got: string[] = [];
    let fail = true;
    inbox.onMessage((m) => {
      got.push(m.text);
      if (fail) {
        fail = false;
        throw new Error("boom");
      }
    });
    broker.add("a", "pull");
    await inbox.poll(true);
    expect(got).toEqual(["a"]);
    expect(broker.rows[0].acked).toBe(false);
    await sleep(1400);
    expect(got).toEqual(["a", "a"]);
    expect(broker.rows[0].acked).toBe(true);
    inbox.stop();
  });

  it("stop() clears the retry timer", async () => {
    const { broker, inbox } = setup();
    const got: string[] = [];
    inbox.onMessage((m) => {
      got.push(m.text);
      throw new Error("boom");
    });
    broker.add("a", "pull");
    await inbox.poll(true);
    inbox.stop();
    await sleep(1400);
    expect(got).toEqual(["a"]);
  });
});

describe("rev2 2: order right after the channel confirm", () => {
  it("a push fetched while the confirm flushes comes after the held ones, and the old push is not counted unread", async () => {
    const sent: ChannelEvent[] = [];
    const gate = createChannelGate({
      send: async (ev) => {
        await sleep(15);
        sent.push(ev);
      },
      log: () => {},
      onGiveUp: () => {},
      newToken: () => "t1",
    });
    const broker = fakeBroker();
    const inbox = createInbox({
      broker: broker as never,
      peer: { id: "p-me", cwd: "/", gitRoot: null } as never,
      log: () => {},
      notifier: gate.notifier,
    });
    await gate.start();
    broker.add("tick", "ping");
    broker.add("old", "push");
    await inbox.poll(true);
    const ok = async () => ({ content: [{ type: "text" as const, text: "real" }] });
    const confirming = gate.call("confirm_channel", { token: "t1" }, ok);
    await sleep(5);
    broker.add("new", "push");
    const polling = inbox.poll(true);
    await confirming;
    await polling;
    const kinds = sent.filter((e) => e.meta.kind !== "confirm").map((e) => (e.meta.kind === "message" ? e.content : e.meta.kind));
    expect(kinds).toEqual(["ping", "old", "new"]);
    inbox.stop();
  });
});

describe("rev2 4: failed acknowledge", () => {
  it("retries a failed acknowledge on the next fetch", async () => {
    const { broker, inbox } = setup();
    inbox.onMessage(() => {});
    broker.add("a", "pull");
    broker.state.failAcks = 1;
    await inbox.poll(true);
    expect(broker.rows[0].acked).toBe(false);
    await inbox.poll(true);
    expect(broker.rows[0].acked).toBe(true);
    inbox.stop();
  });
});
