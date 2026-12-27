/**
 * Issue #32: a re-registration on the same broker changes peer id but not the URL. Message ids are not safe to
 * reuse across that boundary: an acknowledge held for the old id must not be posted to the new id, and the new
 * registration's message with the same numeric id must not be dropped as already done.
 */
import { describe, expect, it } from "vitest";
import { createInbox } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

const noLog = () => {};
function msg(id: number, text: string) {
  return { id, from_id: "b1", from_name: "bob", text, sent_at: "2026-12-01T00:00:00Z", mode: "pull" as const };
}

function setup() {
  const url = "http://same";
  const next: ReturnType<typeof msg>[] = [];
  const acks: { peerId: string; ids: number[] }[] = [];
  let failAck = true;
  const peer = createPeerState({ name: "me" });
  peer.id = "old";
  const broker = {
    getUrl: () => url,
    post: async (route: string, body: { id?: string; message_ids?: number[] }) => {
      if (route === "/poll-messages") {
        const out = next.splice(0);
        return { messages: out };
      }
      if (route === "/get-buffered-messages") return { messages: [] };
      if (route === "/list-peers") return [];
      if (route === "/acknowledge-messages") {
        if (failAck) throw new Error("ack failed");
        acks.push({ peerId: body.id ?? "", ids: body.message_ids ?? [] });
      }
      return { ok: true };
    },
  };
  const inbox = createInbox({ broker: broker as never, peer, log: noLog });
  const seen: string[] = [];
  inbox.onMessage((m: InboundMessage) => void seen.push(m.text));
  return {
    inbox,
    seen,
    acks,
    next,
    peer,
    releaseAck: () => {
      failAck = false;
    },
  };
}

describe("inbox: re-register on the same broker (issue #32)", () => {
  it("does not retry an old acknowledge on the new peer id, and takes the new id's same message id", async () => {
    const s = setup();
    s.next.push(msg(1, "old body"));
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["old body"]);
    expect(s.acks).toEqual([]);

    s.peer.id = "new";
    s.releaseAck();
    s.next.push(msg(1, "new body"));
    await s.inbox.poll(false);

    expect(s.seen).toEqual(["old body", "new body"]);
    expect(s.acks).toEqual([{ peerId: "new", ids: [1] }]);
    expect(s.acks.filter((a) => a.peerId === "old")).toEqual([]);
    s.inbox.stop();
  });

  it("an acknowledge still in flight when the peer id changes is not held for the new registration", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const acks: { peerId: string; ids: number[] }[] = [];
    const peer = createPeerState({ name: "me" });
    peer.id = "old";
    const broker = {
      getUrl: () => "http://same",
      post: async (route: string, body: { id?: string; message_ids?: number[] }) => {
        if (route === "/poll-messages") return { messages: [msg(3, "held")] };
        if (route === "/get-buffered-messages") return { messages: [] };
        if (route === "/list-peers") return [];
        if (route === "/acknowledge-messages") {
          await gate;
          acks.push({ peerId: body.id ?? "", ids: body.message_ids ?? [] });
          throw new Error("ack failed after switch");
        }
        return { ok: true };
      },
    };
    const inbox = createInbox({ broker: broker as never, peer, log: noLog });
    const seen: string[] = [];
    inbox.onMessage((m: InboundMessage) => void seen.push(m.text));
    const first = inbox.poll(false);
    await new Promise<void>((r) => setImmediate(r));
    peer.id = "new";
    release();
    await first;
    expect(acks).toEqual([{ peerId: "old", ids: [3] }]);
    expect(seen).toEqual(["held"]);
    inbox.stop();
  });
});
