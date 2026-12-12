/**
 * 0.14.3 (B): the unread notice on the 0.12 line.
 * (a)(c) a message gets one notice however the fetches overlap (poll / checkMessages / carryOver run one at a time).
 * (b) the sender's host survives the sender's unregistering (the message carries it; list-peers no longer knows it).
 */
import { describe, expect, it } from "vitest";
import { createInbox } from "../src/inbox.js";
import type { Notifier } from "../src/inbox.js";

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

/** A broker that can be given messages one after another; `peersDelay` makes the sender lookup slow. */
function queueBroker(peersDelay: number) {
  const mk = (id: number) => ({ id, from_id: "p-bob", from_name: "bob", to_id: "p-me", text: `m${id}`, mode: "pull", sent_at: "x", delivered: 0, acknowledged: 0 });
  const queue: ReturnType<typeof mk>[] = [];
  const delivered: ReturnType<typeof mk>[] = [];
  return {
    give(id: number) {
      queue.push(mk(id));
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async post(path: string, body: any): Promise<any> {
      await tick(path === "/list-peers" ? peersDelay : 5);
      if (path === "/poll-messages") {
        const out = queue.splice(0);
        delivered.push(...out);
        return { messages: out };
      }
      if (path === "/get-buffered-messages") return { messages: delivered.slice() };
      if (path === "/acknowledge-messages") {
        for (const id of body.message_ids as number[]) {
          const i = delivered.findIndex((d) => d.id === id);
          if (i !== -1) delivered.splice(i, 1);
        }
        return { ok: true };
      }
      if (path === "/list-peers") return [];
      throw new Error(path);
    },
  };
}

function make(broker: { post(path: string, body: unknown): Promise<unknown> }) {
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
  it("a second poll that overlaps the notice send does not send a second notice", async () => {
    const { inbox, told } = make(fakeBroker());
    const p1 = inbox.poll(true);
    await tick(12);
    const p2 = inbox.poll(true);
    await Promise.all([p1, p2]);
    expect(told).toEqual([{ id: 7, count: 1 }]);
    inbox.stop();
  });

  it("(c) a message checkMessages took while a poll held it is not told about again; the next one is told as 1", async () => {
    const b = queueBroker(60);
    const { inbox, told } = make(b);
    b.give(7);
    const p1 = inbox.poll(true); // /poll-messages returns 7 at ~5ms, then the sender lookup takes 30ms
    await tick(10);
    const read = inbox.checkMessages(); // overlapping: it would fetch 7 from the broker buffer before p1 has put it in its own
    const [, got] = await Promise.all([p1, read]);
    expect(got.map((m) => m.id)).toEqual([7]);
    b.give(8);
    await inbox.poll(true);
    // 7 was read, so it must not be counted again: one unread, the latest is 8
    expect(told[told.length - 1]).toEqual({ id: 8, count: 1 });
    inbox.stop();
  });

  it("a failing fetch does not block the next one", async () => {
    let n = 0;
    const b = { async post() { if (n++ === 0) throw new Error("down"); return { messages: [] }; } };
    const inbox = createInbox({ broker: b as never, peer: { id: "p-me", cwd: "/", gitRoot: null } as never, log: () => {} });
    await expect(inbox.poll(false)).rejects.toThrow("down");
    await expect(inbox.poll(false)).resolves.toBeUndefined();
  });
});

describe("(b) sender host", () => {
  it("uses the message's from_hostname when list-peers no longer knows the sender", async () => {
    const { inbox } = make(fakeBroker({ from_hostname: "mini10" }, []));
    await inbox.poll(false);
    const got = await inbox.checkMessages();
    expect(got[0].from_hostname).toBe("mini10");
  });

  it("the list-peers host wins when present; buffered-only messages use the message's host", async () => {
    const b1 = make(fakeBroker({ from_hostname: "old" }, [{ id: "p-bob", name: "bob", hostname: "live" }]));
    await b1.inbox.poll(false);
    expect((await b1.inbox.checkMessages())[0].from_hostname).toBe("live");
    // delivered by an earlier poll (not in this inbox's buffer): taken from /get-buffered-messages
    const fb = fakeBroker({ from_hostname: "mini10" });
    await fb.post("/poll-messages", {});
    const b2 = make(fb);
    expect((await b2.inbox.checkMessages())[0].from_hostname).toBe("mini10");
  });
});
