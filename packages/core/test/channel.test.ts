import { describe, expect, it } from "vitest";
import { CHANNEL_METHOD, CONFIRM_TOOL_DESCRIPTOR, createChannelGate, unreadEvent, type ChannelEvent } from "../src/channel.js";

describe("channel parts from the core (design 5.9)", () => {
  it("unreadEvent: the 0.14.1 two-argument call has no notice number and no seq in meta; with seq both are there", () => {
    const latest = { id: 7, from_name: "a", from_id: "x1", text: "t" } as never;
    const two = unreadEvent(latest, 2);
    expect(two.content).toBe("未読 2 件（最新 #7・a）。check_messages で読む");
    expect(Object.keys(two.meta)).not.toContain("seq");
    expect(two.meta.count).toBe("2");
    const three = unreadEvent(latest, 2, 4);
    expect(three.content).toBe("未読 2 件（最新 #7・a・通知 4）。check_messages で読む");
    expect(three.meta.seq).toBe("4");
  });
  it("gate: confirm round trip, then the tool runs", async () => {
    const sent: ChannelEvent[] = [];
    const gate = createChannelGate({ send: async (ev) => void sent.push(ev), log: () => {}, onGiveUp: () => {}, newToken: () => "t1" });
    expect(CHANNEL_METHOD).toBe("notifications/claude/channel");
    expect(gate.tools([]).map((t) => t.name)).toEqual([CONFIRM_TOOL_DESCRIPTOR.name]);
    await gate.start();
    expect(sent[0].meta.kind).toBe("confirm");
    const ok = { content: [{ type: "text" as const, text: "ran" }] };
    const before = await gate.call("whoami", {}, async () => ok);
    expect(before.isError).toBe(true);
    const r = await gate.call(CONFIRM_TOOL_DESCRIPTOR.name, { token: "t1" }, async () => ok);
    expect(r.isError).toBeUndefined();
    expect(gate.isConfirmed()).toBe(true);
    expect(await gate.call("whoami", {}, async () => ok)).toBe(ok);
  });
});
