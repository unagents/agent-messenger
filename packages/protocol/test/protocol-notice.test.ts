// Protocol notice (#52): `protocol` on a `message` line of /events, and `tools` on an event envelope.
import { describe, expect, it } from "vitest";
import { createEventDecoder, FEATURE_PROTOCOL_NOTICE, type Envelope, type MessageEvent, type StreamEvent } from "../src/index.js";

function decode(line: unknown): StreamEvent[] {
  const dec = createEventDecoder();
  const out: StreamEvent[] = [];
  for (const l of dec.push(new TextEncoder().encode(`${JSON.stringify(line)}\n`))) if (l.ok) out.push(l.event);
  return out;
}

const base = { type: "message", message_id: 7, mode: "pull", from_id: "p1", from_name: "subject" };

describe("protocol notice (#52)", () => {
  it("feature name", () => {
    expect(FEATURE_PROTOCOL_NOTICE).toBe("protocol-notice");
  });

  it("an event envelope can carry tool ids", () => {
    const envelope: Envelope = { v: 1, kind: "event", id: "e1", protocol: "demo", tools: ["status"] };
    expect(envelope.tools).toEqual(["status"]);
  });

  it("a message line with protocol decodes as a protocol notice", () => {
    const protocol = { name: "demo", version: "1.2.0", subject_id: "p1", subject_name: "subject" };
    const want: MessageEvent = { ...base, type: "message", mode: "pull", protocol };
    expect(decode({ ...base, protocol: { ...protocol, extra: 1 } })).toEqual([want]);
  });

  it("no version, no subject name", () => {
    expect(decode({ ...base, protocol: { name: "demo", subject_id: "p1" } })).toEqual([{ ...base, protocol: { name: "demo", subject_id: "p1", subject_name: "" } }]);
  });

  it("a line without protocol is an ordinary notice", () => {
    const [e] = decode(base);
    expect(e).toEqual(base);
    expect("protocol" in (e as object)).toBe(false);
  });

  it.each([
    ["not an object", "demo"],
    ["array", []],
    ["no name", { subject_id: "p1" }],
    ["empty name", { name: "", subject_id: "p1" }],
    ["no subject", { name: "demo" }],
    ["empty subject", { name: "demo", subject_id: "" }],
  ])("a malformed protocol is dropped and the line stays an ordinary notice: %s", (_why, protocol) => {
    expect(decode({ ...base, protocol })).toEqual([base]);
  });
});
