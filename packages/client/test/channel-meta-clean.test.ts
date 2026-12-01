/**
 * Sender-chosen strings in channel events are tidied (line breaks / control characters → one space, cut to 256),
 * peer_down reason is one of the known values or "unknown" (review decision 6).
 */
import { describe, expect, it } from "vitest";
import { cleanMetaText, META_TEXT_MAX, peerDownReason } from "../src/channel-meta.js";
import type { InboundMessage } from "../src/inbox.js";
import { messageEvent, peerDownEvent, pingEvent, unreadEvent } from "../src/hosts/stdio.js";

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

describe("cleanMetaText", () => {
  it("replaces line breaks and control characters with one space", () => {
    expect(cleanMetaText("a\nb")).toBe("a b");
    expect(cleanMetaText("a\r\n\tb")).toBe("a b");
    expect(cleanMetaText("a\u0000b\u007fc d")).toBe("a b c d");
  });
  it("keeps quotes and < >", () => {
    expect(cleanMetaText(`"x" <y> 'z'`)).toBe(`"x" <y> 'z'`);
  });
  it("cuts to 256 characters", () => {
    expect(META_TEXT_MAX).toBe(256);
    expect(cleanMetaText("x".repeat(300))).toBe("x".repeat(256));
    expect(cleanMetaText("あ".repeat(300))!.length).toBe(256);
  });
  it("passes undefined / null through", () => {
    expect(cleanMetaText(undefined)).toBeUndefined();
    expect(cleanMetaText(null)).toBeUndefined();
  });
});

describe("peerDownReason", () => {
  it("keeps the known values, else unknown", () => {
    for (const r of ["timeout", "unregistered", "disconnected"]) expect(peerDownReason(r)).toBe(r);
    expect(peerDownReason("evil\nreason")).toBe("unknown");
    expect(peerDownReason(undefined)).toBe("unknown");
    expect(peerDownReason(3)).toBe("unknown");
  });
});

describe("events tidy sender-chosen strings", () => {
  const bad = "ev\nil\u0007name" + "x".repeat(300);
  const cleaned = cleanMetaText(bad)!;

  it("message: from_name, reply_to, protocol, protocol_warning", () => {
    const ev = messageEvent(msg({ from_name: bad, meta: { protocol: "p\nq" }, protocol_warning: "w\r\nv" }));
    expect(ev.meta.from_name).toBe(cleaned);
    expect(ev.meta.reply_to).toBe(cleaned);
    expect(ev.meta.protocol).toBe("p q");
    expect(ev.meta.protocol_warning).toBe("w v");
    expect(ev.content).toBe("hello");
  });

  it("unread: from_name, protocol, protocol_warning", () => {
    const ev = unreadEvent(msg({ from_name: bad, meta: { protocol: "p\nq" }, protocol_warning: "w\nv" }), 2);
    expect(ev.meta.from_name).toBe(cleaned);
    expect(ev.meta.protocol).toBe("p q");
    expect(ev.meta.protocol_warning).toBe("w v");
  });

  it("ping: subject and from_name", () => {
    const ev = pingEvent(msg({ from_name: bad, text: "task\n42" }));
    expect(ev.content).toBe("task 42");
    expect(ev.meta.from_name).toBe(cleaned);
  });

  it("peer_down: peer_name tidied, unknown reason, non-JSON body not copied", () => {
    const ev = peerDownEvent(msg({ from_name: "b\nob", text: JSON.stringify({ reason: "x\ny" }) }));
    expect(ev.meta.peer_name).toBe("b ob");
    expect(ev.meta.reason).toBe("unknown");
    expect(ev.content).toBe("b ob が落ちた（待っていた返答は来ない）");
    expect(peerDownEvent(msg({ text: "not json\n<x>" })).meta.reason).toBe("unknown");
    expect(peerDownEvent(msg({ text: "null" })).meta.reason).toBe("unknown");
    expect(peerDownEvent(msg({ text: JSON.stringify({ reason: "disconnected" }) })).meta.reason).toBe("disconnected");
  });
});
