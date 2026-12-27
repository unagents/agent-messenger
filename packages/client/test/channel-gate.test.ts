/**
 * Channel confirm round trip (design 4 章), the event shapes (3.4), the old-broker error (5.3) and the stdio host
 * (tools/list, confirm after initialize).
 */
import { describe, expect, it } from "vitest";
import type { InboundMessage } from "../../core/src/inbox.js";
import {
  CONFIRM_CONTENT,
  createChannelGate,
  HELD_LIMIT,
  messageEvent,
  peerDownEvent,
  pingEvent,
  TOKEN_MISMATCH_TEXT,
  UNCONFIRMED_EXIT_REASON,
  UNCONFIRMED_TEXT,
  unreadEvent,
  type ChannelEvent,
} from "../src/hosts/stdio.js";

function msg(over: Record<string, unknown> = {}): InboundMessage {
  return {
    id: "m1",
    from_id: "p-bob",
    from_name: "bob",
    to_id: "p-me",
    text: "hello",
    sent_at: "2026-12-01T00:00:00Z",
    from_hostname: "h2",
    from_summary: "",
    from_cwd: "/",
    ...over,
  } as unknown as InboundMessage;
}

function setup() {
  const sent: ChannelEvent[] = [];
  const gaveUp: string[] = [];
  let n = 0;
  const gate = createChannelGate({
    send: async (ev) => {
      sent.push(ev);
    },
    log: () => {},
    onGiveUp: (r) => gaveUp.push(r),
    newToken: () => `t${++n}`,
  });
  return { gate, sent, gaveUp };
}

const ok = async () => ({ content: [{ type: "text" as const, text: "real" }] });
const textOf = (r: { content: { text: string }[] }) => r.content[0].text;

describe("channel gate: confirm round trip", () => {
  it("start sends one confirm event with a token", async () => {
    const { gate, sent } = setup();
    await gate.start();
    expect(sent).toEqual([{ content: CONFIRM_CONTENT, meta: { kind: "confirm", token: "t1" } }]);
    expect(gate.isConfirmed()).toBe(false);
  });

  it("the right token confirms; a second call answers already", async () => {
    const { gate } = setup();
    await gate.start();
    const r1 = await gate.call("confirm_channel", { token: "t1" }, ok);
    expect(JSON.parse(textOf(r1))).toEqual({ ok: true, already: false });
    expect(gate.isConfirmed()).toBe(true);
    const r2 = await gate.call("confirm_channel", { token: "t1" }, ok);
    expect(JSON.parse(textOf(r2))).toEqual({ ok: true, already: true });
  });

  it("a wrong token is CHANNEL_TOKEN_MISMATCH and does not confirm", async () => {
    const { gate } = setup();
    await gate.start();
    const r = await gate.call("confirm_channel", { token: "nope" }, ok);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(TOKEN_MISMATCH_TEXT);
    expect(textOf(r).startsWith("CHANNEL_TOKEN_MISMATCH")).toBe(true);
    expect(gate.isConfirmed()).toBe(false);
  });

  it("an unconfirmed call is CHANNEL_UNCONFIRMED, resends confirm with a new token, the old token still works", async () => {
    const { gate, sent } = setup();
    await gate.start();
    let ran = false;
    const r = await gate.call("list_peers", {}, async () => {
      ran = true;
      return ok();
    });
    expect(ran).toBe(false);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(UNCONFIRMED_TEXT);
    expect(textOf(r).startsWith("CHANNEL_UNCONFIRMED")).toBe(true);
    expect(sent.map((e) => e.meta)).toEqual([
      { kind: "confirm", token: "t1" },
      { kind: "confirm", token: "t2" },
    ]);
    const c = await gate.call("confirm_channel", { token: "t1" }, ok);
    expect(c.isError).toBeUndefined();
    expect(gate.isConfirmed()).toBe(true);
    expect(textOf(await gate.call("list_peers", {}, ok))).toBe("real");
  });

  it("the 3rd unconfirmed call errors, then onGiveUp is called", async () => {
    const { gate, gaveUp } = setup();
    await gate.start();
    await gate.call("list_peers", {}, ok);
    await gate.call("list_peers", {}, ok);
    await Promise.resolve();
    expect(gaveUp).toEqual([]);
    const r = await gate.call("list_peers", {}, ok);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(UNCONFIRMED_TEXT);
    await Promise.resolve();
    expect(gaveUp).toEqual([UNCONFIRMED_EXIT_REASON]);
  });

  it("before confirm: message / unread are not sent nor acked; ping / peer_down are held and sent on confirm", async () => {
    const { gate, sent } = setup();
    await gate.start();
    expect(await gate.notifier.push(msg())).toBe(false);
    expect(await gate.notifier.unread(msg(), 1)).toBe(false);
    await gate.notifier.ping(msg({ id: "p1", text: "task-1" }));
    await gate.notifier.peerDown!(msg({ id: "d1", text: JSON.stringify({ reason: "timeout" }) }));
    expect(sent.map((e) => e.meta.kind)).toEqual(["confirm"]);
    await gate.call("confirm_channel", { token: "t1" }, ok);
    // message / unread stay with the inbox and are redelivered through it (test/inbox-once.test.ts)
    expect(sent.map((e) => e.meta.kind)).toEqual(["confirm", "ping", "peer_down"]);
    // after confirm the notifier delivers directly
    expect(await gate.notifier.push(msg({ id: "m2" }))).toBe(true);
    expect(await gate.notifier.unread(msg(), 2)).toBe(true);
  });

  it(`holds at most ${HELD_LIMIT} ping / peer_down events (the oldest is dropped)`, async () => {
    const { gate, sent } = setup();
    await gate.start();
    for (let i = 0; i < HELD_LIMIT + 5; i++) await gate.notifier.ping(msg({ text: `p${i}` }));
    await gate.call("confirm_channel", { token: "t1" }, ok);
    const pings = sent.filter((e) => e.meta.kind === "ping");
    expect(pings).toHaveLength(HELD_LIMIT);
    expect(pings[0].content).toBe("p5");
  });

  it("tools() appends confirm_channel", () => {
    const { gate } = setup();
    const names = gate.tools([{ name: "list_peers", description: "", inputSchema: { type: "object", properties: {} }, annotations: {} } as never]).map((t) => t.name);
    expect(names).toEqual(["list_peers", "confirm_channel"]);
  });
});

