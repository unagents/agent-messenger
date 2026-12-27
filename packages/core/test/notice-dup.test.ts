/**
 * 0.14.3 (A): the unread notice.
 * (a) a message gets one notice, however the fetches overlap (0.12.4's inbox sent a second one, "通知 2", for the same
 *     #id while the first send was still on its way; the 0.14 inbox runs the fetches one at a time).
 * (b) the sender's host survives the sender's unregistering (the message carries it; list-peers no longer knows it).
 */
import { describe, expect, it } from "vitest";
import { createInbox } from "../src/inbox.js";
import type { InboundMessage, Notifier } from "../src/inbox.js";

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeBroker(extra: Record<string, unknown> = {}, peers: unknown[] = []) {
  let delivered = false;
  let acked = false;
  const m = { id: 7, from_id: "p-bob", from_name: "bob", to_id: "p-me", text: "hi", mode: "pull", sent_at: "x", delivered: 0, acknowledged: 0, ...extra };
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async post(path: string, _body: any): Promise<any> {
      await tick(5);
      if (path === "/poll-messages") {
        if (delivered || acked) return { messages: [] };
        delivered = true;
        return { messages: [m] };
      }
      if (path === "/get-buffered-messages") return { messages: delivered && !acked ? [m] : [] };
      if (path === "/acknowledge-messages") {
        acked = true;
        return { ok: true };
      }
      if (path === "/list-peers") return peers;
      throw new Error(path);
    },
  };
}

function make(broker: ReturnType<typeof fakeBroker>) {
  const told: { id: number; count: number }[] = [];
  const notifier: Notifier = {
    async unread(latest, count) {
      await tick(30); // the send is slow: a second fetch comes while it is on its way
      told.push({ id: latest.id as number, count });
      return true;
    },
    async ping() {},
    async push() {
      return false;
    },
  };
  const inbox = createInbox({ broker: broker as never, peer: { id: "p-me", cwd: "/", gitRoot: null } as never, log: () => {}, notifier });
  return { inbox, told };
}

describe("(a) one notice per message", () => {
  it("a second fetch that overlaps the notice send does not send a second notice for the same message", async () => {
    const { inbox, told } = make(fakeBroker());
    const p1 = inbox.poll(true);
    await tick(12);
    const p2 = inbox.poll(true);
    await Promise.all([p1, p2]);
    expect(told).toEqual([{ id: 7, count: 1 }]);
    inbox.stop();
  });

  it("after check_messages took it, no notice for it comes again", async () => {
    const { inbox, told } = make(fakeBroker());
    const p1 = inbox.poll(true);
    await tick(12);
    const p2 = inbox.poll(true);
    const read = inbox.checkMessages();
    const p3 = inbox.poll(true);
    const [, , got] = await Promise.all([p1, p2, read, p3]);
    await inbox.poll(true);
    expect((got as InboundMessage[]).map((x) => x.id)).toEqual([7]);
    expect(told).toEqual([{ id: 7, count: 1 }]);
    inbox.stop();
  });
});

describe("(b) the sender's host after it unregistered", () => {
  it("the notice's message and check_messages carry the host the message came with (list-peers no longer has the sender)", async () => {
    const { inbox } = make(fakeBroker({ from_hostname: "mini10" }, []));
    await inbox.poll(true);
    const got = await inbox.checkMessages();
    expect(got).toHaveLength(1);
    expect(got[0]!.from_hostname).toBe("mini10");
    inbox.stop();
  });

  it("a host found by list-peers wins; none known stays empty", async () => {
    const alive = make(fakeBroker({ from_hostname: "old" }, [{ id: "p-bob", hostname: "now", name: "bob", summary: "", cwd: "/" }]));
    await alive.inbox.poll(true);
    expect((await alive.inbox.checkMessages())[0]!.from_hostname).toBe("now");
    const none = make(fakeBroker());
    await none.inbox.poll(true);
    expect((await none.inbox.checkMessages())[0]!.from_hostname).toBe("");
    alive.inbox.stop();
    none.inbox.stop();
  });

  it("a message first met in check_messages (not fetched by a poll) keeps the host it came with", async () => {
    const { inbox } = make(fakeBroker({ from_hostname: "mini10" }));
    const got = await inbox.checkMessages();
    expect(got[0]!.from_hostname).toBe("mini10");
    inbox.stop();
  });
});
