/**
 * A3 decision 1: a broker switch found by the inbox (a fetch going to another broker, e.g. a re-resolve) forgets the
 * old broker's acknowledged ids like carryOver does (message ids are per broker), so the new broker's message with
 * the same id is not dropped.
 */
import { describe, expect, it } from "vitest";
import { createInbox, KEEP_UNREAD } from "../src/inbox.js";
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

  it("M4 decision 1: the old broker's unread message moves to carried; the new broker's same id is taken and not lost", async () => {
    const s = setup();
    // like attach before the confirm: a handler leaves the pull message unread (kept in the buffer)
    s.inbox.onMessage((m: InboundMessage) => (m.text === "from a" ? KEEP_UNREAD : undefined));
    s.next["http://a"] = [msg(3, "from a")];
    await s.inbox.poll(false);
    expect(s.acks).toEqual([]);
    s.switchTo("http://b");
    s.next["http://b"] = [msg(3, "from b")];
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["from a", "from b"]);
    // only the new broker's message is acknowledged, on the new broker; nothing goes to the old one
    expect(s.acks).toEqual([{ url: "http://b", ids: [3] }]);
    // the old one is not lost: check_messages returns it (carried), and nothing more is acknowledged
    const taken = await s.inbox.checkMessages();
    expect(taken.map((m) => m.text)).toEqual(["from a"]);
    expect(s.acks).toEqual([{ url: "http://b", ids: [3] }]);
    s.inbox.stop();
  });

  it("M4 decision 1: an attach-like notice for the new broker's same id goes out after the switch", async () => {
    const s = setup();
    // attach's shape: a pull message is noticed once and kept unread; a switch forgets the noticed ids
    const noticed = new Set<number>();
    const notices: string[] = [];
    s.inbox.onMessage((m: InboundMessage) => {
      if (!noticed.has(m.id)) {
        noticed.add(m.id);
        notices.push(m.text);
      }
      return KEEP_UNREAD;
    });
    s.inbox.onBrokerSwitch(() => noticed.clear());
    s.next["http://a"] = [msg(4, "from a")];
    await s.inbox.poll(false);
    s.switchTo("http://b");
    s.next["http://b"] = [msg(4, "from b")];
    await s.inbox.poll(false);
    expect(notices).toEqual(["from a", "from b"]);
    expect(s.acks).toEqual([]);
    const taken = await s.inbox.checkMessages();
    expect(taken.map((m) => m.text)).toEqual(["from a", "from b"]);
    // check_messages acknowledges only the new broker's buffered id, on the new broker
    expect(s.acks).toEqual([{ url: "http://b", ids: [4] }]);
    s.inbox.stop();
  });

  it("M4 decision 1: a handler running across the switch does not acknowledge its old id on the new broker", async () => {
    const s = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    s.inbox.onMessage(async (m: InboundMessage) => {
      if (m.text === "from a") await gate;
    });
    s.next["http://a"] = [msg(5, "from a")];
    const first = s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    s.switchTo("http://b");
    await s.inbox.poll(false);
    release();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    expect(s.acks).toEqual([]);
    s.inbox.stop();
  });

  it("form 118 (1): a message handled across the switch leaves carried; check_messages does not return it again", async () => {
    const s = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    s.inbox.onMessage(async (m: InboundMessage) => {
      if (m.text === "from a") await gate;
    });
    s.next["http://a"] = [msg(7, "from a"), msg(8, "other a")];
    const first = s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    s.switchTo("http://b");
    await s.inbox.poll(false);
    release();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    expect(s.seen).toEqual(["from a"]);
    // "other a" was not handed over before the switch: it stays carried; "from a" was handled and is not returned
    const out = await s.inbox.checkMessages();
    expect(out.map((m) => m.text)).toEqual(["other a"]);
    expect(s.acks).toEqual([]);
    s.inbox.stop();
  });

  it("M4 decision 1: a handler keeping across the switch does not hide the new broker's same id", async () => {
    const s = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    s.inbox.onMessage(async (m: InboundMessage) => {
      if (m.text === "from a") await gate;
      return KEEP_UNREAD;
    });
    s.next["http://a"] = [msg(6, "from a")];
    const first = s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    s.switchTo("http://b");
    s.next["http://b"] = [msg(6, "from b")];
    await s.inbox.poll(false);
    release();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    // the running dispatch goes round again and hands the new broker's message over (not skipped as kept)
    expect(s.seen).toEqual(["from a", "from b"]);
    expect(s.acks).toEqual([]);
    // kept across the switch (KEEP_UNREAD): it stays carried, so check_messages still returns it (form 118 (1))
    const out = await s.inbox.checkMessages();
    expect(out.map((m) => m.text)).toEqual(["from a", "from b"]);
    s.inbox.stop();
  });
  it("form 118 (1): a handler running across a set_broker switch (carryOver) does not ack its old id on the new broker", async () => {
    const s = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    s.inbox.onMessage(async (m: InboundMessage) => {
      if (m.text === "from a") await gate;
    });
    s.next["http://a"] = [msg(9, "from a"), msg(10, "other a")];
    const first = s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    // the set_broker path: carryOver on the old broker, then the URL moves
    await s.inbox.carryOver();
    s.switchTo("http://b");
    release();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    s.next["http://b"] = [msg(9, "from b")];
    await s.inbox.poll(false);
    expect(s.seen).toEqual(["from a", "from b"]);
    // the old broker gets carryOver's acknowledge; the new one only its own id 9 (from b), once
    expect(s.acks).toEqual([
      { url: "http://a", ids: [9, 10] },
      { url: "http://b", ids: [9] },
    ]);
    // handled across the switch: "from a" leaves carried; "other a" stays (not handed over before the switch)
    const out = await s.inbox.checkMessages();
    expect(out.map((m) => m.text)).toEqual(["other a"]);
    s.inbox.stop();
  });

  it("form 118 (1): a handler keeping across a set_broker switch (carryOver) stays carried", async () => {
    const s = setup();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    s.inbox.onMessage(async (m: InboundMessage) => {
      if (m.text === "from a") await gate;
      return KEEP_UNREAD;
    });
    s.next["http://a"] = [msg(11, "from a")];
    const first = s.inbox.poll(false);
    await new Promise((r) => setTimeout(r, 20));
    await s.inbox.carryOver();
    s.switchTo("http://b");
    release();
    await first;
    await new Promise((r) => setTimeout(r, 20));
    expect(s.acks).toEqual([{ url: "http://a", ids: [11] }]);
    const out = await s.inbox.checkMessages();
    expect(out.map((m) => m.text)).toEqual(["from a"]);
    s.inbox.stop();
  });

  // 0.14.3 (d): a handler that fails while the broker switched must not put its old id in retryWait: the new broker's
  // message with the same id would wait for the retry timer (1 s, doubling up to 30 s)
  for (const how of ["fetch", "carryOver"] as const) {
    it(`0.14.3 (d): a handler failing across a ${how} switch does not hold the new broker's same id`, async () => {
      const s = setup();
      let release = () => {};
      const gate = new Promise<void>((r) => (release = r));
      s.inbox.onMessage(async (m: InboundMessage) => {
        if (m.text === "from a") {
          await gate;
          throw new Error("handler failed");
        }
      });
      s.next["http://a"] = [msg(12, "from a")];
      const first = s.inbox.poll(false);
      await new Promise((r) => setTimeout(r, 20));
      if (how === "carryOver") await s.inbox.carryOver();
      s.switchTo("http://b");
      s.next["http://b"] = [msg(12, "from b")];
      await s.inbox.poll(false);
      release();
      await first;
      await new Promise((r) => setTimeout(r, 300)); // well under the 1 s retry delay
      expect(s.seen).toContain("from b");
      expect(s.acks.filter((a) => a.url === "http://b")).toEqual([{ url: "http://b", ids: [12] }]);
      s.inbox.stop();
    });
  }
});
