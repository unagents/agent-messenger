// design 6.5 「載せる口」: attach on the official SDK's Server (the SDK is a test-only dependency, hoisted from the workspace)
import { describe, expect, it } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentMessenger, MCP_ALREADY_CONNECTED } from "../src/index.js";
import { createToolSet, TOOLS, ABORTED_TEXT } from "../src/tools/index.js";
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
    // after the confirm the real tool runs (not connected: the registry's answer)
    const after = await client.callTool({ name: "whoami", arguments: {} });
    expect(JSON.stringify(after.content)).toContain("Not registered");
    (m.tools as unknown as { changed(): void }).changed();
    await tick();
    expect(notes.some((n) => n.method === "notifications/tools/list_changed")).toBe(true);
    await m.close();
    await client.close();
  });

  it("channel: false has no channel capability, no confirm_channel and no gate", async () => {
    const { m, client, notes } = await setup(false);
    expect(client.getServerCapabilities()?.experimental).toBeUndefined();
    const list = await client.listTools();
    expect(list.tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(notes.length).toBe(0);
    const r = await client.callTool({ name: "whoami", arguments: {} });
    expect(JSON.stringify(r.content)).toContain("Not registered");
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

describe("ToolSet (design 5.8)", () => {
  it("call ends with ABORTED when the signal is cancelled; onChange can be removed", async () => {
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
    expect(r.content[0].text).toBe(ABORTED_TEXT);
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
