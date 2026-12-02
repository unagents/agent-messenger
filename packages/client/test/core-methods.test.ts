/**
 * core stage 2, S2-6 unit 2 (design 5.2〜5.5, 6.5 "name and before connect"): the methods named like the tools take the
 * tool's arguments and return the tool's result as data; before connect they reject with NOT_CONNECTED and send
 * nothing. A fake broker client and a tiny /events server (hello only).
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { AgentMessenger, NOT_CONNECTED } from "../../core/src/index.js";

const noLog = () => {};
const cfgEnv = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off" };

const bob = {
  id: "b1",
  name: "bob",
  pid: 1,
  hostname: "h",
  cwd: "/w",
  git_root: null,
  tty: null,
  summary: "s",
  registered_at: "2026-12-01T00:00:00Z",
  last_seen: "2026-12-01T00:00:00Z",
};

function fakeBroker(url: string, over: Record<string, unknown> = {}) {
  const calls: { route: string; body: unknown }[] = [];
  const answers: Record<string, unknown> = {
    "/register": { id: "me" },
    "/send-message": { ok: true, to_id: "b1", to_name: "bob", message_id: 7 },
    "/list-peers": [bob],
    "/poll-messages": { messages: [] },
    "/get-buffered-messages": { messages: [] },
    "/watch": { ok: true, target_id: "b1", target_name: "bob" },
    "/unwatch": { ok: true, removed: 1 },
    ...over,
  };
  return {
    calls,
    setUrl: () => {},
    getUrl: () => url,
    health: async () => ({ status: "ok", features: ["events"] }),
    post: async (route: string, body: unknown) => {
      calls.push({ route, body });
      return route in answers ? answers[route] : { ok: true };
    },
  };
}

const servers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of servers.splice(0)) await c();
});

async function helloServer(): Promise<string> {
  const socks = new Set<Socket>();
  const server = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => {
      s.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
      const t = '{"type":"hello","broker_id":"f","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":60000}\n';
      s.write(`${Buffer.byteLength(t).toString(16)}\r\n${t}\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(
    () =>
      new Promise<void>((r) => {
        for (const x of socks) x.destroy();
        server.close(() => r());
      })
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function connected(over: Record<string, unknown> = {}) {
  const b = fakeBroker(await helloServer(), over);
  const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 2000 } });
  await m.connect();
  servers.unshift(() => m.close());
  return { b, m };
}

const toolText = async (m: AgentMessenger, name: string, args: Record<string, unknown>) => {
  const r = await m.registry.call(name, args);
  return { text: r.content[0]?.text ?? "", isError: r.isError === true };
};

describe("methods named like the tools: before connect", () => {
  it("the send / read methods reject with NOT_CONNECTED and send nothing", async () => {
    const b = fakeBroker("http://127.0.0.1:1");
    const m = new AgentMessenger({ env: cfgEnv, log: noLog, brokerClient: b as never });
    const calls: [string, () => Promise<unknown>][] = [
      ["list_peers", () => m.list_peers()],
      ["send_message", () => m.send_message({ to: "bob", message: "hi" })],
      ["send_ping", () => m.send_ping({ to: "bob" })],
      ["check_messages", () => m.check_messages()],
      ["get_protocol", () => m.get_protocol({ name: "p" })],
      ["get_broker", () => m.get_broker()],
      ["watch_peer", () => m.watch_peer({ to: "bob" })],
      ["unwatch_peer", () => m.unwatch_peer({ to: "bob" })],
    ];
    for (const [name, call] of calls) await expect(call(), name).rejects.toMatchObject({ code: NOT_CONNECTED });
    expect(b.calls).toHaveLength(0);
  });
});

describe("methods named like the tools: after connect (the tool's result as data)", () => {
  it("send_message: same request as the tool, SendResult as data", async () => {
    const { b, m } = await connected();
    const r = await m.send_message({ to: "bob", message: "hi", delivery: "push" });
    expect(r).toMatchObject({ to_id: "b1", to_name: "bob", message_id: 7 });
    const tool = await toolText(m, "send_message", { to: "bob", message: "hi", delivery: "push" });
    expect(tool.text).toContain(`Message sent to ${r.to_name} (${r.to_id}) (delivery: push).`);
    const sends = b.calls.filter((c) => c.route === "/send-message").map((c) => c.body);
    expect(sends[0]).toEqual(sends[1]);
  });

  it("send_message await_reply: sent, then watched (watch in the data)", async () => {
    const { b, m } = await connected();
    const r = await m.send_message({ to: "bob", message: "hi", await_reply: true });
    expect(r.watch).toEqual({ target_id: "b1", target_name: "bob" });
    expect(b.calls.find((c) => c.route === "/watch")?.body).toMatchObject({ id: "me", target: "b1" });
  });

  it("send_ping, list_peers, check_messages, watch_peer, unwatch_peer", async () => {
    const { b, m } = await connected();
    expect(await m.send_ping({ to: "bob", subject: "t1" })).toMatchObject({ to_id: "b1", to_name: "bob" });
    expect(b.calls.find((c) => c.route === "/send-message")?.body).toMatchObject({ to: "bob", text: "t1", mode: "ping" });
    const peers = await m.list_peers({ scope: "all" });
    expect(peers.map((p) => p.id)).toEqual(["b1"]);
    expect((await toolText(m, "list_peers", { scope: "all" })).text).toContain(`Found ${peers.length} peer(s)`);
    expect(await m.check_messages()).toEqual({ messages: [] });
    expect((await toolText(m, "check_messages", {})).text).toBe("No new messages.");
    expect(await m.watch_peer({ to: "bob" })).toEqual({ target_id: "b1", target_name: "bob" });
    expect(await m.unwatch_peer({ to: "bob" })).toEqual({ removed: 1 });
    expect((await toolText(m, "unwatch_peer", { to: "bob" })).text).toBe("Unwatched bob (removed: 1).");
  });

  it("a refused watch rejects with the tool's text", async () => {
    const { m } = await connected({ "/watch": { ok: false, error: "no such peer" } });
    await expect(m.watch_peer({ to: "x" })).rejects.toThrow("Failed to watch: no such peer");
    expect((await toolText(m, "watch_peer", { to: "x" })).text).toBe("Failed to watch: no such peer");
  });

  it("get_broker returns the same BrokerInfo the tool formats", async () => {
    const { m } = await connected();
    const info = await m.get_broker();
    expect(info).toEqual(await m.getBroker());
  });
});
