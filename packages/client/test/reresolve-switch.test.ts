/**
 * Form 118 (3): a broker switch through the messenger's re-resolution, with two fake brokers (like
 * reresolve-double.test.ts). A forgets the session (/events 404 unknown peer, /health down), the re-resolution takes B.
 * A message kept unread on A and B's message with the same id are both returned once, and attach (the real attachTo)
 * gives an unread notice for B's message after the switch.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { AgentMessenger } from "../../core/src/index.js";
import { CONFIRM_TOOL_DESCRIPTOR } from "../../core/src/channel.js";
import { baseEnv, listenFree } from "./helpers.js";

async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise<void>((r) => setTimeout(r, 20));
  }
  return cond();
}

function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => {
      try {
        resolve(s ? JSON.parse(s) : {});
      } catch {
        resolve({});
      }
    });
  });
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

type Msg = { id: number; from_id: string; from_name: string; text: string; sent_at: string; mode: "pull"; delivered: boolean; acked: boolean };

/** a fake broker: register / heartbeat / events / poll / buffered / acknowledge, messages per peer id */
async function fakeBroker(name: string) {
  const known = new Set<string>();
  const streams = new Map<string, ServerResponse>();
  const inbox = new Map<string, Msg[]>();
  const acks: { id: string; ids: number[] }[] = [];
  /** /health answers 503 (set once the 404 unknown peer went out after goDown, so the stream still asks /events) */
  let down = false;
  let forgotten = false;
  let seq = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/health") {
      if (down) return json(503, { status: "down" });
      return json(200, { status: "ok", version: "0.14.0", id: name, port: 0, peers: known.size, features: ["events"] });
    }
    if (url.pathname === "/events") {
      const id = url.searchParams.get("id") ?? "";
      if (!known.has(id)) {
        if (forgotten) down = true;
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("unknown peer");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      res.write(JSON.stringify({ type: "hello", broker_id: name, version: "0.14.0", server_time: new Date().toISOString(), keepalive_ms: 15000 }) + "\n");
      streams.set(id, res);
      return;
    }
    const body = await readBody(req);
    const mine = (id: string) => inbox.get(id) ?? [];
    const wire = (m: Msg) => ({ id: m.id, from_id: m.from_id, from_name: m.from_name, text: m.text, sent_at: m.sent_at, mode: m.mode });
    switch (url.pathname) {
      case "/register": {
        seq = seq + 1;
        const id = `${name}-p${seq}`;
        known.add(id);
        return json(200, { id, ok: true });
      }
      case "/heartbeat":
        return json(200, known.has(body.id) ? { ok: true } : { ok: false, error: "unknown peer" });
      case "/poll-messages": {
        const out = mine(body.id).filter((m) => !m.delivered && !m.acked);
        for (const m of out) m.delivered = true;
        return json(200, { messages: out.map(wire) });
      }
      case "/get-buffered-messages":
        return json(200, { messages: mine(body.id).filter((m) => !m.acked).map(wire) });
      case "/acknowledge-messages": {
        const ids: number[] = body.message_ids ?? [];
        acks.push({ id: body.id, ids });
        for (const m of mine(body.id)) if (ids.includes(m.id)) m.acked = true;
        return json(200, { ok: true });
      }
      case "/list-peers":
        return json(200, []);
      default:
        return json(200, { ok: true });
    }
  });
  const port = await listenFree(server as unknown as import("node:net").Server);
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      })
  );
  return {
    url: `http://127.0.0.1:${port}`,
    acks,
    known,
    streams,
    /** a pull message to the only registered peer, announced on its stream */
    deliver(id: number, text: string) {
      const peer = [...known][known.size - 1];
      const list = inbox.get(peer) ?? [];
      list.push({ id, from_id: "bob-id", from_name: "bob", text, sent_at: new Date().toISOString(), mode: "pull", delivered: false, acked: false });
      inbox.set(peer, list);
      streams.get(peer)?.write(JSON.stringify({ type: "message", message_id: id, mode: "pull", from_id: "bob-id", from_name: "bob" }) + "\n");
    },
    /** forget the session: the next /events is 404 unknown peer, and /health stops answering after it */
    goDown() {
      forgotten = true;
      known.clear();
      for (const s of streams.values()) s.destroy();
      streams.clear();
    },
  };
}

describe("form 118 (3): a switch through the messenger's re-resolution", () => {
  it("A's unread message and B's same id are both returned once; attach notices B's after the switch", async () => {
    const a = await fakeBroker("A");
    const b = await fakeBroker("B");
    const dir = process.env.TMPDIR ?? process.cwd();
    const logs: string[] = [];
    const m = new AgentMessenger({
      env: {
        ...baseEnv(),
        HOME: dir,
        AGENT_MESSENGER_DISCOVERY: "off",
        AGENT_MESSENGER_CONFIG: join(dir, "am-switch-no-config.json"),
        AGENT_MESSENGER_CLIENT_STATE: join(dir, "am-switch-no-state.json"),
        AGENT_MESSENGER_NAME: "sw",
      },
      brokers: [a.url, b.url],
      log: (s) => logs.push(s),
    });
    const server = new Server({ name: "t", version: "0" }, { capabilities: {}, instructions: m.instructions() });
    await m.attach(server);
    const notes: { method: string; params?: any }[] = [];
    const client = new Client({ name: "c", version: "0" });
    client.fallbackNotificationHandler = async (n) => void notes.push(n as any);
    const [ta, tb] = InMemoryTransport.createLinkedPair();
    await server.connect(ta);
    await client.connect(tb);
    cleanups.push(async () => {
      await m.close().catch(() => {});
      await client.close().catch(() => {});
    });
    await m.connect();
    expect(a.known.size).toBe(1);
    const channel = () => notes.filter((n) => n.method === "notifications/claude/channel");
    const unread = () => channel().filter((n) => n.params.meta.kind === "unread");
    expect(await until(() => channel().some((n) => n.params.meta.kind === "confirm"), 3000)).toBe(true);
    const token = channel().find((n) => n.params.meta.kind === "confirm")!.params.meta.token;
    const r = await client.callTool({ name: CONFIRM_TOOL_DESCRIPTOR.name, arguments: { token } });
    expect(r.isError).toBeUndefined();

    // A: message 1 arrives and stays unread (attach notices it once and keeps it)
    expect(await until(() => a.streams.size === 1, 3000)).toBe(true);
    a.deliver(1, "from a");
    expect(await until(() => unread().length === 1, 3000)).toBe(true);

    // A forgets the session: the stream's 404 re-resolves to B
    a.goDown();
    if (!(await until(() => b.streams.size === 1, 5000))) console.log(logs.join("\n"));
    expect(b.streams.size).toBe(1);
    expect(logs).toContain("Re-resolving broker (events: unknown peer)");
    const before = unread().length;

    // B: message with the same id 1
    b.deliver(1, "from b");
    expect(await until(() => unread().length > before, 3000)).toBe(true);
    // form 117 (4): the first notice after the switch does not count the message carried from A
    expect(unread().at(-1)!.params.meta.count).toBe("1");
    // one notice for it, not two
    await new Promise<void>((r) => setTimeout(r, 300));
    expect(unread().length).toBe(before + 1);

    // check_messages returns both, once each; only B's id is acknowledged, at B
    const got = await m.check_messages();
    expect(got.messages.map((x) => x.text).sort()).toEqual(["from a", "from b"]);
    const again = await m.check_messages();
    expect(again.messages).toEqual([]);
    expect(a.acks).toEqual([]);
    expect(b.acks.flatMap((x) => x.ids)).toEqual([1]);
  }, 20000);
});
