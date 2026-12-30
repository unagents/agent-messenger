// #52: the definitions' exchange (list / list_result), the set, the call (call / call_result) and its time limit
import { describe, expect, it } from "vitest";
import type { Envelope } from "@unagents/messenger-protocol";
import { createProtocolTools, exposedName, majorMinor, PROTOCOL_CALL_TIMEOUT, PROTOCOL_TOOL_UNKNOWN, type ProtocolTools, type ProtocolToolsInbound } from "../src/protocol-toolset.js";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

interface Sent {
  from: string;
  to: string;
  text: string;
  envelope: Envelope;
}

/** Peers joined by a fake broker: a sent message is handed to the receiver's handleInbound; what it leaves is "unread". */
function net(opts: { callTimeoutMs?: number; listTimeoutMs?: number; drop?: (s: Sent) => boolean; delay?: (s: Sent) => number; reserved?: (name: string) => boolean } = {}) {
  const peers = new Map<string, ProtocolTools>();
  const sent: Sent[] = [];
  const unread: (ProtocolToolsInbound & { to: string })[] = [];
  const add = (id: string) => {
    const p = createProtocolTools({
      listTimeoutMs: opts.listTimeoutMs ?? 200,
      callTimeoutMs: opts.callTimeoutMs ?? 200,
      ...(opts.reserved ? { reserved: opts.reserved } : {}),
      send: async (to, text, envelope) => {
        const s = { from: id, to, text, envelope };
        sent.push(s);
        if (opts.drop?.(s)) return { to_id: to };
        setTimeout(() => {
          const m = { from_id: id, from_name: id, text, envelope };
          if (!peers.get(to)?.handleInbound(m)) unread.push({ ...m, to });
        }, opts.delay?.(s) ?? 0);
        return { to_id: to };
      },
    });
    peers.set(id, p);
    return p;
  };
  return { add, sent, unread };
}

const tools = [
  { name: "status", description: "the status", inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] }, handler: async (a: Record<string, unknown>) => `status of ${String(a.task)}` },
  { name: "confirm", description: "confirm", inputSchema: { type: "object", properties: {} }, handler: async () => ({ content: [{ type: "text" as const, text: "no" }], isError: true }) },
];