describe("channel gate: old broker", () => {
  it("tools answer BROKER_TOO_OLD after onStreamState(old_broker)", async () => {
    const { gate } = setup();
    await gate.start();
    await gate.call("confirm_channel", { token: "t1" }, ok);
    gate.onStreamState("old_broker", { code: "BROKER_TOO_OLD", message: "broker has no /events" });
    const r = await gate.call("list_peers", {}, ok);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("BROKER_TOO_OLD: broker has no /events");
    gate.onStreamState("streaming");
    expect(textOf(await gate.call("list_peers", {}, ok))).toBe("real");
  });
});

describe("channel event shapes (3.4)", () => {
  const safe = (ev: ChannelEvent) => {
    for (const [k, v] of Object.entries(ev.meta)) {
      expect(k).toMatch(/^[A-Za-z0-9_]+$/);
      expect(typeof v).toBe("string");
    }
  };

  it("unread", () => {
    const ev = unreadEvent(msg({ id: 7, meta: { protocol: "x", version: "1" } }), 3, 2);
    expect(ev.content).toBe("未読 3 件（最新 #7・bob・通知 2）。check_messages で読む");
    expect(ev.meta).toEqual({ kind: "unread", count: "3", latest_id: "7", seq: "2", from_name: "bob", from_id: "p-bob", protocol: "x" });
    safe(ev);
  });

  it("unread: same count and sender, next notice differs (seq grows); warning line shape unchanged", async () => {
    const sent: ChannelEvent[] = [];
    const gate = createChannelGate({ send: async (ev) => void sent.push(ev), log: () => {}, onGiveUp: () => {}, newToken: () => "t" });
    await gate.start();
    await gate.call("confirm_channel", { token: "t" }, async () => ({ content: [] }));
    const m = msg({ id: 7 });
    await gate.notifier.unread(m, 2);
    await gate.notifier.unread(m, 2);
    const u = sent.filter((e) => e.meta.kind === "unread");
    expect(u.length).toBe(2);
    expect(u[0].content).not.toBe(u[1].content);
    expect(u.map((e) => e.meta.seq)).toEqual(["1", "2"]);
    expect(u[0].content).toMatch(/^未読 2 件（最新 #7・bob・通知 1）。check_messages で読む$/);
    // the warning line (the center strips it with /^\[agent-messenger warning\][^\n]*\n?/) is not part of the unread text
    const w = "[agent-messenger warning] protocol version mismatch: you sent a@1.0.0, this server serves a@1.1.0";
    expect(w.replace(/^\[agent-messenger warning\][^\n]*\n?/, "")).toBe("");
    expect(u[0].content).not.toContain("[agent-messenger warning]");
  });

  it("message", () => {
    const ev = messageEvent(msg());
    expect(ev.content).toBe("hello");
    expect(ev.meta).toEqual({
      kind: "message",
      message_id: "m1",
      from_name: "bob",
      from_id: "p-bob",
      reply_to: "bob",
      sent_at: "2026-12-01T00:00:00Z",
    });
    safe(ev);
  });

  it("ping", () => {
    const ev = pingEvent(msg({ text: "task-42" }));
    expect(ev).toEqual({ content: "task-42", meta: { kind: "ping", from_name: "bob", from_id: "p-bob" } });
    expect(pingEvent(msg({ text: "" })).content).toBe("ping");
    safe(ev);
  });

  it("peer_down", () => {
    const ev = peerDownEvent(msg({ text: JSON.stringify({ reason: "timeout" }) }));
    expect(ev.content).toBe("bob が落ちた（待っていた返答は来ない）");
    expect(ev.meta).toEqual({ kind: "peer_down", peer_name: "bob", peer_id: "p-bob", reason: "timeout" });
    safe(ev);
  });

  it("no event content starts with the old [agent-messenger] prefix", () => {
    for (const ev of [unreadEvent(msg(), 1, 1), messageEvent(msg()), pingEvent(msg()), peerDownEvent(msg())]) {
      expect(ev.content.startsWith("[agent-messenger]")).toBe(false);
    }
  });
});
