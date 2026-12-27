// design 6.5 「載せる口」: attach on the official SDK's Server (the SDK is a test-only dependency, hoisted from the workspace)
import { describe, expect, it } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentMessenger, ALREADY_ATTACHED, CALL_CANCELLED, MCP_ALREADY_CONNECTED } from "../src/index.js";
import { createToolSet, TOOLS, CALL_CANCELLED_TEXT } from "../src/tools/index.js";
import { attachTo } from "../src/attach.js";
import { CONFIRM_TOOL_DESCRIPTOR } from "../src/channel.js";

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function setup(channel?: boolean) {
  const m = new AgentMessenger({ log: () => {} });
  const server = new Server({ name: "t", version: "0" }, { capabilities: {}, instructions: m.instructions() });
  await m.attach(server, channel === undefined ? {} : { channel });
  const notes: { method: string; params?: any }[] = [];
  const client = new Client({ name: "c", version: "0" });
  client.fallbackNotificationHandler = async (n) => void notes.push(n as any);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  await tick();
  return { m, server, client, notes };
}

describe("attach on the SDK Server (design 5.15)", () => {
  it("initialize capability, tools/list, channel confirm, tools/call, list_changed", async () => {
    const { m, client, notes } = await setup();
    expect(client.getServerCapabilities()).toMatchObject({ tools: { listChanged: true }, experimental: { "claude/channel": {} } });
    expect(client.getInstructions()).toBe(m.instructions());
    const list = await client.listTools();
    expect(list.tools.map((t) => t.name)).toEqual([...TOOLS.map((t) => t.name), CONFIRM_TOOL_DESCRIPTOR.name]);
    const confirm = notes.find((n) => n.method === "notifications/claude/channel");
    expect(confirm?.params.meta.kind).toBe("confirm");
    const before = await client.callTool({ name: "whoami", arguments: {} });
    expect(before.isError).toBe(true);
    expect(JSON.stringify(before.content)).toContain("CHANNEL_UNCONFIRMED");
    const ok = await client.callTool({ name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token: confirm!.params.meta.token } });
    expect(ok.isError).toBeUndefined();
    // after the confirm the runner runs: before connect it is NOT_CONNECTED like the methods (form 109 (4))
    const after = await client.callTool({ name: "whoami", arguments: {} });
    expect(JSON.stringify(after.content)).toContain("NOT_CONNECTED");
    (m.tools as unknown as { changed(): void }).changed();
    await tick();
    expect(notes.some((n) => n.method === "notifications/tools/list_changed")).toBe(true);
    await m.close();
    await client.close();
  });

  it("the give up closes the messenger with a CHANNEL_UNCONFIRMED state error (form 124 (1))", async () => {
    const { m, client } = await setup();
    const states: { state: string; code?: string }[] = [];
    m.on("state", (e, next) => {
      states.push({ state: e.state, code: e.error?.code });
      next();
    });
    for (let i = 0; i < 3; i++) await client.callTool({ name: "whoami", arguments: {} });
    await tick();
    expect(m.state().state).toBe("closed");
    expect(m.state().error?.code).toBe("CHANNEL_UNCONFIRMED");
    expect(states).toContainEqual({ state: "closed", code: "CHANNEL_UNCONFIRMED" });
    await client.close();
  });

  it("channel: false has no channel capability, no confirm_channel and no gate", async () => {
    const { m, client, notes } = await setup(false);
    expect(client.getServerCapabilities()?.experimental).toBeUndefined();
    const list = await client.listTools();
    expect(list.tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(notes.length).toBe(0);
    const r = await client.callTool({ name: "whoami", arguments: {} });
    expect(JSON.stringify(r.content)).toContain("NOT_CONNECTED");
    await m.close();
    await client.close();
  });

  it("attach after the server connected is MCP_ALREADY_CONNECTED", async () => {
    const m = new AgentMessenger({ log: () => {} });
    const server = new Server({ name: "t", version: "0" }, { capabilities: {} });
    const [a] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await expect(m.attach(server)).rejects.toMatchObject({ code: MCP_ALREADY_CONNECTED });
    await m.close();
    await server.close();
  });

  it("other methods still reach the earlier fallback; unknown ones are method-not-found", async () => {
    const m = new AgentMessenger({ log: () => {} });
    const server = new Server({ name: "t", version: "0" }, { capabilities: {} });
    server.fallbackRequestHandler = async (req) => ({ echoed: req.method });
    await m.attach(server, { channel: false });
    expect(await server.fallbackRequestHandler!({ method: "x/y" } as any, { signal: new AbortController().signal } as any)).toEqual({ echoed: "x/y" });
    await m.close();
  });
});

