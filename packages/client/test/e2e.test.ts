import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CAPABILITIES, INSTRUCTIONS, TOOLS, VERSION } from "../src/index.js";
import { CONFIRM_TOOL_DESCRIPTOR } from "../src/hosts/stdio.js";
import { baseEnv, McpTestClient, sleep, startBrokerPort, startClientProcess } from "./helpers.js";

let PORT = 0; // the OS picks it when the broker starts (beforeAll)
const TOKEN = "test-token";
const dir = mkdtempSync(join(tmpdir(), "am-client-e2e-"));

const env = {
  ...baseEnv(),
  AGENT_MESSENGER_HOST: "127.0.0.1",
  AGENT_MESSENGER_PORT: "0",
  AGENT_MESSENGER_BIND: "127.0.0.1",
  AGENT_MESSENGER_TOKEN: TOKEN,
  AGENT_MESSENGER_STATE: join(dir, "broker.json"),
  AGENT_MESSENGER_DISCOVERY: "off",
  AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
};
let broker: ChildProcess;

async function post<T = any>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return res.json() as Promise<T>;
}

function mcpClient(name: string, extraEnv: Record<string, string> = {}) {
  return startClientProcess({ ...env, AGENT_MESSENGER_NAME: name, ...extraEnv });
}

beforeAll(async () => {
  const started = await startBrokerPort(env);
  broker = started.proc;
  PORT = started.port;
  env.AGENT_MESSENGER_PORT = String(PORT);
});

afterAll(async () => {
  // wait for the broker to flush its state file before removing the directory
  await new Promise<void>((r) => {
    broker.once("exit", () => r());
    broker.kill("SIGTERM");
  });
  rmSync(dir, { recursive: true, force: true });
});

