/**
 * More orders of the same lost registration: a protocol call answered `unknown peer` after the stream already
 * registered again, and an /events 404 for the old id that arrives after the heartbeat already registered again.
 * Each must register once.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient, type MessengerClient } from "../../core/src/messenger.js";
import { listenFree } from "./helpers.js";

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

interface Fake {
  registered: string[];
  known: Set<string>;
  streams: Map<string, ServerResponse>;
  heldEvents: ServerResponse[];
  heldUnset: ServerResponse[];
  unsetIds: string[];
  flags: { holdEvents: boolean; holdUnset: boolean; rejectHb: boolean };
  port: number;
}

async function fakeBroker(): Promise<Fake> {
  const f: Fake = {
    registered: [],
    known: new Set<string>(),
    streams: new Map<string, ServerResponse>(),
    heldEvents: [],
    heldUnset: [],
    unsetIds: [],
    flags: { holdEvents: false, holdUnset: false, rejectHb: false },
    port: 0,
  };
  let seq = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/health") return json(200, { status: "ok", version: "0.12.2", id: "fake", port: 0, peers: f.known.size, features: ["events"] });
    if (url.pathname === "/events") {
      const id = url.searchParams.get("id") ?? "";
      if (!f.known.has(id)) {
        if (f.flags.holdEvents) {
          f.heldEvents.push(res);
          return;
        }
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("unknown peer");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      res.write(JSON.stringify({ type: "hello", broker_id: "fake", version: "0.12.2", server_time: new Date().toISOString(), keepalive_ms: 15000 }) + "\n");
      f.streams.set(id, res);
      return;
    }
    const body = await readBody(req);
    switch (url.pathname) {
      case "/register": {
        seq = seq + 1;
        const id = `p${seq}`;
        f.known.add(id);
        f.registered.push(id);
        return json(200, { id, ok: true });
      }
      case "/heartbeat":
        if (f.known.has(body.id) || !f.flags.rejectHb) return json(200, { ok: true });
        return json(200, { ok: false, error: "unknown peer" });
      case "/unset-protocol":
        f.unsetIds.push(body.id);
        if (f.flags.holdUnset) {
          f.heldUnset.push(res);
          return;
        }
        if (!f.known.has(body.id)) return json(200, { ok: false, error: "unknown peer" });
        return json(200, { ok: true, removed: 0 });
      case "/poll-messages":
      case "/get-buffered-messages":
        return json(200, { messages: [] });
      default:
        return json(200, { ok: true });
    }
  });
  f.port = await listenFree(server as unknown as import("node:net").Server);
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      })
  );
  return f;
}

function startClient(f: Fake, heartbeatMs: string, logs: string[], tag: string): MessengerClient {
  const dir = process.env.TMPDIR ?? process.cwd();
  const cfg = loadConfig({
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(f.port),
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, `am-${tag}-no-config.json`),
    AGENT_MESSENGER_CLIENT_STATE: join(dir, `am-${tag}-no-state.json`),
    AGENT_MESSENGER_HEARTBEAT_MS: heartbeatMs,
  });
  const client = createMessengerClient({ config: cfg, log: (m) => logs.push(m), name: tag, brokerClient: undefined });
  cleanups.push(() => client.close());
  return client;
}

describe("re-resolution runs once per lost registration (more orders)", () => {
  it("a protocol call answered unknown peer after the stream already re-registered retries with the new id, no new /register", async () => {
    const f = await fakeBroker();
    const logs: string[] = [];
    const client = startClient(f, "600000", logs, "dblproto");
    await client.connect();
    expect(f.registered).toEqual(["p1"]);
    expect(await until(() => f.streams.has("p1"), 5000)).toBe(true);

    // the call goes out for p1 and its answer is held
    f.flags.holdUnset = true;
    const call = client.unsetProtocol("x");
    expect(await until(() => f.heldUnset.length > 0, 5000)).toBe(true);

    // the broker forgets p1; the stream notices (reconnect → 404 unknown peer) and re-registers as p2
    f.known.delete("p1");
    f.streams.get("p1")!.destroy();
    expect(await until(() => f.registered.length === 2 && logs.some((m) => m.startsWith("broker=")), 5000)).toBe(true);
    expect(logs).toContain("Re-resolving broker (events: unknown peer)");

    // now the held call is answered unknown peer (for p1): it must retry as p2 without registering again
    f.flags.holdUnset = false;
    for (const r of f.heldUnset.splice(0)) {
      r.writeHead(200, { "Content-Type": "application/json" });
      r.end(JSON.stringify({ ok: false, error: "unknown peer" }));
    }
    await expect(call).resolves.toBeUndefined();
    await new Promise<void>((r) => setTimeout(r, 300));

    expect(f.registered).toEqual(["p1", "p2"]);
    expect(client.peer.id).toBe("p2");
    expect(f.unsetIds).toEqual(["p1", "p2"]);
    expect(logs.filter((m) => m.startsWith("Re-resolving broker")).length).toBe(1);
  }, 20000);

  it("an /events 404 for the old id arriving after the heartbeat already re-registered does not register again", async () => {
    const f = await fakeBroker();
    const logs: string[] = [];
    const client = startClient(f, "100", logs, "dblrev");
    await client.connect();
    expect(f.registered).toEqual(["p1"]);
    expect(await until(() => f.streams.has("p1"), 5000)).toBe(true);

    // the broker forgets p1; the stream reconnects with p1 and that answer is held (heartbeats still pass)
    f.flags.holdEvents = true;
    f.known.delete("p1");
    f.streams.get("p1")!.destroy();
    expect(await until(() => f.heldEvents.length > 0, 5000)).toBe(true);

    // the heartbeat notices first and re-registers as p2
    f.flags.rejectHb = true;
    expect(await until(() => f.registered.length === 2 && logs.some((m) => m.startsWith("broker=")), 5000)).toBe(true);
    expect(logs).toContain("Re-resolving broker (heartbeat rejected)");

    // now the held /events (opened as p1) gets 404 unknown peer: that registration is already replaced
    f.flags.holdEvents = false;
    for (const r of f.heldEvents.splice(0)) {
      r.writeHead(404, { "Content-Type": "text/plain" });
      r.end("unknown peer");
    }
    await new Promise<void>((r) => setTimeout(r, 600));

    expect(f.registered).toEqual(["p1", "p2"]);
    expect(client.peer.id).toBe("p2");
    expect(logs.filter((m) => m.startsWith("Re-resolving broker")).length).toBe(1);
  }, 20000);
});
