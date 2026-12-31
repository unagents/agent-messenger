/**
 * Issue #45: only the broker-made `uid` tells a message given again from a new one. Without a `uid` (an older broker)
 * or with a value not of the broker's form, nothing is suppressed; the same id, sender, sent_at and text with another
 * `uid` is another message.
 */
import { describe, expect, it } from "vitest";
import { createInbox, KEEP_UNREAD } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

const noLog = () => {};
function msg(id: number, text: string, uid?: unknown) {
  return { id, from_id: "cli", from_name: "cli", text, sent_at: "2026-12-01T00:00:00Z", mode: "pull" as const, ...(uid === undefined ? {} : { uid }) };
}

function setup() {
  const url = "http://a";
  let next: ReturnType<typeof msg>[] = [];
  const acks: { id: string; ids: number[] }[] = [];
  const broker = {
    getUrl: () => url,
    post: async (route: string, body: any) => {
      if (route === "/poll-messages") {
        const out = next;
        next = [];
        return { messages: out };
      }
      if (route === "/get-buffered-messages") return { messages: [] };
      if (route === "/list-peers") return [];
      if (route === "/acknowledge-messages") acks.push({ id: body.id, ids: body.message_ids });
      return { ok: true };
    },
  };
  const peer = createPeerState({ name: "me" });
  peer.id = "me";
  const inbox = createInbox({ broker: broker as never, peer, log: noLog });
  const seen: string[] = [];
  inbox.onMessage((m: InboundMessage) => {
    seen.push(m.text);
    return KEEP_UNREAD;
  });
  return { inbox, seen, acks, peer, give: (m: ReturnType<typeof msg>[]) => void (next = m) };
}

/** read `first` from carried after a re-register, then the broker gives `second`; returns what the user side sees of `second` */
async function readThenGiven(first: ReturnType<typeof msg>, second: ReturnType<typeof msg>) {
  const s = setup();
  s.give([first]);
  await s.inbox.poll(false);
  s.peer.id = "me2";
  await s.inbox.poll(false);
  expect((await s.inbox.checkMessages()).map((m) => m.text)).toEqual([first.text]);
  expect(s.acks).toEqual([]);
  s.give([second]);
  await s.inbox.poll(false);
  const seen = s.seen.slice();
  const acksBeforeRead = s.acks.slice();
  const read = (await s.inbox.checkMessages()).map((m) => m.text);
  s.inbox.stop();
  return { seen, acksBeforeRead, read };
}

const U1 = "1".repeat(32);
const U2 = "2".repeat(32);

describe("inbox: duplicate check by the broker-made uid only (#45)", () => {
  it("control: the same uid given again is acknowledged and not shown", async () => {
    const r = await readThenGiven(msg(5, "x", U1), msg(5, "x", U1));
    expect(r.seen).toEqual(["x"]);
    expect(r.read).toEqual([]);
    expect(r.acksBeforeRead).toEqual([{ id: "me2", ids: [5] }]);
  });

  it("no uid (an older broker): the same id, sender, sent_at and text is shown again, not acknowledged unread", async () => {
    const r = await readThenGiven(msg(5, "x"), msg(5, "x"));
    expect(r.seen).toEqual(["x", "x"]);
    expect(r.acksBeforeRead).toEqual([]);
    expect(r.read).toEqual(["x"]);
  });

  it("same id, sender, sent_at and text with another uid (a new state on the same URL, CLI sender): shown", async () => {
    const r = await readThenGiven(msg(5, "x", U1), msg(5, "x", U2));
    expect(r.seen).toEqual(["x", "x"]);
    expect(r.acksBeforeRead).toEqual([]);
    expect(r.read).toEqual(["x"]);
  });

  for (const bad of ["", "not-a-uid", "A".repeat(32), "1".repeat(31), 5, null, { a: 1 }]) {
    it(`a uid not of the broker's form (${JSON.stringify(bad)}), the same both times: shown again`, async () => {
      const r = await readThenGiven(msg(5, "x", bad), msg(5, "x", bad));
      expect(r.seen).toEqual(["x", "x"]);
      expect(r.acksBeforeRead).toEqual([]);
      expect(r.read).toEqual(["x"]);
    });
  }

  it("read with a uid, given again without one: shown", async () => {
    const r = await readThenGiven(msg(5, "x", U1), msg(5, "x"));
    expect(r.seen).toEqual(["x", "x"]);
    expect(r.read).toEqual(["x"]);
  });
});
