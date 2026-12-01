/**
 * Messages that arrive before the channel confirm (design 4 章): a held push is acked and leaves the buffer once it
 * is shown, so its text shows up once (not again in the unread count nor in check_messages); a held pull gives one
 * unread notice after confirm and is acked when check_messages reads it.
 */
import { describe, expect, it } from "vitest";
import { createChannelGate, type ChannelEvent } from "../src/hosts/stdio.js";
import { createInbox } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

type Msg = { id: number; from_id: string; from_name: string; to_id: string; text: string; mode: string; sent_at: string };

function setup() {
  const store: Msg[] = [];
  const delivered = new Set<number>();
  const acked: number[] = [];
  const broker = {
    async post(path: string, body: Record<string, unknown>) {
      if (path === "/poll-messages") {
        const out = store.filter((m) => !delivered.has(m.id) && !acked.includes(m.id));
        for (const m of out) delivered.add(m.id);
        return { messages: out };
      }
      if (path === "/get-buffered-messages") return { messages: store.filter((m) => delivered.has(m.id) && !acked.includes(m.id)) };
      if (path === "/acknowledge-messages") {
        acked.push(...(body.message_ids as number[]));
        return { ok: true };
      }
      if (path === "/list-peers") return [];
      throw new Error(path);
    },
  };
  const sent: ChannelEvent[] = [];
  const gate = createChannelGate({ send: async (ev) => void sent.push(ev), log: () => {}, onGiveUp: () => {}, newToken: () => "t1" });
  const peer = createPeerState({ name: "me", hostname: "h", cwd: "/w" });
  peer.id = "me-id";
  const inbox = createInbox({ broker: broker as never, peer, log: () => {}, notifier: gate.notifier });
  const add = (id: number, mode: string, text: string) => store.push({ id, from_id: "b-id", from_name: "bob", to_id: "me-id", text, mode, sent_at: "t" });
  return { gate, inbox, sent, acked, add };
}

describe("messages held until the channel confirm", () => {
  it("a held push is shown once, acked, and not counted nor returned by check_messages", async () => {
    const s = setup();
    await s.gate.start();
    s.add(1, "push", "PUSHED");
    await s.inbox.poll(true);
    expect(s.acked).toEqual([]);
    await s.gate.call("confirm_channel", { token: "t1" }, async () => ({ content: [] }));
    expect(s.sent.filter((e) => e.content === "PUSHED")).toHaveLength(1);
    expect(s.acked).toEqual([1]);
    expect(s.sent.some((e) => e.meta.kind === "unread")).toBe(false);
    await s.inbox.poll(true);
    expect(s.sent.some((e) => e.meta.kind === "unread")).toBe(false);
    expect(await s.inbox.checkMessages()).toEqual([]);
  });

  it("a held pull gives one unread notice after confirm and is acked by check_messages", async () => {
    const s = setup();
    await s.gate.start();
    s.add(1, "pull", "PULLED");
    s.add(2, "push", "PUSHED");
    await s.inbox.poll(true);
    await s.inbox.poll(true);
    await s.gate.call("confirm_channel", { token: "t1" }, async () => ({ content: [] }));
    const unread = s.sent.filter((e) => e.meta.kind === "unread");
    expect(unread).toHaveLength(1);
    expect(unread[0].meta.count).toBe("1");
    expect(s.acked).toEqual([2]);
    await s.inbox.poll(true);
    expect(s.sent.filter((e) => e.meta.kind === "unread")).toHaveLength(1);
    const read = await s.inbox.checkMessages();
    expect(read.map((m) => m.text)).toEqual(["PULLED"]);
    expect(s.acked).toContain(1);
  });
});
