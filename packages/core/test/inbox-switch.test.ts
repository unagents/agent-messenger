/**
 * A3 decision 1: a broker switch found by the inbox (a fetch going to another broker, e.g. a re-resolve) forgets the
 * old broker's acknowledged ids like carryOver does (message ids are per broker), so the new broker's message with
 * the same id is not dropped.
 */
import { describe, expect, it } from "vitest";
import { createInbox } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

const noLog = () => {};
function msg(id: number, text: string) {
  return { id, from_id: "b1", from_name: "bob", text, sent_at: "2026-12-01T00:00:00Z", mode: "pull" as const };
}

function setup(failAck: (url: string) => boolean = () => false) {
  let url = "http://a";
  const next: Record<string, ReturnType<typeof msg>[]> = {};
  const acks: { url: string; ids: number[] }[] = [];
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
      if (route === "/acknowledge-messages") {
        if (failAck(url)) throw new Error("ack failed");
        acks.push({ url, ids: body.message_ids });
      }
      return { ok: true };
    },
  };
  const peer = createPeerState({ name: "me" });
  peer.id = "me";
  const inbox = createInbox({ broker: broker as never, peer, log: noLog });
  const seen: string[] = [];
  inbox.onMessage((m: InboundMessage) => void seen.push(m.text));
  return { inbox, seen, acks, next, switchTo: (u: string) => void (url = u) };
}

describe("inbox: a switch found in the fetch clears the acknowledged ids (A3 decision 1)", () => {
  it("the new broker's message with an id acknowledged on the old one is handed over", async () => {
    const s = setup();
    s.next["http://a"] = [msg(1, "from a")];
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["from a"]);
    s.switchTo("http://b");
    s.next["http://b"] = [msg(1, "from b")];
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["from a", "from b"]);
    expect(s.acks).toEqual([
      { url: "http://a", ids: [1] },
      { url: "http://b", ids: [1] },
    ]);
    s.inbox.stop();
  });

  it("an acknowledge held on the old broker is not retried on the new one and does not drop its message", async () => {
    const s = setup((u) => u === "http://a");
    s.next["http://a"] = [msg(2, "from a")];
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["from a"]);
    s.switchTo("http://b");
    s.next["http://b"] = [msg(2, "from b")];
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["from a", "from b"]);
    expect(s.acks).toEqual([{ url: "http://b", ids: [2] }]);
    s.inbox.stop();
  });
});
