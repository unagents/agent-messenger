/**
 * Fixes of the independent review R1 (0.14.1): the order of a retry (1), the constructor's errors (2), the retry
 * wait on a broker switch (4), the code of a bare `code` property and of the camelCase copies (6).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentMessenger } from "../src/agent-messenger.js";
import { CodedError, createPeerState } from "../src/peer.js";
import { createInbox } from "../src/inbox.js";
import type { InboundMessage } from "../src/inbox.js";
import { toCoded } from "../src/protocol-error.js";

function msg(id: number, text: string) {
  return { id, from_id: "b1", from_name: "bob", text, sent_at: "2026-12-01T00:00:00Z", mode: "pull" as const };
}

function setup() {
  let url = "http://a";
  const next: Record<string, ReturnType<typeof msg>[]> = {};
  const acks: number[] = [];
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
      if (route === "/acknowledge-messages") acks.push(...body.message_ids);
      return { ok: true };
    },
  };
  const peer = createPeerState({ name: "me" });
  peer.id = "me";
  const inbox = createInbox({ broker: broker as never, peer, log: () => {} });
  return { inbox, acks, next, switchTo: (u: string) => void (url = u) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("R1 1: a failed message stops the first pass too", () => {
  it("[1,2,3] with id 1 failing once: fail1 → (timer) → ok1 → ok2 → ok3, acknowledged 1, 2, 3", async () => {
    vi.useFakeTimers();
    const s = setup();
    const calls: string[] = [];
    let failed = false;
    s.inbox.onMessage((m: InboundMessage) => {
      if (m.id === 1 && !failed) {
        failed = true;
        calls.push("fail1");
        throw new Error("boom");
      }
      calls.push(`ok${m.id}`);
    });
    s.next["http://a"] = [msg(1, "a"), msg(2, "b"), msg(3, "c")];
    await s.inbox.poll(false);
    expect(calls).toEqual(["fail1"]);
    expect(s.acks).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(["fail1", "ok1", "ok2", "ok3"]);
    expect(s.acks).toEqual([1, 2, 3]);
    s.inbox.stop();
  });
});

describe("R1 2: the constructor's errors are CodedError", () => {
  it.each([999, 0, 1.5, "2", Number.NaN, 401])("instanceId %s → INVALID_ARGUMENT", (v) => {
    let err: unknown;
    try {
      new AgentMessenger({ instanceId: v as number });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CodedError);
    expect((err as CodedError).code).toBe("INVALID_ARGUMENT");
    expect((err as CodedError).message.startsWith("INVALID_ARGUMENT: ")).toBe(true);
  });
});

describe("R1 4: carryOver (a broker switch) empties the retry wait", () => {
  it("the same id arriving after carryOver is handed over at once, not after the retry timer", async () => {
    const s = setup();
    const calls: string[] = [];
    let first = true;
    s.inbox.onMessage((m: InboundMessage) => {
      calls.push(`${m.id}:${m.text}`);
      if (first) {
        first = false;
        throw new Error("boom");
      }
    });
    s.next["http://a"] = [msg(1, "before")];
    await s.inbox.poll(false);
    expect(calls).toEqual(["1:before"]);
    await s.inbox.carryOver();
    // the url the inbox sees does not change here (a restart on the same url, or a switch not seen yet): only carryOver clears the wait
    s.next["http://a"] = [msg(1, "after")];
    await s.inbox.poll(false);
    expect(calls).toEqual(["1:before", "1:after"]);
    expect(s.acks).toContain(1);
    s.inbox.stop();
  });
});

describe("R1 6: toCoded", () => {
  it("a Node system error's code is not taken over: UNKNOWN, the cause stays", () => {
    const cause = new Error("inner");
    const e = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1", { cause }), { code: "ECONNREFUSED" });
    const c = toCoded(e);
    expect(c.code).toBe("UNKNOWN");
    expect(c.message.startsWith("UNKNOWN: ")).toBe(true);
    expect((c as Error & { cause?: unknown }).cause).toBe(cause);
  });

  it("a code of core / the broker is still taken over", () => {
    expect(toCoded(Object.assign(new Error("x"), { code: "NAME_TAKEN" })).code).toBe("NAME_TAKEN");
  });

  it("getProtocol (camelCase copy) before connect has the code of get_protocol: NOT_CONNECTED", async () => {
    const m = new AgentMessenger({ log: () => {}, autoStartBroker: false });
    const snake = await m.get_protocol({ name: "x" }).catch((e: CodedError) => e);
    const camel = await m.getProtocol("x").catch((e: CodedError) => e);
    expect((snake as CodedError).code).toBe("NOT_CONNECTED");
    expect((camel as CodedError).code).toBe("NOT_CONNECTED");
    expect((camel as CodedError).message.startsWith("NOT_CONNECTED: ")).toBe(true);
  });
});
