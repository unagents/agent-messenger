/**
 * Issue #45, review of c35e175:
 * (a) a message read before comes again in a fetch the registration changes under (stashOld): it is not shown again.
 * (b) messages put back by `restore` are the only copy left: they are not cut at the carried limit.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createInbox } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

const noLog = () => {};

/** `uid` follows id and text (32 hex characters, the form the broker makes): the same message given again has the same one */
function msg(id: number, text: string) {
  const uid = createHash("md5").update(`${id}:${text}`).digest("hex");
  return { id, from_id: "b1", from_name: "bob", text, sent_at: "2026-12-01T00:00:00Z", mode: "pull" as const, uid };
}
/** the same message as an older broker gives it: no `uid` */
function noUid(m: ReturnType<typeof msg>) {
  const copy: Record<string, unknown> = { ...m };
  delete copy.uid;
  return copy;
}

function setup() {
  const queue: unknown[] = [];
  const acks: { id: string; ids: number[] }[] = [];
  /** onPoll: runs once, after the next /poll-messages took the queue and before its answer is returned */
  const state = { failAck: false, onPoll: null as (() => void) | null };
  const broker = {
    getUrl: () => "http://a",
    post: async (route: string, body: any) => {
      if (route === "/poll-messages") {
        const messages = queue.splice(0);
        const f = state.onPoll;
        state.onPoll = null;
        if (f) f();
        return { messages };
      }
      if (route === "/get-buffered-messages") return { messages: [] };
      if (route === "/list-peers") return [];
      if (route === "/acknowledge-messages") {
        if (state.failAck) throw new Error("ack failed");
        acks.push({ id: body.id, ids: body.message_ids });
      }
      return { ok: true };
    },
  };
  const peer = createPeerState({ name: "me" });
  peer.id = "me";
  const inbox = createInbox({ broker: broker as never, peer, log: noLog });
  return { inbox, acks, queue, peer, state };
}

const texts = (ms: InboundMessage[]) => ms.map((m) => m.text);

describe("inbox #45: a fetch the registration changes under", () => {
  it("read, its acknowledge failed, re-register, given again while the registration changes once more -> not shown again, acknowledged on the live registration", async () => {
    const s = setup();
    s.state.failAck = true;
    s.queue.push(msg(5, "x"));
    expect(texts(await s.inbox.checkMessages())).toEqual(["x"]);
    expect(s.acks).toEqual([]);
    s.state.failAck = false;
    s.peer.id = "me2";
    s.queue.push(msg(5, "x"));
    // while the answer for me2 is in flight the registration becomes me3; the broker gives the held message to me3 too
    s.state.onPoll = () => {
      s.peer.id = "me3";
      s.queue.push(msg(5, "x"));
    };
    expect(texts(await s.inbox.checkMessages())).toEqual([]);
    expect(s.acks).toEqual([{ id: "me3", ids: [5] }]);
    expect(texts(await s.inbox.checkMessages())).toEqual([]);
    s.inbox.stop();
  });

  it("control (older broker, no uid): the same sequence is not suppressed", async () => {
    const s = setup();
    s.state.failAck = true;
    s.queue.push(noUid(msg(5, "x")));
    expect(texts(await s.inbox.checkMessages())).toEqual(["x"]);
    s.state.failAck = false;
    s.peer.id = "me2";
    s.queue.push(noUid(msg(5, "x")));
    s.state.onPoll = () => {
      s.peer.id = "me3";
      s.queue.push(noUid(msg(5, "x")));
    };
    const again = texts(await s.inbox.checkMessages());
    expect(again.length).toBeGreaterThan(0);
    expect(again.every((t) => t === "x")).toBe(true);
    s.inbox.stop();
  });
});

describe("inbox #45: restore keeps everything it is given", () => {
  function many(n: number): InboundMessage[] {
    const out: InboundMessage[] = [];
    for (let i = 0; i < n; i++) out.push({ ...msg(i + 1, `t${i}`), from_hostname: "", from_summary: "", from_cwd: "" });
    return out;
  }

  it("250 messages put back -> check_messages returns all 250, in order", async () => {
    const s = setup();
    s.inbox.restore(many(250));
    const out = await s.inbox.checkMessages();
    expect(out.length).toBe(250);
    expect(out[0].text).toBe("t0");
    expect(out[249].text).toBe("t249");
    s.inbox.stop();
  });

  it("250 messages put back, then a re-register -> still all 250", async () => {
    const s = setup();
    await s.inbox.poll(false);
    s.inbox.restore(many(250));
    s.peer.id = "me2";
    const out = await s.inbox.checkMessages();
    expect(out.length).toBe(250);
    expect(out[0].text).toBe("t0");
    s.inbox.stop();
  });

  it("250 messages put back, then carryOver (broker switch) -> still all 250", async () => {
    const s = setup();
    s.inbox.restore(many(250));
    await s.inbox.carryOver();
    const out = await s.inbox.checkMessages();
    expect(out.length).toBe(250);
    expect(out[0].text).toBe("t0");
    s.inbox.stop();
  });
});
