/**
 * Issue #45 (review c): a handler of the old registration ends after a re-register, while the new registration holds
 * another message with the same numeric id that is left unread. The old one's end must not take the unread mark of the
 * new one (it would go to the handlers a second time) and must not acknowledge the new one's id.
 */
import { describe, expect, it } from "vitest";
import { createInbox, KEEP_UNREAD } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

const noLog = () => {};
function msg(id: number, text: string, uid: string) {
  return { id, from_id: "cli", from_name: "cli", text, sent_at: "2026-12-01T00:00:00Z", mode: "pull" as const, uid };
}
const UA = "a".repeat(32);
const UB = "b".repeat(32);

describe("inbox: an old registration's handler ends after a re-register (#45, review c)", () => {
  it("the same numeric id left unread on the new registration keeps its mark and is not acknowledged", async () => {
    let next: ReturnType<typeof msg>[] = [];
    const acks: { id: string; ids: number[] }[] = [];
    const broker = {
      getUrl: () => "http://a",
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
    let started = () => {};
    const bStarted = new Promise<void>((r) => (started = r));
    let release = () => {};
    const bMayEnd = new Promise<void>((r) => (release = r));
    inbox.onMessage(async (m: InboundMessage) => {
      seen.push(m.text);
      if (m.text === "A") return KEEP_UNREAD;
      started();
      await bMayEnd;
      return undefined;
    });

    // old registration: A (id 4) is left unread, B (id 5) is in its handler
    next = [msg(4, "A", UA), msg(5, "B", UB)];
    const p1 = inbox.poll(false);
    await bStarted;
    expect(seen).toEqual(["A", "B"]);

    // re-register; the broker gives A again (held for the name), now with the numeric id 5
    peer.id = "me2";
    next = [msg(5, "A", UA)];
    await inbox.poll(false);
    expect(seen).toEqual(["A", "B"]);

    // B's handler ends: handled. Its id 5 is the old registration's
    release();
    await p1;
    expect(seen).toEqual(["A", "B"]);
    expect(acks).toEqual([]);

    // A is still unread: check_messages gives it once and acknowledges the new registration's id; B is not given
    expect((await inbox.checkMessages()).map((m) => m.text)).toEqual(["A"]);
    expect(seen).toEqual(["A", "B"]);
    expect(acks).toEqual([{ id: "me2", ids: [5] }]);
    inbox.stop();
  });
});