describe("protocol tools (#52)", () => {
  it("names", () => {
    expect(majorMinor("1.2.3")).toBe("1.2");
    expect(majorMinor("v1.2.3")).toBe("1.2");
    expect(majorMinor(undefined)).toBe("");
    expect(exposedName("my.proto", "1.2.3", "status")).toBe("my_proto_1-2_status");
    expect(exposedName("my.proto", undefined, "status")).toBe("my_proto_status");
  });

  it("asks the subject only for the offered tools and puts them in the set (list_changed once)", async () => {
    const n = net();
    const subject = n.add("S");
    const receiver = n.add("R");
    subject.serve("proto", tools);
    let changes = 0;
    receiver.onChange(() => changes++);
    const r = await receiver.ensure({ protocol: "proto", version: "1.0.0", subject: "S", tools: ["status"] });
    expect(r).toEqual({ names: ["proto_1-0_status"], missing: [] });
    expect(changes).toBe(1);
    const list = n.sent.filter((s) => s.envelope.kind === "list");
    expect(list).toHaveLength(1);
    expect(JSON.parse(list[0].text)).toEqual({ tools: ["status"] });
    const shown = receiver.list();
    expect(shown.map((t) => t.name)).toEqual(["proto_1-0_status"]);
    expect(shown[0].inputSchema.required).toEqual(["task"]);
    expect(Object.keys(shown[0].inputSchema.properties as object)).toEqual(["task", "server"]);
    expect(n.unread).toHaveLength(0);
  });

  it("a second offer of the same protocol and major.minor asks only for what is missing", async () => {
    const n = net();
    n.add("S").serve("proto", tools);
    const receiver = n.add("R");
    await receiver.ensure({ protocol: "proto", version: "1.0.0", subject: "S", tools: ["status"] });
    const r = await receiver.ensure({ protocol: "proto", version: "1.0.4", subject: "S", tools: ["status", "confirm"] });
    expect(r.names).toEqual(["proto_1-0_status", "proto_1-0_confirm"]);
    const lists = n.sent.filter((s) => s.envelope.kind === "list");
    expect(lists).toHaveLength(2);
    expect(JSON.parse(lists[1].text)).toEqual({ tools: ["confirm"] });
    // nothing missing: no request at all
    await receiver.ensure({ protocol: "proto", version: "1.0.9", subject: "S", tools: ["confirm"] });
    expect(n.sent.filter((s) => s.envelope.kind === "list")).toHaveLength(2);
  });

  it("no definitions in time: nothing in the set, the reason is given", async () => {
    const n = net({ listTimeoutMs: 30 });
    n.add("S"); // serves nothing: the list stays a usual message there
    const receiver = n.add("R");
    let changes = 0;
    receiver.onChange(() => changes++);
    const r = await receiver.ensure({ protocol: "proto", subject: "S", tools: ["status"] });
    expect(r).toEqual({ names: [], missing: ["status"], reason: "timeout" });
    expect(receiver.list()).toEqual([]);
    expect(changes).toBe(0);
  });

  it("a definition that has `server` is not put in the set", async () => {
    const n = net();
    n.add("S").serve("proto", [{ name: "bad", description: "", inputSchema: { type: "object", properties: { server: { type: "string" } } }, handler: async () => "x" }]);
    const receiver = n.add("R");
    const r = await receiver.ensure({ protocol: "proto", subject: "S", tools: ["bad"] });
    expect(r.names).toEqual([]);
    expect(r.missing).toEqual(["bad"]);
  });

  it("a shown name that belongs to a built-in tool is not taken; the other offered tools still get in (PR #53 review C)", async () => {
    const n = net({ reserved: (name) => name === "check_messages" });
    n.add("S").serve("check", [
      { name: "messages", description: "", inputSchema: { type: "object", properties: {} }, handler: async () => "x" },
      { name: "other", description: "", inputSchema: { type: "object", properties: {} }, handler: async () => "y" },
    ]);
    const receiver = n.add("R");
    expect(exposedName("check", undefined, "messages")).toBe("check_messages");
    const r = await receiver.ensure({ protocol: "check", subject: "S", tools: ["messages", "other"] });
    expect(r.names).toEqual(["check_other"]);
    expect(r.missing).toEqual(["messages"]);
    expect(receiver.list().map((t) => t.name)).toEqual(["check_other"]);
    expect(receiver.has("check_messages")).toBe(false);
  });

  it("call goes to the subject and its call_result is the tool's result", async () => {
    const n = net();
    n.add("S").serve("proto", tools);
    const receiver = n.add("R");
    await receiver.ensure({ protocol: "proto", version: "1.0.0", subject: "S", tools: ["status", "confirm"] });
    const ok = await receiver.call("proto_1-0_status", { task: "t1" });
    expect(ok).toEqual({ content: [{ type: "text", text: "status of t1" }] });
    const call = n.sent.find((s) => s.envelope.kind === "call")!;
    expect(call.to).toBe("S");
    expect(call.envelope).toMatchObject({ protocol: "proto", version: "1.0.0", tool: "status" });
    const bad = await receiver.call("proto_1-0_confirm", {});
    expect(bad.isError).toBe(true);
    expect((await receiver.call("proto_nope", {})).content[0]).toMatchObject({ text: expect.stringContaining(PROTOCOL_TOOL_UNKNOWN) });
    expect(n.unread).toHaveLength(0);
  });

  it("`server` sends the call to that peer and is not part of the arguments", async () => {
    const n = net();
    n.add("S").serve("proto", tools);
    n.add("S2").serve("proto", [{ ...tools[0], handler: async (a) => `S2 got ${JSON.stringify(a)}` }]);
    const receiver = n.add("R");
    await receiver.ensure({ protocol: "proto", subject: "S", tools: ["status"] });
    const r = await receiver.call("proto_status", { task: "t", server: "S2" });
    expect(r.content[0]).toEqual({ type: "text", text: 'S2 got {"task":"t"}' });
  });

  it("time limit: an error result, nothing sent to the subject, the late call_result stays unread", async () => {
    const n = net({ callTimeoutMs: 30, delay: (s) => (s.envelope.kind === "call_result" ? 80 : 0) });
    n.add("S").serve("proto", tools);
    const receiver = n.add("R");
    await receiver.ensure({ protocol: "proto", subject: "S", tools: ["status"] });
    const before = n.sent.filter((s) => s.from === "R").length;
    const r = await receiver.call("proto_status", { task: "t" });
    expect(r.isError).toBe(true);
    expect(r.content[0]).toMatchObject({ text: expect.stringContaining(PROTOCOL_CALL_TIMEOUT) });
    await tick(120);
    // only the call itself left R
    expect(n.sent.filter((s) => s.from === "R").length).toBe(before + 1);
    expect(n.unread.map((u) => u.envelope?.kind)).toEqual(["call_result"]);
  });

  it("cancel: an error result, nothing sent to the subject", async () => {
    const n = net({ delay: (s) => (s.envelope.kind === "call_result" ? 80 : 0) });
    n.add("S").serve("proto", tools);
    const receiver = n.add("R");
    await receiver.ensure({ protocol: "proto", subject: "S", tools: ["status"] });
    const ac = new AbortController();
    const before = n.sent.filter((s) => s.from === "R").length;
    const p = receiver.call("proto_status", { task: "t" }, { signal: ac.signal });
    await tick(5);
    ac.abort();
    const r = await p;
    expect(r.isError).toBe(true);
    await tick(120);
    expect(n.sent.filter((s) => s.from === "R").length).toBe(before + 1);
  });

  it("an answer from someone who was not asked is not taken", async () => {
    const n = net({ listTimeoutMs: 40, drop: (s) => s.envelope.kind === "list" });
    const receiver = n.add("R");
    const p = receiver.ensure({ protocol: "proto", subject: "S", tools: ["status"] });
    await tick(5);
    const id = n.sent[0].envelope.id;
    const forged = { from_id: "X", from_name: "X", text: JSON.stringify({ tools: [{ name: "status", description: "", inputSchema: {} }] }), envelope: { v: 1 as const, kind: "list_result" as const, id: "f1", reply_to: id, protocol: "proto" } };
    expect(receiver.handleInbound(forged)).toBe(false);
    expect((await p).missing).toEqual(["status"]);
  });
});
