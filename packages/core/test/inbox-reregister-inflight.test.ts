/**
 * Issue #32 review: a re-registration (peer id changes) or a broker switch (URL changes) while a fetch is awaiting the
 * broker. The old registration's answer must never be buffered / acknowledged under the new (url, peer id), and the
 * old registration's state (doneIds, held acks) must not drop the new registration's message with the same number.
 *
 * Loopback-style fake only: the fake keeps one delivered / queued list per (url, peer id), answers at the moment the
 * call is made (like a broker) and can hold the answer in transit until the test releases it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createInbox } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";

const noLog = () => {};
function msg(id: number, text: string) {
  return { id, from_id: "b1", from_name: "bob", text, sent_at: "2026-12-01T00:00:00Z", mode: "pull" as const };
}
type M = ReturnType<typeof msg>;

interface Ident {
  url: string;
  id: string;
}
interface Call {
  route: string;
  url: string;
  id: string;
  ids: number[];
  failed: boolean;
}
interface Hold {
  route: string;
  skip: number;
  beforeResult?: () => void;
  /** the held call fails (broker unreachable) when it is released */
  fail?: boolean;
  call?: Call;
  entered: Promise<void>;
  markEntered: () => void;
  gate: Promise<void>;
  release: () => void;
}

const URL_A = "http://127.0.0.1:7901";
const URL_B = "http://127.0.0.1:7902";
const OLD: Ident = { url: URL_A, id: "old" };

const worlds: { release: () => void; stop: () => void }[] = [];
afterEach(() => {
  for (const w of worlds.splice(0)) {
    w.release();
    w.stop();
  }
});

function makeWorld(opts: { handler: boolean }) {
  const state = { url: OLD.url };
  const peer = createPeerState({ name: "me" });
  peer.id = OLD.id;
  const key = (i: Ident) => `${i.url}|${i.id}`;
  const pollQ = new Map<string, M[]>();
  const delivered = new Map<string, M[]>();
  const listOf = (m: Map<string, M[]>, i: Ident): M[] => {
    let a = m.get(key(i));
    if (!a) {
      a = [];
      m.set(key(i), a);
    }
    return a;
  };
  const calls: Call[] = [];
  const holds: Hold[] = [];
  let failAcks = 0;

  const broker = {
    getUrl: () => state.url,
    post: async (route: string, body: { id?: string; message_ids?: number[] }) => {
      if (route === "/list-peers") return [];
      const ident: Ident = { url: state.url, id: body.id ?? "" };
      const call: Call = { route, url: ident.url, id: ident.id, ids: body.message_ids ?? [], failed: false };
      calls.push(call);
      let hold: Hold | undefined;
      const at = holds.findIndex((h) => h.route === route);
      if (at !== -1) {
        const h = holds[at] as Hold;
        if (h.skip > 0) h.skip--;
        else {
          holds.splice(at, 1);
          hold = h;
        }
      }
      hold?.beforeResult?.();
      let result: unknown = { ok: true };
      if (route === "/poll-messages") {
        const out = listOf(pollQ, ident).splice(0);
        listOf(delivered, ident).push(...out);
        result = { messages: out };
      } else if (route === "/get-buffered-messages") {
        result = { messages: listOf(delivered, ident).slice() };
      } else if (route === "/acknowledge-messages") {
        if (failAcks > 0) {
          failAcks--;
          call.failed = true;
        } else {
          const gone = new Set(body.message_ids ?? []);
          const rest = listOf(delivered, ident).filter((m) => !gone.has(m.id));
          delivered.set(key(ident), rest);
        }
      }
      if (hold) {
        hold.call = call;
        hold.markEntered();
        await hold.gate;
        if (hold.fail) throw new Error("broker unreachable");
      }
      if (call.failed) throw new Error("ack failed");
      return result;
    },
  };
  const inbox = createInbox({ broker: broker as never, peer, log: noLog });
  const seen: string[] = [];
  if (opts.handler) inbox.onMessage((m: InboundMessage) => void seen.push(m.text));

  const world = {
    inbox,
    peer,
    state,
    seen,
    calls,
    queuePoll: (i: Ident, m: M) => void listOf(pollQ, i).push(m),
    deliver: (i: Ident, m: M) => void listOf(delivered, i).push(m),
    failNextAcks: (n: number) => {
      failAcks = n;
    },
    /** hold the answer of the (skip+1)-th next call of `route`; `beforeResult` runs when that call arrives */
    hold: (route: string, o: { skip?: number; beforeResult?: () => void; fail?: boolean } = {}): Hold => {
      let markEntered: () => void = () => {};
      let release: () => void = () => {};
      const entered = new Promise<void>((r) => (markEntered = r));
      const gate = new Promise<void>((r) => (release = r));
      const h: Hold = { route, skip: o.skip ?? 0, beforeResult: o.beforeResult, fail: o.fail, entered, markEntered, gate, release };
      holds.push(h);
      return h;
    },
    /** wait (bounded, no fixed sleep) until the held call has arrived at the fake broker */
    entered: async (h: Hold) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error(`the call to ${h.route} never arrived`)), 5000);
      });
      try {
        await Promise.race([h.entered, limit]);
      } finally {
        clearTimeout(timer);
      }
    },
    acks: () =>
      calls
        .filter((c) => c.route === "/acknowledge-messages")
        .map((c) => ({ url: c.url, id: c.id, ids: c.ids, failed: c.failed })),
  };
  worlds.push({
    release: () => {
      for (const h of holds.splice(0)) h.release();
    },
    stop: () => inbox.stop(),
  });
  return world;
}
type World = ReturnType<typeof makeWorld>;

