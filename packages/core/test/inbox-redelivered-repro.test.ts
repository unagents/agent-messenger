/**
 * Issue #45, reproduction of the paths the review named (not fixes): acknowledge failure before a switch, the carried
 * limit, KEEP_UNREAD without check_messages, and answers stashed across a switch. Each expectation is the wanted
 * behaviour. A, C, D1 and D2 hold with the broker-made `uid`; B holds since `carried` keeps what it has (see there).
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
  const state = { failAck: false, onPoll: null as null | (() => void) };
  const broker = {
    getUrl: () => url,
    post: async (route: string, body: any) => {
      if (route === "/poll-messages") {
        const out = next[url] ?? [];
        next[url] = [];
        const hook = state.onPoll;
        state.onPoll = null;
        if (hook) hook();
        return { messages: out };
      }
      if (route === "/get-buffered-messages") return { messages: [] };
      if (route === "/list-peers") return [];
      if (route === "/acknowledge-messages") {
        if (state.failAck) throw new Error("ack failed");
        acks.push({ url, id: body.id, ids: body.message_ids });
      }
      return { ok: true };
    },
  };
  const peer = createPeerState({ name: "me" });
  peer.id = "me";
  const inbox = createInbox({ broker: broker as never, peer, log: noLog });
  const seen: string[] = [];
  return { inbox, seen, acks, next, peer, state, switchTo: (u: string) => void (url = u) };
}

describe("inbox #45 reproduction (wanted behaviour; failures are findings)", () => {
  it("A: read with check_messages, its acknowledge failed, re-register, given again -> not shown again", async () => {
    const s = setup();
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    s.state.failAck = true;
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    expect(s.acks).toEqual([]);
    s.state.failAck = false;
    s.peer.id = "me2";
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual([]);
    expect(s.acks).toEqual([{ url: "http://a", id: "me2", ids: [5] }]);
    s.inbox.stop();
  });

  // `carried` is bounded (MAX_BUFFER 200). What is in it was acknowledged on its broker and stays; of the 100 only the
  // 50 that fit are carried and acknowledged, the other 50 are not acknowledged (their broker keeps them).
  it("B: carried over twice past the limit (150 + 100): what was acknowledged is kept, what does not fit is not acknowledged", async () => {
    const s = setup();
    s.next["http://a"] = Array.from({ length: 150 }, (_, i) => msg(i + 1, `a${i + 1}`));
    await s.inbox.poll(false);
    await s.inbox.carryOver();
    const ackedOnA = s.acks.filter((a) => a.url === "http://a").flatMap((a) => a.ids).length;
    s.switchTo("http://b");
    s.next["http://b"] = Array.from({ length: 100 }, (_, i) => msg(i + 1, `b${i + 1}`));
    await s.inbox.poll(false);
    await s.inbox.carryOver();
    const ackedOnB = s.acks.filter((a) => a.url === "http://b").flatMap((a) => a.ids);
    s.switchTo("http://c");
    const out = (await s.inbox.checkMessages()).map((m) => m.text);
    expect({ ackedOnA, ackedOnB, read: out.length, first: out[0], last: out[199] }).toEqual({
      ackedOnA: 150,
      ackedOnB: Array.from({ length: 50 }, (_, i) => i + 1),
      read: 200,
      first: "a1",
      last: "b50",
    });
    s.inbox.stop();
  });

  it("C: the handler left it unread, re-register, given again in the same fetch -> the handler gets it once", async () => {
    const s = setup();
    s.inbox.onMessage((m: InboundMessage) => {
      s.seen.push(m.text);
      return KEEP_UNREAD;
    });
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    s.peer.id = "me2";
    s.next["http://a"] = [msg(5, "x")];
    await s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(s.seen).toEqual(["x"]);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    expect(s.acks).toEqual([{ url: "http://a", id: "me2", ids: [5] }]);
    s.inbox.stop();
  });

  it("D1: the answer of a fetch the re-register happened under (stashOld), given again -> shown once, acknowledged on the new registration", async () => {
    const s = setup();
    s.next["http://a"] = [msg(5, "x")];
    s.state.onPoll = () => {
      s.peer.id = "me2";
      s.next["http://a"] = [msg(5, "x")];
    };
    await s.inbox.poll(false);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["x"]);
    expect(s.acks).toEqual([{ url: "http://a", id: "me2", ids: [5] }]);
    expect(await s.inbox.checkMessages()).toEqual([]);
    s.inbox.stop();
  });

  it("D2: the answer of a fetch the broker switch happened under (stashOld): the new broker's same id is shown too, the old id is not acknowledged there", async () => {
    const s = setup();
    s.next["http://a"] = [msg(5, "old")];
    s.next["http://b"] = [msg(5, "new")];
    s.state.onPoll = () => s.switchTo("http://b");
    await s.inbox.poll(false);
    expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual(["old", "new"]);
    expect(s.acks).toEqual([{ url: "http://b", id: "me", ids: [5] }]);
    expect(await s.inbox.checkMessages()).toEqual([]);
    s.inbox.stop();
  });
});
