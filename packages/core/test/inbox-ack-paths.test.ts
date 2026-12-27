/**
 * Issue #45, paths after a message was handled or delivered: its acknowledge fails, or is still in flight, when the
 * registration changes. Controls: a message without `uid` (an older broker) is never suppressed.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createInbox } from "../src/inbox.js";
import type { InboundMessage, Notifier } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

const noLog = () => {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `uid` follows id and text (32 hex characters, the form the broker makes): the same message given again has the same one */
function msg(id: number, text: string, mode: "pull" | "push" = "pull") {
  const uid = createHash("md5").update(`${id}:${text}`).digest("hex");
  return { id, from_id: "b1", from_name: "bob", text, sent_at: "2026-12-01T00:00:00Z", mode, uid };
}
/** the same message as an older broker gives it: no `uid` */
function noUid(m: ReturnType<typeof msg>) {
  const copy: Record<string, unknown> = { ...m };
  delete copy.uid;
  return copy;
}
function gate() {
  let release = () => {};
  const p = new Promise<void>((r) => (release = r));
  return { p, open: () => release() };
}

function setup(notifier?: Notifier) {
  const queue: unknown[] = [];
  const acks: { id: string; ids: number[] }[] = [];
  const state = { failAck: false, ackGate: null as Promise<void> | null };
  const broker = {
    getUrl: () => "http://a",
    post: async (route: string, body: any) => {
      if (route === "/poll-messages") return { messages: queue.splice(0) };
      if (route === "/get-buffered-messages") return { messages: [] };
      if (route === "/list-peers") return [];
      if (route === "/acknowledge-messages") {
        if (state.failAck) throw new Error("ack failed");
        acks.push({ id: body.id, ids: body.message_ids });
        const g = state.ackGate;
        if (g) await g;
      }
      return { ok: true };
    },
  };
  const peer = createPeerState({ name: "me" });
  peer.id = "me";
  const inbox = createInbox({ broker: broker as never, peer, log: noLog, notifier });
  const seen: string[] = [];
  return { inbox, seen, acks, queue, peer, state };
}

describe("inbox #45: acknowledge after a message was handled", () => {
  it("handler handled it, its acknowledge failed, re-register, given again -> the handler gets it once", async () => {
    const s = setup();
    s.inbox.onMessage((m: InboundMessage) => void s.seen.push(m.text));
    s.state.failAck = true;
    s.queue.push(msg(5, "x"));
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["x"]);
    expect(s.acks).toEqual([]);
    s.state.failAck = false;
    s.peer.id = "me2";
    s.queue.push(msg(5, "x"));
    await s.inbox.poll(false);
    await sleep(20);
    expect(s.seen).toEqual(["x"]);
    expect(s.acks).toEqual([{ id: "me2", ids: [5] }]);
    s.inbox.stop();
  });

  it("control (older broker, no uid): the same sequence is not suppressed, the handler gets it again", async () => {
    const s = setup();
    s.inbox.onMessage((m: InboundMessage) => void s.seen.push(m.text));
    s.state.failAck = true;
    s.queue.push(noUid(msg(5, "x")));
    await s.inbox.poll(false);
    s.state.failAck = false;
    s.peer.id = "me2";
    s.queue.push(noUid(msg(5, "x")));
    await s.inbox.poll(false);
    await sleep(20);
    expect(s.seen).toEqual(["x", "x"]);
    expect(s.acks).toEqual([{ id: "me2", ids: [5] }]);
    s.inbox.stop();
  });

  it("push delivered by the notifier, its acknowledge failed, re-register, given again -> pushed once", async () => {
    const pushed: string[] = [];
    const notifier: Notifier = {
      unread: async () => true,
      ping: async () => {},
      push: async (e) => {
        pushed.push(e.text);
        return true;
      },
    };
    const s = setup(notifier);
    s.state.failAck = true;
    s.queue.push(msg(5, "x", "push"));
    await s.inbox.poll(true);
    expect(pushed).toEqual(["x"]);
    s.state.failAck = false;
    s.peer.id = "me2";
    s.queue.push(msg(5, "x", "push"));
    await s.inbox.poll(true);
    expect(pushed).toEqual(["x"]);
    expect(s.acks).toEqual([{ id: "me2", ids: [5] }]);
    expect(await s.inbox.checkMessages()).toEqual([]);
    s.inbox.stop();
  });

  it("re-register while the acknowledge is in flight, another message with the same id arrives -> it is not removed, the handled one is not shown again", async () => {
    const s = setup();
    s.inbox.onMessage((m: InboundMessage) => void s.seen.push(m.text));
    const g = gate();
    s.state.ackGate = g.p;
    s.queue.push(msg(5, "old"));
    const first = s.inbox.poll(false);
    await sleep(20);
    // the handler is done, the acknowledge of the old registration waits at the broker
    expect(s.seen).toEqual(["old"]);
    expect(s.acks).toEqual([{ id: "me", ids: [5] }]);
    s.state.ackGate = null;
    s.peer.id = "me2";
    s.queue.push(msg(5, "new"));
    await s.inbox.poll(false);
    g.open();
    await first;
    await sleep(20);
    expect(s.seen).toEqual(["old", "new"]);
    expect(s.acks).toEqual([
      { id: "me", ids: [5] },
      { id: "me2", ids: [5] },
    ]);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual([]);
    s.inbox.stop();
  });

  it("re-register while the acknowledge of a copy given again (ackCopy) is in flight, another message with the same id arrives -> it is not removed", async () => {
    const s = setup();
    const hg = gate();
    let calls = 0;
    s.inbox.onMessage(async (m: InboundMessage) => {
      s.seen.push(m.text);
      if (calls++ === 0) await hg.p;
    });
    s.queue.push(msg(5, "x"));
    const first = s.inbox.poll(false);
    await sleep(20);
    // the handler holds "x"; re-register, the broker gives the same message (same uid) again
    s.peer.id = "me2";
    s.queue.push(msg(5, "x"));
    await s.inbox.poll(false);
    const ag = gate();
    s.state.ackGate = ag.p;
    hg.open();
    await sleep(20);
    // the acknowledge of the copy waits at the broker
    expect(s.acks).toEqual([{ id: "me2", ids: [5] }]);
    s.state.ackGate = null;
    s.peer.id = "me3";
    s.queue.push(msg(5, "other"));
    await s.inbox.poll(false);
    ag.open();
    await first;
    await sleep(20);
    expect(s.seen).toEqual(["x", "other"]);
    expect(s.acks).toEqual([
      { id: "me2", ids: [5] },
      { id: "me3", ids: [5] },
    ]);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual([]);
    s.inbox.stop();
  });
});
