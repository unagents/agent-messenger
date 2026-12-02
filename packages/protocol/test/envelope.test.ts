import { describe, expect, it } from "vitest";
import {
  ENVELOPE_ID_PATTERN,
  ENVELOPE_KINDS,
  ENVELOPE_MAX_BYTES,
  ENVELOPE_TOOL_PATTERN,
  ENVELOPE_VERSION,
  FEATURE_ENVELOPE,
  INVALID_ENVELOPE,
  NAME_PENDING,
  NAME_TAKEN,
  type Envelope,
  type Message,
  type RelayedMessage,
  type SendMessageRequest,
} from "../src/index.js";

describe("envelope (0.14.0)", () => {
  it("exports the constants of the design 5.18", () => {
    expect(ENVELOPE_VERSION).toBe(1);
    expect(ENVELOPE_KINDS).toEqual(["list", "list_result", "call", "call_result", "event"]);
    expect(ENVELOPE_MAX_BYTES).toBe(1024);
    expect(FEATURE_ENVELOPE).toBe("envelope");
    expect(INVALID_ENVELOPE).toBe("INVALID_ENVELOPE");
    expect(NAME_PENDING).toBe("NAME_PENDING");
    expect(NAME_TAKEN).toBe("NAME_TAKEN");
  });

  it("id and tool patterns", () => {
    for (const re of [ENVELOPE_ID_PATTERN, ENVELOPE_TOOL_PATTERN]) {
      expect(re.test("abc_D-9")).toBe(true);
      expect(re.test("a".repeat(64))).toBe(true);
      expect(re.test("a".repeat(65))).toBe(false);
      expect(re.test("")).toBe(false);
      expect(re.test("a.b")).toBe(false);
    }
  });

  it("types carry the envelope", () => {
    const envelope: Envelope = { v: 1, kind: "call", id: "x1", protocol: "p", tool: "t" };
    const req: SendMessageRequest = { to: "a", envelope };
    const msg: Message = {
      id: 1, from_id: "a", from_name: "a", to_id: "b", text: "", sent_at: "", delivered: 0, acknowledged: 0, envelope,
    };
    const relayed: RelayedMessage = { from_id: "a", from_name: "a", to_name: "b", text: "", sent_at: "", envelope };
    expect(req.envelope).toBe(msg.envelope);
    expect(relayed.envelope?.kind).toBe("call");
  });
});
