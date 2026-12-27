/**
 * Issue #32 end condition 1: a silent stream (closed by the client's keepalive timeout), the /events "unknown peer"
 * of its reconnect and a rejected heartbeat, all for the same lost registration, register once.
 *
 * Fixed order at a fake broker: the stream says hello and then nothing (the client closes it); the broker forgets
 * the peer and holds both the heartbeat and the stream's reconnect; both are answered in the same tick (in either
 * order); the /register of the re-resolution is held until both answers had time to arrive, so the second trigger
 * meets a re-resolution that is still running, not one that is over (that case is reresolve-double*.test.ts).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient, type MessengerClient } from "../../core/src/messenger.js";
import { listenFree } from "./helpers.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(10);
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

const live = (r: ServerResponse) => !r.destroyed && !r.writableEnded && !!r.socket && !r.socket.destroyed;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe("a silent stream, its reconnect's unknown peer and a rejected heartbeat at the same time register once (#32)", () => {
  for (const first of ["heartbeat", "events"] as const) {
    it(`both answered in one tick, ${first} first, while the re-registration is still running: one /register`, async () => {
      const registered: string[] = [];
      const known = new Set<string>();
      let hold = false;
      const heldHb: ServerResponse[] = [];
      const heldEv: ServerResponse[] = [];
      let holdRegister = false;
      const heldReg: (() => void)[] = [];
      let registerRequests = 0;
      let streamsOpened = 0;
      let firstStreamClosedByClient = false;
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
            if (hold) {
              heldEv.push(res);
              return;
            }
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("unknown peer");
            return;
          }
          res.writeHead(200, { "Content-Type": "application/x-ndjson" });
          res.write(JSON.stringify({ type: "hello", broker_id: "fake", version: "0.12.2", server_time: new Date().toISOString(), keepalive_ms: 15000 }) + "\n");
          streamsOpened = streamsOpened + 1;
          // silent from here on: this server never ends a stream during the test, so a close is the client's timeout
          if (streamsOpened === 1) res.on("close", () => (firstStreamClosedByClient = true));
          return;
        }
        const body = await readBody(req);
        switch (url.pathname) {
          case "/register": {
            registerRequests = registerRequests + 1;
            if (holdRegister) await new Promise<void>((r) => heldReg.push(r));
            seq = seq + 1;
            const id = `p${seq}`;
            known.add(id);
            registered.push(id);
            return json(200, { id, ok: true });
          }
          case "/heartbeat":
            if (known.has(body.id)) return json(200, { ok: true });
            if (hold) {
              heldHb.push(res);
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
            for (const release of heldReg.splice(0)) release();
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
        AGENT_MESSENGER_CONFIG: join(dir, "am-silent-no-config.json"),
        AGENT_MESSENGER_CLIENT_STATE: join(dir, "am-silent-no-state.json"),
        AGENT_MESSENGER_HEARTBEAT_MS: "100",
        // the grace period never ends in this test: the only re-resolution is the one for the lost registration
        AGENT_MESSENGER_GRACE_MS: "600000",
      });
      const client: MessengerClient = createMessengerClient({
        config: cfg,
        log: (m) => logs.push(m),
        name: "silent",
        brokerClient: undefined,
        streamTiming: { keepaliveTimeoutMs: 500, reconnectMinMs: 50, reconnectMaxMs: 100 },
      });
      cleanups.push(() => client.close());
      await client.connect();
      expect(registered).toEqual(["p1"]);
      // the first stream is open (hello sent) before the broker forgets the peer: the stream that goes silent is this one
      expect(await until(() => streamsOpened === 1, 5000)).toBe(true);

      // the broker forgets p1 and answers neither the heartbeat nor the stream's reconnect
      hold = true;
      known.delete("p1");
      // the silent stream is closed by the client (keepalive timeout); its reconnect and a heartbeat wait at the broker
      const waiting = await until(() => firstStreamClosedByClient && heldHb.some(live) && heldEv.some(live), 10000);
      // a failed wait says which of the three did not happen
      expect(
        waiting,
        JSON.stringify({ firstStreamClosedByClient, streamsOpened, heldHb: heldHb.length, liveHb: heldHb.filter(live).length, heldEv: heldEv.length, liveEv: heldEv.filter(live).length, registerRequests, logs: logs.slice(-25) })
      ).toBe(true);
      expect(registered).toEqual(["p1"]);

      // both rejections in the same tick; the re-registration they start is held
      hold = false;
      holdRegister = true;
      const answerHb = () => {
        for (const r of heldHb.splice(0)) {
          if (!live(r)) continue;
          r.writeHead(200, { "Content-Type": "application/json" });
          r.end(JSON.stringify({ ok: false, error: "unknown peer" }));
        }
      };
      const answerEv = () => {
        for (const r of heldEv.splice(0)) {
          if (!live(r)) continue;
          r.writeHead(404, { "Content-Type": "text/plain" });
          r.end("unknown peer");
        }
      };
      if (first === "heartbeat") {
        answerHb();
        answerEv();
      } else {
        answerEv();
        answerHb();
      }

      // one /register is on its way; the other trigger (and later heartbeats / reconnects for p1) arrive while it waits
      expect(await until(() => heldReg.length === 1, 5000)).toBe(true);
      await sleep(400);
      expect(registerRequests).toBe(2);
      expect(heldReg.length).toBe(1);

      holdRegister = false;
      for (const release of heldReg.splice(0)) release();
      expect(await until(() => registered.length === 2 && logs.some((m) => m.startsWith("broker=")), 5000)).toBe(true);
      await sleep(800);

      expect(registered).toEqual(["p1", "p2"]);
      expect(registerRequests).toBe(2);
      expect(client.peer.id).toBe("p2");
      expect(logs.filter((m) => m.startsWith("Re-resolving broker")).length).toBe(1);
    }, 30000);
  }
});
