/**
 * Issue #45: a message the user side got from `carried` (its acknowledge never reached the broker it came from) is
 * held there for the name and given to the next registration with its broker-made `uid` unchanged. The inbox
 * acknowledges it there and does not show it a second time.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createInbox, KEEP_UNREAD } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

const noLog = () => {};
/** `uid`: the broker makes one per stored message and keeps it when it gives the message again; here it follows id and text (32 hex characters, the form the broker makes) unless given */
function msg(id: number, text: string, uid = createHash("md5").update(`${id}:${text}`).digest("hex")) {
  return { id, from_id: "b1", from_name: "bob", text, sent_at: "2026-12-01T00:00:00Z", mode: "pull" as const, uid };
}

function setup() {
  let url = "http://a";
  const next: Record<string, ReturnType<typeof msg>[]> = {};
  const acks: { url: string; id: string; ids: number[] }[] = [];
  const broker = {
    getUrl: () => url,
    post: async (route: string, body: any) => {
      if (route === "/poll-messages") {
        const out = next[url] ?? [];
        next[url] = [];
        return { messages: out };
      }
      if (route === "/get-buffered-messages") return { messages: [] };
      if (route === "/list-peers") return [];
      if (route === "/acknowledge-messages") acks.push({ url, id: body.id, ids: body.message_ids });
      return { ok: true };
    },
  };
  const peer = createPeerState({ name: "me" });
  peer.id = "me";
  const inbox = createInbox({ broker: broker as never, peer, log: noLog });
  const seen: string[] = [];
  return { inbox, seen, acks, next, peer, switchTo: (u: string) => void (url = u) };
}

describe("inbox: a message read from carried is not shown again when its broker gives it again (#45)", () => {
  it("re-register on the same broker: read with check_messages, given again -> acknowledged, not shown", async () => {
    const s = setup();
    s.inbox.onMessage((m: InboundMessage) => {
      s.seen.push(m.text);
      return KEEP_UNREAD;
    });
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["x"]);
    // the broker forgot the registration: the client registered again (new peer id), the unread one is carried
    s.peer.id = "me2";
    await s.inbox.poll(false);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    expect(s.acks).toEqual([]);
    // the broker held it for the name and gives it to the new registration unchanged
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["x"]);
    expect(await s.inbox.checkMessages()).toEqual([]);
    expect(s.acks).toEqual([{ url: "http://a", id: "me2", ids: [5] }]);
    s.inbox.stop();
  });

  it("control: the same id with another text after the re-register is shown", async () => {
    const s = setup();
    s.inbox.onMessage((m: InboundMessage) => {
      s.seen.push(m.text);
      return KEEP_UNREAD;
    });
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    s.peer.id = "me2";
    await s.inbox.poll(false);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    s.next["http://a"] = [msg(5, "y")];
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["x", "y"]);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["y"]);
    s.inbox.stop();
  });

  it("still unread in carried and given again: check_messages returns it once", async () => {
    const s = setup();
    s.inbox.onMessage(() => KEEP_UNREAD);
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    s.peer.id = "me2";
    // the same fetch that finds the re-register gets the held message back
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    expect(s.acks).toEqual([{ url: "http://a", id: "me2", ids: [5] }]);
    expect(await s.inbox.checkMessages()).toEqual([]);
    s.inbox.stop();
  });

  it("a -> b -> a: b's message with the same id and text is shown; a's given again is not", async () => {
    const s = setup();
    s.inbox.onMessage(() => KEEP_UNREAD);
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    s.switchTo("http://b");
    await s.inbox.poll(false);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    expect(s.acks).toEqual([]);
    // another broker: the same id, sender, sent_at and text is another message
    s.next["http://b"] = [msg(5, "x", "b".repeat(32))];
    await s.inbox.poll(false);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    expect(s.acks).toEqual([{ url: "http://b", id: "me", ids: [5] }]);
    // back on a: it held the first one for the name and gives it again
    s.switchTo("http://a");
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    expect(await s.inbox.checkMessages()).toEqual([]);
    expect(s.acks).toEqual([
      { url: "http://b", id: "me", ids: [5] },
      { url: "http://a", id: "me", ids: [5] },
    ]);
    s.inbox.stop();
  });

  it("handled by a handler across the re-register, given again: the handler does not get it twice", async () => {
    const s = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    s.inbox.onMessage(async (m: InboundMessage) => {
      s.seen.push(m.text);
      await gate;
    });
    s.next["http://a"] = [msg(7, "x")];
    const first = s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    s.peer.id = "me2";
    await s.inbox.poll(false);
    release();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    expect(s.seen).toEqual(["x"]);
    expect(s.acks).toEqual([]);
    s.next["http://a"] = [msg(7, "x")];
    await s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(s.seen).toEqual(["x"]);
    expect(await s.inbox.checkMessages()).toEqual([]);
    expect(s.acks).toEqual([{ url: "http://a", id: "me2", ids: [7] }]);
    s.inbox.stop();
  });

  it("a cancelled check_messages put it back (restore): given again, it is shown once, not lost", async () => {
    const s = setup();
    s.inbox.onMessage(() => KEEP_UNREAD);
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    s.peer.id = "me2";
    await s.inbox.poll(false);
    const taken = await s.inbox.checkMessages();
    expect(taken.map((m) => m.text)).toEqual(["x"]);
    // the call was cancelled: nobody read it
    s.inbox.restore(taken);
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    expect(s.acks).toEqual([{ url: "http://a", id: "me2", ids: [5] }]);
    expect(await s.inbox.checkMessages()).toEqual([]);
    s.inbox.stop();
  });

  it("given again while the handler still runs across the re-register: the handler gets it once", async () => {
    const s = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    s.inbox.onMessage(async (m: InboundMessage) => {
      s.seen.push(m.text);
      await gate;
    });
    s.next["http://a"] = [msg(7, "x")];
    const first = s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    s.peer.id = "me2";
    // the fetch that finds the re-register gets the held message back while the handler is still running
    s.next["http://a"] = [msg(7, "x")];
    await s.inbox.poll(false);
    release();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    expect(s.seen).toEqual(["x"]);
    expect(s.acks).toEqual([{ url: "http://a", id: "me2", ids: [7] }]);
    expect(await s.inbox.checkMessages()).toEqual([]);
    s.inbox.stop();
  });

  it("given again while the handler still runs, and the handler leaves it unread: once to the handler, once to check_messages", async () => {
    const s = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    s.inbox.onMessage(async (m: InboundMessage) => {
      s.seen.push(m.text);
      await gate;
      return KEEP_UNREAD;
    });
    s.next["http://a"] = [msg(7, "x")];
    const first = s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    s.peer.id = "me2";
    s.next["http://a"] = [msg(7, "x")];
    await s.inbox.poll(false);
    release();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    expect(s.seen).toEqual(["x"]);
    expect(s.acks).toEqual([]);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    expect(s.acks).toEqual([{ url: "http://a", id: "me2", ids: [7] }]);
    expect(await s.inbox.checkMessages()).toEqual([]);
    s.inbox.stop();
  });
});