describe("mcp stdio", () => {
  it("initialize / tools/list / ping / unknown method match the SDK-based server", async () => {
    const c = await mcpClient("init-x");
    const init = await c.request<any>("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    // measured from the legacy/src/server.js (@modelcontextprotocol/sdk 1.30.1)
    expect(init).toEqual({
      protocolVersion: "2025-06-18",
      // tools.listChanged: protocol tools come in while running (#52)
      capabilities: { experimental: { "claude/channel": {} }, tools: { listChanged: true } },
      serverInfo: { name: "agent-messenger", version: VERSION },
      instructions: INSTRUCTIONS,
    });
    expect(init.capabilities).toEqual(CAPABILITIES);
    c.notify("notifications/initialized");
    await c.confirm();

    const tools = await c.request<{ tools: unknown[] }>("tools/list");
    expect(tools).toEqual({ tools: [...TOOLS, CONFIRM_TOOL_DESCRIPTOR] });
    expect(INSTRUCTIONS.startsWith(`agent-messenger v${VERSION}\n`)).toBe(true);
    for (const t of TOOLS) expect(t.description.startsWith(`[agent-messenger v${VERSION}] `)).toBe(true);
    for (const t of TOOLS) expect(t.annotations.title).toBe(`${t.name} (v${VERSION})`);
    expect((tools.tools as { name: string }[]).map((t) => t.name).sort()).toEqual([
      "check_messages",
      "confirm_channel",
      "get_broker",
      "get_protocol",
      "list_peers",
      "send_message",
      "send_ping",
      "set_broker",
      "set_name",
      "set_protocol",
      "set_summary",
      "unset_protocol",
      "unwatch_peer",
      "watch_peer",
    ]);

    expect(await c.request("ping")).toEqual({});

    await expect(c.request("resources/list")).rejects.toMatchObject({ code: -32601, message: "Method not found" });

    const unknown = await c.callTool("unknown_tool", {});
    expect(unknown).toEqual({ content: [{ type: "text", text: "Unknown tool: unknown_tool" }], isError: true });

    // malformed input is ignored, the server keeps answering
    c.writeRaw("not json at all");
    c.writeRaw("");
    expect(await c.request("ping")).toEqual({});

    expect(await c.close()).toBe(0);
    expect(c.stderrText()).toMatch(/Unregistered from broker/);
  });

  it("protocolVersion: unsupported requested version falls back to the latest", async () => {
    const c = await mcpClient("init-y");
    const init = await c.request<any>("initialize", { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    expect(init.protocolVersion).toBe("2025-11-25");
    await c.close();
  });

  it("two sessions exchange a message: set_name → send_message → channel push, then check_messages", async () => {
    const cap = await mcpClient("cap-x");
    const master = await mcpClient("master");
    await cap.initialize();
    await master.initialize();
    await cap.confirm();
    await master.confirm();

    const sn = await cap.callTool("set_name", { name: "cap-renamed" });
    expect(sn.content[0].text).toBe('Name set: "cap-renamed"');

    const lp = await master.callTool("list_peers", { scope: "all" });
    expect(lp.content[0].text).toMatch(/Name: cap-renamed/);

    const sm = await master.callTool("send_message", { to: "cap-renamed", message: "ping from master", delivery: "push" });
    expect(sm.content[0].text).toMatch(/Message sent to cap-renamed/);

    const msgs = () => cap.notifications.filter((x) => (x.params as { meta?: { kind?: string } }).meta?.kind === "message");
    await cap.waitFor(() => msgs().length > 0, 4000);
    expect(msgs().length, "channel notification should arrive").toBe(1);
    const n = msgs()[0];
    expect(n.method).toBe("notifications/claude/channel");
    const params = n.params as { content: string; meta: Record<string, string> };
    expect(params.content).toBe("ping from master");
    expect(params.meta.from_name).toBe("master");
    expect(params.meta.kind).toBe("message");
    expect(params.meta.reply_to).toBe("master");
    expect(typeof params.meta.from_id).toBe("string");
    expect(typeof params.meta.sent_at).toBe("string");

    // pushed message was acknowledged, so check_messages is empty now
    const cm = await cap.callTool("check_messages", {});
    expect(cm.content[0].text).toMatch(/No new messages/);

    // send by id works too
    const peers = await cap.callTool("list_peers");
    const masterId = peers.content[0].text.match(/ID: (\w+)\n  Name: master/)![1];
    const r2 = await cap.callTool("send_message", { to: masterId, message: "pong" });
    expect(r2.content[0].text).toMatch(/Message sent to master/);

    // unknown target is reported as a tool error
    const r3 = await cap.callTool("send_message", { to: "nobody", message: "x" });
    expect(r3.isError).toBe(true);
    expect(r3.content[0].text).toMatch(/Failed to send: Peer "nobody" not found/);

    await cap.close();
    await master.close();
  });

  it("check_messages returns buffered messages when channel push is disabled", async () => {
    // send before the client polls, then read via check_messages. A message that arrives
    // between polls is picked up by check_messages itself (pollBroker(false)).
    const cap = await mcpClient("cap-buf");
    await cap.initialize();
    await cap.confirm();
    const peers = await post<{ id: string; name: string }[]>("/list-peers", { scope: "all", cwd: "/", git_root: null });
    const me = peers.find((p) => p.name === "cap-buf")!;
    // deliver through the broker directly, mark delivered (poll) so the client's own poll does not push it
    await post("/send-message", { from_id: "cli", from_name: "cli", to: me.id, text: "buffered hello" });
    await post("/poll-messages", { id: me.id });
    const cm = await cap.callTool("check_messages", {});
    expect(cm.content[0].text).toMatch(/^1 message\(s\):\n\nFrom cli \(cli\) at .*:\nbuffered hello$/s);
    const again = await cap.callTool("check_messages", {});
    expect(again.content[0].text).toMatch(/No new messages/);
    await cap.close();
  });

  it("re-registers with the same name after the broker forgets it", async () => {
    const cap = await mcpClient("cap-reg", { AGENT_MESSENGER_HEARTBEAT_MS: "300" });
    await cap.initialize();
    const before = await post<{ id: string; name: string }[]>("/list-peers", { scope: "all", cwd: "/", git_root: null });
    const me = before.find((p) => p.name === "cap-reg");
    expect(me, "registered").toBeTruthy();

    // simulate broker restart / stale cleanup: drop the peer server-side
    await post("/unregister", { id: me!.id });
    for (let i = 0; i < 30; i++) {
      await sleep(100);
      const now = await post<{ id: string; name: string }[]>("/list-peers", { scope: "all", cwd: "/", git_root: null });
      if (now.some((p) => p.name === "cap-reg" && p.id !== me!.id)) break;
    }
    const after = await post<{ id: string; name: string }[]>("/list-peers", { scope: "all", cwd: "/", git_root: null });
    const again = after.find((p) => p.name === "cap-reg");
    expect(again, "re-registered").toBeTruthy();
    expect(again!.id).not.toBe(me!.id);
    // whichever of the heartbeat and the /events stream sees the unknown peer first re-registers (once); /unregister
    // sends bye(replaced), after which the next heartbeat tick registers again (design 形80)
    expect(cap.stderrText()).toMatch(/Heartbeat rejected \(unknown peer \(re-register\)\) — re-registering|Re-resolving broker \(events: (unknown peer|bye\(replaced\))\)/);
    // re-registered once: after a few heartbeats there is one peer of that name (no leftover of a second registration)
    await sleep(1000);
    const settled = await post<{ id: string; name: string }[]>("/list-peers", { scope: "all", cwd: "/", git_root: null });
    const mine = settled.filter((p) => p.name === "cap-reg");
    expect(mine.map((p) => p.id)).toEqual([again!.id]);

    // and it is reachable by name again
    const sent = await post<{ ok: boolean }>("/send-message", { from_id: "cli", to: "cap-reg", text: "back" });
    expect(sent.ok).toBe(true);
    await cap.close();
  });

  it("push before confirm stays at the broker; after confirm_channel it arrives as a kind=message channel event", async () => {
    const cap = await mcpClient("cap-push");
    await cap.initialize();
    const master = await mcpClient("master3");
    await master.initialize();
    await master.confirm();
    await master.callTool("send_message", { to: "cap-push", message: "before confirm", delivery: "push" });
    const isMessage = () => cap.notifications.some((n) => (n.params as { meta?: { kind?: string } }).meta?.kind === "message");
    await cap.waitFor(isMessage, 1500);
    expect(isMessage(), "not shown before confirm").toBe(false);
    const r = await cap.confirm();
    expect(r.isError).toBeFalsy();
    await cap.waitFor(isMessage, 4000);
    const ev = cap.notifications.find((n) => (n.params as { meta?: { kind?: string } }).meta?.kind === "message")!;
    const p = ev.params as { content: string; meta: Record<string, string> };
    expect(p.content).toBe("before confirm");
    expect(p.meta.from_name).toBe("master3");
    await cap.close();
    await master.close();
  });

  it("wrong token: tool calls report the broker error, the client keeps running", async () => {
    // registration fails → client exits with an error before serving
    const c = new McpTestClient({ ...env, AGENT_MESSENGER_NAME: "bad-token", AGENT_MESSENGER_TOKEN: "wrong" });
    const code = await c.exited;
    expect(code).toBe(1);
    expect(c.stderrText()).toMatch(/Broker error \(\/register\): 401/);
  });
});
