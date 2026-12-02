/**
 * Two triggers of the re-resolution (/events "unknown peer" and a rejected heartbeat) for the same lost
 * registration must register once. The heartbeat is held at a fake broker until the stream's re-resolution has
 * registered again, so its rejection (for the old id) arrives after that re-resolution is over.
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

describe("re-resolution runs once per lost registration", () => {
  it("a heartbeat rejected for the old id after the stream already re-registered does not register again", async () => {
    const registered: string[] = [];
    const known = new Set<string>();
    let holdHeartbeats = false;
    const held: { res: ServerResponse; id: string }[] = [];
    const streams = new Map<string, ServerResponse>();
    let seq = 0;

    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const json = (code: number, body: unknown) => {
        res.writeHead(code, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === "/health") return json(200, { status: "ok", version: "0.12.2", id: "fake", port: 0, peers: known.size, features: ["events"] });
      if (url.pathname === "/events") {
        const id = url.searchParams.get("id") ?? "";
        if (!known.has(id)) {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end("unknown peer");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        res.write(JSON.stringify({ type: "hello", broker_id: "fake", version: "0.12.2", server_time: new Date().toISOString(), keepalive_ms: 15000 }) + "\n");
        streams.set(id, res);
        return;
      }
      const body = await readBody(req);
      switch (url.pathname) {
        case "/register": {
          seq = seq + 1;
          const id = `p${seq}`;
          known.add(id);
          registered.push(id);
          return json(200, { id, ok: true });
        }
        case "/heartbeat":
          if (known.has(body.id)) return json(200, { ok: true });
          if (holdHeartbeats) {
            held.push({ res, id: body.id });
            return;
          }
          return json(200, { ok: false, error: "unknown peer" });
        case "/poll-messages":
        case "/get-buffered-messages":
          return json(200, { messages: [] });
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

    const dir = process.env.TMPDIR ?? process.cwd();
    const logs: string[] = [];
    const cfg = loadConfig({
      AGENT_MESSENGER_HOST: "127.0.0.1",
      AGENT_MESSENGER_PORT: String(port),
      AGENT_MESSENGER_DISCOVERY: "off",
      AGENT_MESSENGER_CONFIG: join(dir, "am-double-no-config.json"),
      AGENT_MESSENGER_CLIENT_STATE: join(dir, "am-double-no-state.json"),
      AGENT_MESSENGER_HEARTBEAT_MS: "100",
    });
    const client: MessengerClient = createMessengerClient({ config: cfg, log: (m) => logs.push(m), name: "dbl", brokerClient: undefined });
    cleanups.push(() => client.close());
    await client.connect();
    expect(registered).toEqual(["p1"]);
    expect(await until(() => streams.has("p1"), 5000)).toBe(true);

    // the broker forgets p1; the heartbeat notices first but its answer is held
    holdHeartbeats = true;
    known.delete("p1");
    expect(await until(() => held.length > 0, 5000)).toBe(true);

    // the stream notices too (reconnect → 404 unknown peer) and re-registers as p2
    streams.get("p1")!.destroy();
    expect(await until(() => registered.length === 2 && logs.some((m) => m.startsWith("broker=")), 5000)).toBe(true);
    expect(logs).toContain("Re-resolving broker (events: unknown peer)");

    // now the held heartbeat(s) for p1 are rejected: that registration is already replaced
    holdHeartbeats = false;
    for (const h of held.splice(0)) {
      h.res.writeHead(200, { "Content-Type": "application/json" });
      h.res.end(JSON.stringify({ ok: false, error: "unknown peer" }));
    }
    await new Promise<void>((r) => setTimeout(r, 600));

    expect(registered).toEqual(["p1", "p2"]);
    expect(client.peer.id).toBe("p2");
    expect(logs.filter((m) => m.startsWith("Re-resolving broker")).length).toBe(1);
  }, 20000);
});
