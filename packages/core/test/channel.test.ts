import { describe, expect, it } from "vitest";
import { CHANNEL_METHOD, CONFIRM_TOOL_DESCRIPTOR, createChannelGate, type ChannelEvent } from "../src/tools/index.js";

describe("channel parts from the core (design 5.9)", () => {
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
