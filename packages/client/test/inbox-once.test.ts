/**
 * Review fixes (channel-push-revfix): a message reaches the conversation exactly once.
 * 1: a push that arrived before the channel confirm is pushed + acked after confirm, not returned again by check_messages.
 * 2: concurrent fetches (event, check_messages, fetchPending) are serialized; ping / peer_down / push are told once.
 * 3: an unread notice sent after confirm counts as notified (the next fetch does not repeat it).
 */
import { describe, expect, it } from "vitest";
import { createInbox } from "../../core/src/inbox.js";
import type { Notifier } from "../../core/src/inbox.js";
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
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const strip = (r: Row) => ({ id: r.id, from_id: r.from_id, from_name: r.from_name, to_id: r.to_id, text: r.text, mode: r.mode, sent_at: r.sent_at });
  return {
    rows,
    add(text: string, mode: string) {
      rows.push({ id: next++, from_id: "p-bob", from_name: "bob", to_id: "p-me", text, mode, sent_at: "2026-12-01T00:00:00Z", delivered: true, acked: false });
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async post(path: string, body: any): Promise<any> {
      await tick();
      if (path === "/poll-messages") {
        const out = rows.filter((r) => !r.delivered && !r.acked);
        for (const r of out) r.delivered = true;
        return { messages: out.map(strip) };
      }
      if (path === "/get-buffered-messages") return { messages: rows.filter((r) => r.delivered && !r.acked).map(strip) };
      if (path === "/acknowledge-messages") {
        for (const r of rows) if (body.message_ids.includes(r.id)) r.acked = true;
        return { ok: true };
      }
      if (path === "/list-peers") return [];
      throw new Error(path);
    },
  };
}

function setup(notifier: Notifier) {
  const broker = fakeBroker();
  const inbox = createInbox({
    broker: broker as never,
    peer: { id: "p-me", cwd: "/", gitRoot: null } as never,
    log: () => {},
    notifier,
  });
  return { broker, inbox };
}

function countingNotifier() {
  const told: { kind: string; id?: number; count?: number }[] = [];
  const n: Notifier = {
    async unread(latest, count) {
      told.push({ kind: "unread", id: latest.id as unknown as number, count });
      return true;
    },
    async ping(e) {
      told.push({ kind: "ping", id: e.id as unknown as number });
    },
    async peerDown(e) {
      told.push({ kind: "peer_down", id: e.id as unknown as number });
    },
    async push(e) {
      told.push({ kind: "push", id: e.id as unknown as number });
      return true;
    },
  };
  return { n, told };
}

describe("revfix 1+3: what arrived before the channel confirm", () => {
  function gated() {
    const sent: ChannelEvent[] = [];
    const gate = createChannelGate({ send: async (ev) => void sent.push(ev), log: () => {}, onGiveUp: () => {}, newToken: () => "t1" });
    return { gate, sent };
  }
  const ok = async () => ({ content: [{ type: "text" as const, text: "real" }] });

  it("a push received before confirm is pushed once after confirm, acked, and not returned by check_messages", async () => {
    const { gate, sent } = gated();
    const { broker, inbox } = setup(gate.notifier);
    await gate.start();
    broker.add("hello", "push");
    await inbox.poll(true);
    expect(sent.map((e) => e.meta.kind)).toEqual(["confirm"]);
    await gate.call("confirm_channel", { token: "t1" }, ok);
    expect(sent.filter((e) => e.meta.kind === "message").map((e) => e.content)).toEqual(["hello"]);
    expect(broker.rows[0].acked).toBe(true);
    expect(await inbox.checkMessages()).toEqual([]);
    await inbox.poll(true);
    expect(sent.filter((e) => e.meta.kind === "message")).toHaveLength(1);
    expect(sent.filter((e) => e.meta.kind === "unread")).toHaveLength(0);
  });

  it("an unread notice sent on confirm is recorded: the next fetch does not repeat it", async () => {
    const { gate, sent } = gated();
    const { broker, inbox } = setup(gate.notifier);
    await gate.start();
    broker.add("note", "pull");
    await inbox.poll(true);
    await gate.call("confirm_channel", { token: "t1" }, ok);
    expect(sent.filter((e) => e.meta.kind === "unread")).toHaveLength(1);
    await inbox.poll(true);
    expect(sent.filter((e) => e.meta.kind === "unread")).toHaveLength(1);
    const got = await inbox.checkMessages();
    expect(got.map((m) => m.text)).toEqual(["note"]);
  });
});

describe("revfix 2: concurrent fetches tell each message once", () => {
  it("ping / peer_down / push with two event fetches and a check_messages in flight", async () => {
    const { n, told } = countingNotifier();
    const { broker, inbox } = setup(n);
    broker.add("task", "ping");
    broker.add(JSON.stringify({ reason: "timeout" }), "peer_down");
    broker.add("hi", "push");
    await Promise.all([inbox.poll(true), inbox.poll(true), inbox.checkMessages(), inbox.poll(true)]);
    await inbox.poll(true);
    expect(told.filter((t) => t.kind === "ping")).toHaveLength(1);
    expect(told.filter((t) => t.kind === "peer_down")).toHaveLength(1);
    const pushes = told.filter((t) => t.kind === "push").length;
    expect(pushes).toBeLessThanOrEqual(1);
  });

  it("a push acked by one fetch is not picked up again by the other", async () => {
    const { n, told } = countingNotifier();
    const { broker, inbox } = setup(n);
    broker.add("hi", "push");
    await Promise.all([inbox.poll(true), inbox.poll(true)]);
    await inbox.poll(true);
    expect(told.filter((t) => t.kind === "push")).toHaveLength(1);
    expect(await inbox.checkMessages()).toEqual([]);
  });

  it("checkMessages called inside an onMessage handler finishes (no deadlock)", async () => {
    const { n } = countingNotifier();
    const { broker, inbox } = setup(n);
    let inner: number[] | null = null;
    inbox.onMessage(async () => {
      if (inner) return;
      inner = (await inbox.checkMessages()).map((m) => m.id as unknown as number);
    });
    broker.add("a", "pull");
    broker.add("b", "pull");
    const done = inbox.poll(true).then(() => "done");
    const timeout = new Promise((r) => setTimeout(() => r("timeout"), 1000));
    expect(await Promise.race([done, timeout])).toBe("done");
    // like 0.12: the inner call returns what is buffered (the message being handled included) and acknowledges it
    expect(inner).toEqual([1, 2]);
    expect(broker.rows.every((r) => r.acked)).toBe(true);
  });
});