describe("attach details (form 107)", () => {
  it("a second attach is ALREADY_ATTACHED (also after close)", async () => {
    const m = new AgentMessenger({ log: () => {} });
    const s1 = new Server({ name: "t", version: "0" }, { capabilities: {} });
    const s2 = new Server({ name: "t", version: "0" }, { capabilities: {} });
    await m.attach(s1, { channel: false });
    await expect(m.attach(s2, { channel: false })).rejects.toMatchObject({ code: ALREADY_ATTACHED });
    await m.close();
    await expect(m.attach(s2, { channel: false })).rejects.toMatchObject({ code: ALREADY_ATTACHED });
  });

  it("close() removes attach's listeners: no list_changed after close", async () => {
    const { m, client, notes } = await setup(false);
    (m.tools as unknown as { changed(): void }).changed();
    await tick();
    expect(notes.filter((n) => n.method === "notifications/tools/list_changed").length).toBe(1);
    await m.close();
    (m.tools as unknown as { changed(): void }).changed();
    await tick();
    expect(notes.filter((n) => n.method === "notifications/tools/list_changed").length).toBe(1);
    await client.close();
  });

  it("notifications/cancelled over the SDK aborts the call's signal and the result is CALL_CANCELLED", async () => {
    const m = new AgentMessenger({ log: () => {} });
    const server = new Server({ name: "t", version: "0" }, { capabilities: {} });
    // a tool that never answers on its own (the runner side; the default tools answer at once when not connected)
    const hanging = createToolSet({ list: () => [], call: () => new Promise(() => {}) });
    let seen: AbortSignal | undefined;
    let result: Promise<unknown> | undefined;
    const tools = m.tools as { call: typeof hanging.call };
    tools.call = (name, args, opts) => {
      seen = opts?.signal;
      result = hanging.call(name, args, opts);
      return result as ReturnType<typeof hanging.call>;
    };
    await m.attach(server, { channel: false });
    const client = new Client({ name: "c", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    const ac = new AbortController();
    const call = client.callTool({ name: "whoami", arguments: {} }, undefined, { signal: ac.signal });
    await tick();
    expect(seen?.aborted).toBe(false);
    ac.abort("stop");
    await expect(call).rejects.toBeDefined();
    await tick();
    expect(seen?.aborted).toBe(true);
    const r = (await result) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe(CALL_CANCELLED_TEXT);
    await m.close();
    await client.close();
  });

  it("the gate gets the raw stream error: the old-broker text has its code once (748e887)", async () => {
    let feed: (state: any, error: any) => void = () => {};
    const server = new Server({ name: "t", version: "0" }, { capabilities: {} });
    const sent: { method: string; params?: any }[] = [];
    server.notification = async (n: any) => void sent.push(n);
    attachTo(
      {
        tools: createToolSet({ list: () => [], call: async () => ({ content: [{ type: "text", text: "ran" }] }) }),
        log: () => {},
        on: () => () => {},
        setDefaultAction: () => () => {},
        redeliverKept: async () => {},
        onTaken: () => () => {},
        onAcked: () => () => {},
        onBrokerSwitch: () => () => {},
        onStreamState: (fn) => void (feed = fn),
        close: async () => {},
      },
      server,
      {}
    );
    const extra = { signal: new AbortController().signal } as any;
    server.oninitialized!();
    await tick();
    const token = sent.find((n) => n.method === "notifications/claude/channel")!.params.meta.token;
    await server.fallbackRequestHandler!({ method: "tools/call", params: { name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token } } } as any, extra);
    feed("old_broker", { code: "BROKER_TOO_OLD", message: "the broker is too old" });
    const r = (await server.fallbackRequestHandler!({ method: "tools/call", params: { name: "whoami", arguments: {} } } as any, extra)) as any;
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe("BROKER_TOO_OLD: the broker is too old");
    feed("connected", null);
    const r2 = (await server.fallbackRequestHandler!({ method: "tools/call", params: { name: "whoami", arguments: {} } } as any, extra)) as any;
    expect(r2.content[0].text).toBe("ran");
  });
});

describe("ToolSet (design 5.8)", () => {
  it("call ends with CALL_CANCELLED when the signal is cancelled; onChange can be removed", async () => {
    let release = () => {};
    const ts = createToolSet({
      list: () => [],
      call: () => new Promise((r) => (release = () => r({ content: [{ type: "text", text: "late" }] }))),
    });
    const ac = new AbortController();
    const p = ts.call("slow", {}, { signal: ac.signal });
    ac.abort();
    const r = await p;
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe(CALL_CANCELLED_TEXT);
    expect(r.content[0].text.startsWith(`${CALL_CANCELLED}: `)).toBe(true);
    release();
    let n = 0;
    const off = ts.onChange(() => n++);
    ts.changed();
    off();
    ts.changed();
    expect(n).toBe(1);
  });

  it("the default set lists TOOL_DEFS (same as TOOLS)", () => {
    const m = new AgentMessenger({ log: () => {} });
    expect(m.tools.list()).toEqual(TOOLS);
    void m.close();
  });
});