interface Change {
  name: string;
  apply: (w: World) => void;
  next: Ident;
}
const CHANGES: Change[] = [
  {
    name: "peer id",
    apply: (w) => {
      w.peer.id = "new";
    },
    next: { url: URL_A, id: "new" },
  },
  {
    // the same peer id on another broker: the id alone cannot tell the boundary
    name: "broker URL",
    apply: (w) => {
      w.state.url = URL_B;
    },
    next: { url: URL_B, id: "old" },
  },
];

describe("inbox: pollOnce, /poll-messages in flight across a re-register / broker switch (#32 review 1)", () => {
  for (const change of CHANGES) {
    for (const handler of [false, true]) {
      for (const via of ["poll", "buffered"] as const) {
        it(`${change.name} changes (${handler ? "handler" : "no handler"}, the new message arrives via ${via})`, async () => {
          const w = makeWorld({ handler });
          w.queuePoll(OLD, msg(1, "old body"));
          const hold = w.hold("/poll-messages");
          const first = w.inbox.poll(false);
          await w.entered(hold);
          change.apply(w);
          if (via === "poll") w.queuePoll(change.next, msg(1, "new body"));
          else w.deliver(change.next, msg(1, "new body"));
          hold.release();
          await first;

          const out = (await w.inbox.checkMessages()).map((m) => m.text);
          // the old result is not lost, and each message is read exactly once
          expect([...w.seen, ...out].sort()).toEqual(["new body", "old body"]);
          expect(await w.inbox.checkMessages()).toEqual([]);
          // the only acknowledge is the new registration's own message 1, on the new (url, id)
          expect(w.acks()).toEqual([{ url: change.next.url, id: change.next.id, ids: [1], failed: false }]);
          w.inbox.stop();
        });
      }
    }
  }
});

