/**
 * Issue #45, review of d3a992f:
 * (A) a check_messages that is cancelled and put back (`restore`) again and again must not grow `carried` by what
 *     arrived meanwhile, and must not lose or early-acknowledge anything.
 * (B) an unread message in `carried` that its broker gives again in a fetch the broker URL changes under (stashOld)
 *     is not returned twice.
 */
import { describe, expect, it } from "vitest";
import { createInbox } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

const noLog = () => {};
function hex(n: number) {
  return n.toString(16).padStart(32, "0");
}
function msg(id: number, text: string, uid?: string) {
  const m: Record<string, unknown> = { id, from_id: "b1", from_name: "bob", text, sent_at: "2026-12-01T00:00:00Z", mode: "pull" };
  if (uid !== undefined) m.uid = uid;
  return m;
}
function setup() {
  const queue: unknown[] = [];
  const acks: { url: string; id: string; ids: number[] }[] = [];
  /** onPoll: runs once, after the next /poll-messages took the queue and before its answer is returned */
  const state = { url: "http://a", onPoll: null as (() => void) | null };
  const broker = {
    getUrl: () => state.url,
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
      if (route === "/acknowledge-messages") acks.push({ url: state.url, id: body.id, ids: body.message_ids });
      return { ok: true };
    },
  };
  const peer = createPeerState({ name: "me" });
  peer.id = "me";
  const inbox = createInbox({ broker: broker as never, peer, log: noLog });
  return { inbox, acks, queue, peer, state };
}
const texts = (ms: InboundMessage[]) => ms.map((m) => m.text);
const acked = (acks: { ids: number[] }[]) => acks.reduce((all: number[], a) => all.concat(a.ids), []);

describe("inbox #45: check_messages cancelled and put back again and again", () => {
  it("3 x (100 new, cancelled): what is put back stays at 200; the rest waits unacknowledged; nothing is lost", async () => {
    const s = setup();
    let n = 0;
    const sizes: number[] = [];
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 100; i++) {
        n++;
        s.queue.push(msg(n, `t${n}`, hex(n)));
      }
      const list = await s.inbox.checkMessages();
      sizes.push(list.length);
      s.inbox.restore(list);
    }
    expect(sizes).toEqual([100, 200, 200]);
    // the third 100 were not handed out: not acknowledged
    expect(acked(s.acks).length).toBe(200);
    expect(Math.max(...acked(s.acks))).toBe(200);

    const first = await s.inbox.checkMessages();
    expect(first.length).toBe(200);
    expect(first[0].text).toBe("t1");
    expect(first[199].text).toBe("t200");
    expect(acked(s.acks).length).toBe(200);

    const second = await s.inbox.checkMessages();
    expect(second.length).toBe(100);
    expect(second[0].text).toBe("t201");
    expect(second[99].text).toBe("t300");
    expect(new Set([...texts(first), ...texts(second)]).size).toBe(300);
    expect(new Set(acked(s.acks)).size).toBe(300);

    expect(await s.inbox.checkMessages()).toEqual([]);
    s.inbox.stop();
  });

  it("control: under the limit one read gives the carried and the new ones together", async () => {
    const s = setup();
    for (let i = 1; i <= 50; i++) s.queue.push(msg(i, `t${i}`, hex(i)));
    s.inbox.restore(await s.inbox.checkMessages());
    for (let i = 51; i <= 80; i++) s.queue.push(msg(i, `t${i}`, hex(i)));
    const out = await s.inbox.checkMessages();
    expect(out.length).toBe(80);
    expect(out[0].text).toBe("t1");
    expect(out[79].text).toBe("t80");
    s.inbox.stop();
  });
});

describe("inbox #45: an unread carried message given again while the broker URL changes under the fetch", () => {
  it("returned once, nothing acknowledged on the wrong registration", async () => {
    const s = setup();
    const U = hex(999);
    s.queue.push(msg(5, "x", U));
    await s.inbox.poll(false);
    s.peer.id = "me2";
    s.queue.push(msg(7, "x", U));
    s.state.onPoll = () => {
      s.state.url = "http://b";
    };
    expect(texts(await s.inbox.checkMessages())).toEqual(["x"]);
    expect(s.acks).toEqual([]);
    expect(texts(await s.inbox.checkMessages())).toEqual([]);
    s.inbox.stop();
  });

  it("control (older broker, no uid): the same sequence is not suppressed", async () => {
    const s = setup();
    s.queue.push(msg(5, "x"));
    await s.inbox.poll(false);
    s.peer.id = "me2";
    s.queue.push(msg(7, "x"));
    s.state.onPoll = () => {
      s.state.url = "http://b";
    };
    expect(texts(await s.inbox.checkMessages())).toEqual(["x", "x"]);
    expect(s.acks).toEqual([]);
    s.inbox.stop();
  });
});
