/**
 * Push body limit (0.13.1): the client refuses a push over 500 code points before it reaches the broker
 * (an old broker would take it), with the same code and words as the broker; a broker refusal is shown as is.
 */
import * as protocol from "@unagents/messenger-protocol";
import { describe, expect, it, vi } from "vitest";
import { PUSH_BODY_MAX_CHARS, PUSH_BODY_TOO_LONG, pushBodyError } from "../src/constants.js";
import { createProtocolState } from "../src/protocols.js";
import { TOOL_DEFS } from "../src/tools/defs.js";
import type { ToolContext } from "../src/tools/types.js";

const sendTool = TOOL_DEFS.find((d) => d.name === "send_message")!;

function ctxWith(post: (...a: unknown[]) => Promise<unknown>): ToolContext {
  return {
    broker: { post: post as never },
    peer: { id: "me000001", name: "me" } as never,
    inbox: {} as never,
    protocols: createProtocolState(),
  };
}

describe("push body limit constants", () => {
  it("equal the protocol's", () => {
    expect(PUSH_BODY_MAX_CHARS).toBe(protocol.PUSH_BODY_MAX_CHARS);
    expect(PUSH_BODY_TOO_LONG).toBe(protocol.PUSH_BODY_TOO_LONG);
    for (const t of ["a".repeat(500), "a".repeat(501), "あ".repeat(501), "😀".repeat(501), "x".repeat(10000)]) {
      for (const m of ["push", "pull", "ping", undefined]) expect(pushBodyError(m, t)).toBe(protocol.pushBodyError(m, t));
    }
  });

  it("counts code points: 500 is fine, 501 refused, emoji is 1", () => {
    expect(pushBodyError("push", "a".repeat(500))).toBeUndefined();
    expect(pushBodyError("push", "あ".repeat(500))).toBeUndefined();
    expect(pushBodyError("push", "😀".repeat(500))).toBeUndefined();
    expect(pushBodyError("push", "😀".repeat(501))).toContain("501 characters");
    expect(pushBodyError("pull", "a".repeat(10000))).toBeUndefined();
    const e = pushBodyError("push", "a".repeat(501))!;
    expect(e.startsWith("PUSH_BODY_TOO_LONG:")).toBe(true);
    expect(e).toContain("500");
    expect(e).toContain('"pull"');
  });
});

describe("send_message tool", () => {
  it("refuses a 501-character push before posting to the broker", async () => {
    const post = vi.fn(async () => ({ ok: true, to_id: "x", to_name: "x", message_id: 1 }));
    const r = await sendTool.handler({ to: "rx", message: "a".repeat(501), delivery: "push" }, ctxWith(post));
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe(`Failed to send: ${pushBodyError("push", "a".repeat(501))}`);
    expect(post).not.toHaveBeenCalled();
  });

  it("sends a 500-character push and a 10000-character pull", async () => {
    const post = vi.fn(async () => ({ ok: true, to_id: "x", to_name: "x", message_id: 1 }));
    expect((await sendTool.handler({ to: "rx", message: "😀".repeat(500), delivery: "push" }, ctxWith(post))).isError).toBeUndefined();
    expect((await sendTool.handler({ to: "rx", message: "a".repeat(10000) }, ctxWith(post))).isError).toBeUndefined();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("shows a broker refusal as is", async () => {
    const error = protocol.pushBodyError("push", "a".repeat(501));
    const post = vi.fn(async () => ({ ok: false, error, code: "PUSH_BODY_TOO_LONG" }));
    const r = await sendTool.handler({ to: "rx", message: "short", delivery: "push" }, ctxWith(post));
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe(`Failed to send: ${error}`);
  });

  it("description names the 500-character push limit", () => {
    expect(JSON.stringify(sendTool.inputSchema)).toContain("push is limited to 500 characters");
  });
});