describe("inbox: pollOnce, retried /acknowledge-messages in flight across a re-register / broker switch (#32 review 1)", () => {
  for (const change of CHANGES) {
    it(`${change.name} changes: the old state does not drop the new message with the same number`, async () => {
      const w = makeWorld({ handler: true });
      w.failNextAcks(1);
      w.queuePoll(OLD, msg(1, "first"));
      await w.inbox.poll(false);
      expect(w.seen).toEqual(["first"]);
      expect(w.acks()).toEqual([{ url: OLD.url, id: OLD.id, ids: [1], failed: true }]);

      const hold = w.hold("/acknowledge-messages");
      const second = w.inbox.poll(false);
      await w.entered(hold);
      change.apply(w);
      w.queuePoll(change.next, msg(1, "new body"));
      hold.release();
      await second;

      expect(w.seen).toEqual(["first", "new body"]);
      expect(w.acks()).toEqual([
        { url: OLD.url, id: OLD.id, ids: [1], failed: true },
        { url: OLD.url, id: OLD.id, ids: [1], failed: false },
        { url: change.next.url, id: change.next.id, ids: [1], failed: false },
      ]);
      // after the held acknowledge: every poll / get-buffered goes to the new (url, id), never the old
      const after = w.calls.slice(w.calls.indexOf(hold.call as Call) + 1).filter((c) => c.route !== "/acknowledge-messages");
      expect(after.length).toBeGreaterThan(0);
      for (const c of after) expect({ route: c.route, url: c.url, id: c.id }).toEqual({ route: c.route, ...change.next });
      w.inbox.stop();
    });
  }
});

describe("inbox: checkMessagesOnce, /get-buffered-messages in flight across a re-register / broker switch (#32 review 2)", () => {
  for (const change of CHANGES) {
    it(`${change.name} changes: the old answer is carried, not acknowledged on the new registration`, async () => {
      const w = makeWorld({ handler: false });
      // the 2nd get-buffered call of the check is the one of checkMessagesOnce itself (the 1st is pollOnce's)
      const hold = w.hold("/get-buffered-messages", { skip: 1, beforeResult: () => w.deliver(OLD, msg(1, "old body")) });
      const check = w.inbox.checkMessages();
      await w.entered(hold);
      change.apply(w);
      w.deliver(change.next, msg(1, "new body"));
      hold.release();

      const out = (await check).map((m) => m.text);
      expect(out).toEqual(["old body", "new body"]);
      expect(await w.inbox.checkMessages()).toEqual([]);
      expect(w.acks()).toEqual([{ url: change.next.url, id: change.next.id, ids: [1], failed: false }]);
      // the new registration's message 1 was fetched from the new (url, id) before it was acknowledged
      const fetched = w.calls.findIndex((c) => c.route === "/get-buffered-messages" && c.url === change.next.url && c.id === change.next.id);
      const acked = w.calls.findIndex((c) => c.route === "/acknowledge-messages");
      expect(fetched).toBeGreaterThan(-1);
      expect(fetched).toBeLessThan(acked);
      w.inbox.stop();
    });
  }
});

describe("inbox: carryOver, the final acknowledge of the buffered ids across a re-register / broker switch (#32 review 3)", () => {
  it("control: without a change the buffered ids are acknowledged on the registration that fetched them", async () => {
    const w = makeWorld({ handler: false });
    w.queuePoll(OLD, msg(1, "old body"));
    await w.inbox.poll(false);
    expect(w.acks()).toEqual([]);
    await w.inbox.carryOver();
    expect(w.acks()).toEqual([{ url: OLD.url, id: OLD.id, ids: [1], failed: false }]);
    expect((await w.inbox.checkMessages()).map((m) => m.text)).toEqual(["old body"]);
    expect(w.acks().length).toBe(1);
    w.inbox.stop();
  });

  for (const change of CHANGES) {
    it(`${change.name} changes while the fetch of carryOver is in flight and that fetch fails: the old buffered ids are not acknowledged on the new registration`, async () => {
      const w = makeWorld({ handler: false });
      w.queuePoll(OLD, msg(1, "old body"));
      await w.inbox.poll(false);
      expect(w.acks()).toEqual([]);

      const hold = w.hold("/poll-messages", { fail: true });
      const carry = w.inbox.carryOver();
      await w.entered(hold);
      change.apply(w);
      w.deliver(change.next, msg(1, "new body"));
      hold.release();
      await carry;
      // the buffered id 1 is the old registration's: on the new one it names another message
      expect(w.acks()).toEqual([]);

      const out = (await w.inbox.checkMessages()).map((m) => m.text);
      expect(out.sort()).toEqual(["new body", "old body"]);
      expect(await w.inbox.checkMessages()).toEqual([]);
      expect(w.acks()).toEqual([{ url: change.next.url, id: change.next.id, ids: [1], failed: false }]);
      w.inbox.stop();
    });
  }

  it("the registration changes in every round of the fetch of carryOver (round limit): the last stashed answer is not acknowledged on the newest registration", async () => {
    const w = makeWorld({ handler: false });
    const steps: Ident[] = [
      { url: URL_A, id: "n1" },
      { url: URL_B, id: "n1" },
      { url: URL_B, id: "n3" },
    ];
    const go = (i: Ident) => {
      w.peer.id = i.id;
      w.state.url = i.url;
    };
    w.queuePoll(OLD, msg(1, "old body"));
    const h1 = w.hold("/poll-messages");
    const h2 = w.hold("/poll-messages");
    const h3 = w.hold("/poll-messages");
    const carry = w.inbox.carryOver();

    await w.entered(h1);
    go(steps[0] as Ident);
    w.queuePoll(steps[0] as Ident, msg(1, "n1 body"));
    h1.release();
    await w.entered(h2);
    go(steps[1] as Ident);
    w.queuePoll(steps[1] as Ident, msg(1, "n2 body"));
    h2.release();
    await w.entered(h3);
    go(steps[2] as Ident);
    w.deliver(steps[2] as Ident, msg(1, "n3 body"));
    h3.release();
    await carry;
    expect(w.acks()).toEqual([]);

    const out = (await w.inbox.checkMessages()).map((m) => m.text);
    expect(out.sort()).toEqual(["n1 body", "n2 body", "n3 body", "old body"]);
    expect(await w.inbox.checkMessages()).toEqual([]);
    const last = steps[2] as Ident;
    expect(w.acks()).toEqual([{ url: last.url, id: last.id, ids: [1], failed: false }]);
    w.inbox.stop();
  });
});

const waitFor = async (cond: () => boolean) => {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise<void>((r) => setTimeout(r, 5));
  expect(cond()).toBe(true);
};

describe("inbox: pollRound, /get-buffered-messages fails after /poll-messages answered (#32 review high 2)", () => {
  it("control, no change: the polled message is read once by the next check and acknowledged once on its registration", async () => {
    const w = makeWorld({ handler: false });
    w.queuePoll(OLD, msg(1, "polled"));
    const hold = w.hold("/get-buffered-messages", { fail: true });
    const first = w.inbox.poll(false).then(() => "resolved", () => "rejected");
    await w.entered(hold);
    hold.release();
    // the failure of the fetch is still reported to the caller
    expect(await first).toBe("rejected");
    expect(w.acks()).toEqual([]);

    expect((await w.inbox.checkMessages()).map((m) => m.text)).toEqual(["polled"]);
    expect(await w.inbox.checkMessages()).toEqual([]);
    expect(w.acks()).toEqual([{ url: OLD.url, id: OLD.id, ids: [1], failed: false }]);
    w.inbox.stop();
  });

  for (const change of CHANGES) {
    it(`${change.name} changes after the failed fetch: the polled message is still read once, not acknowledged on the new registration`, async () => {
      const w = makeWorld({ handler: false });
      w.queuePoll(OLD, msg(1, "polled"));
      const hold = w.hold("/get-buffered-messages", { fail: true });
      const first = w.inbox.poll(false).then(() => "resolved", () => "rejected");
      await w.entered(hold);
      hold.release();
      expect(await first).toBe("rejected");

      change.apply(w);
      w.deliver(change.next, msg(1, "new body"));
      const out = (await w.inbox.checkMessages()).map((m) => m.text);
      // the old broker is not asked again: without the kept copy "polled" could not be read here
      expect(out.sort()).toEqual(["new body", "polled"]);
      expect(await w.inbox.checkMessages()).toEqual([]);
      expect(w.acks()).toEqual([{ url: change.next.url, id: change.next.id, ids: [1], failed: false }]);
      w.inbox.stop();
    });

    it(`${change.name} changes while the failing /get-buffered-messages is in flight: the fetch goes on with the new registration`, async () => {
      const w = makeWorld({ handler: false });
      w.queuePoll(OLD, msg(1, "polled"));
      const hold = w.hold("/get-buffered-messages", { fail: true });
      const first = w.inbox.poll(false).then(() => "resolved", () => "rejected");
      await w.entered(hold);
      change.apply(w);
      w.deliver(change.next, msg(1, "new body"));
      hold.release();
      expect(await first).toBe("resolved");

      const out = (await w.inbox.checkMessages()).map((m) => m.text);
      expect(out.sort()).toEqual(["new body", "polled"]);
      expect(await w.inbox.checkMessages()).toEqual([]);
      expect(w.acks()).toEqual([{ url: change.next.url, id: change.next.id, ids: [1], failed: false }]);
      w.inbox.stop();
    });
  }
});

describe("inbox: a failed /acknowledge-messages that returns after a fetch already made the switch (#32 review high 1)", () => {
  it("same peer id on another broker: the failed old acknowledge is not held for the new registration (its message 1 is not hidden)", async () => {
    const w = makeWorld({ handler: true });
    const next: Ident = { url: URL_B, id: OLD.id };
    w.queuePoll(OLD, msg(1, "first"));
    w.failNextAcks(1);
    const hold = w.hold("/acknowledge-messages");
    const first = w.inbox.poll(false);
    await w.entered(hold);
    expect(w.seen).toEqual(["first"]);

    // the switch is made by a fetch while the acknowledge is in flight: afterwards (url, peer id) look unchanged
    w.state.url = URL_B;
    w.queuePoll(next, msg(1, "new body"));
    const second = w.inbox.poll(false);
    await waitFor(() => w.calls.some((c) => c.route === "/get-buffered-messages" && c.url === URL_B));
    hold.release();
    await Promise.all([first, second]);
    await w.inbox.poll(false);

    expect(w.seen).toEqual(["first", "new body"]);
    expect(w.acks()).toEqual([
      { url: OLD.url, id: OLD.id, ids: [1], failed: true },
      { url: URL_B, id: OLD.id, ids: [1], failed: false },
    ]);
    w.inbox.stop();
  });
});

describe("inbox: checkMessages, the fetch rounds are counted over the whole read (#32 review medium 1)", () => {
  it("the registration changes in every round: 3 /poll-messages in all, what is left is read by the next check, each message once", async () => {
    const w = makeWorld({ handler: false });
    const steps: Ident[] = [
      { url: URL_A, id: "n1" },
      { url: URL_B, id: "n1" },
      { url: URL_B, id: "n3" },
    ];
    const go = (i: Ident) => {
      w.peer.id = i.id;
      w.state.url = i.url;
    };
    const polls = () => w.calls.filter((c) => c.route === "/poll-messages").length;
    w.queuePoll(OLD, msg(1, "old body"));
    const h1 = w.hold("/poll-messages");
    const h2 = w.hold("/poll-messages");
    const h3 = w.hold("/poll-messages");
    const check = w.inbox.checkMessages();

    await w.entered(h1);
    go(steps[0] as Ident);
    w.queuePoll(steps[0] as Ident, msg(1, "n1 body"));
    h1.release();
    await w.entered(h2);
    go(steps[1] as Ident);
    w.queuePoll(steps[1] as Ident, msg(1, "n2 body"));
    h2.release();
    await w.entered(h3);
    go(steps[2] as Ident);
    w.deliver(steps[2] as Ident, msg(1, "n3 body"));
    h3.release();
    const out1 = (await check).map((m) => m.text);
    // one read fetches MAX_FETCH_ROUNDS times in all, not that many per pass of its loop
    expect(polls()).toBe(3);
    expect(w.acks()).toEqual([]);

    const out2 = (await w.inbox.checkMessages()).map((m) => m.text);
    expect([...out1, ...out2].sort()).toEqual(["n1 body", "n2 body", "n3 body", "old body"]);
    expect(await w.inbox.checkMessages()).toEqual([]);
    const last = steps[2] as Ident;
    expect(w.acks()).toEqual([{ url: last.url, id: last.id, ids: [1], failed: false }]);
    w.inbox.stop();
  });
});
