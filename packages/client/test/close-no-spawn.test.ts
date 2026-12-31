/**
 * Issue #34 end condition 3: close() stops the start of the local broker. Library client (core source, the path the
 * Node hosts use) with autoStartBroker on, a fake local broker and a broker command that only records its pid.
 *
 * "close": the broker stops answering; the re-resolution after the grace period waits in /health; close() is called;
 * the broker goes away. The broker command is never run.
 * "control": the same steps without close(): the broker command is run (so the case above can see a start), and
 * after close() it is not run again over more than one retry interval (RESOLVE_RETRY_MS = 5 s).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../core/src/config.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import { listenFree } from "./helpers.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(20);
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

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) {
    try {
      await cleanups.pop()!();
    } catch {
      // the next cleanup still runs
    }
  }
});

/** a broker that, after outage(), holds every /health and drops every other request; stop() frees the port */
async function fakeLocalBroker() {
  const known = new Set<string>();
  const streams = new Set<ServerResponse>();
  const heldHealth: ServerResponse[] = [];
  let out = false;
  let stopped = false;
  let seq = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (out) {
      if (url.pathname === "/health") heldHealth.push(res);
      else req.socket.destroy();
      return;
    }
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
      streams.add(res);
      return;
    }
    const body = await readBody(req);
    switch (url.pathname) {
      case "/register": {
        seq = seq + 1;
        known.add(`p${seq}`);
        return json(200, { id: `p${seq}`, ok: true });
      }
      case "/heartbeat":
        return json(200, known.has(body.id) ? { ok: true } : { ok: false, error: "unknown peer" });
      case "/poll-messages":
      case "/get-buffered-messages":
        return json(200, { messages: [] });
      default:
        return json(200, { ok: true });
    }
  });
  const port = await listenFree(server as unknown as import("node:net").Server);
  const stop = () =>
    new Promise<void>((r) => {
      if (stopped) return r();
      stopped = true;
      server.closeAllConnections();
      server.close(() => r());
    });
  cleanups.push(stop);
  return {
    port,
    stop,
    heldHealth: () => heldHealth.length,
    outage: () => {
      out = true;
      for (const s of streams) s.destroy();
      streams.clear();
    },
  };
}

describe("close() and the start of the local broker (#34 end condition 3)", () => {
  for (const mode of ["close", "control"] as const) {
    it(
      mode === "close"
        ? "close() while the re-resolution waits in /health: the broker command is never run"
        : "control, no close(): the same steps run the broker command; after close() it is not run again",
      async () => {
        const dir = mkdtempSync(join(tmpdir(), `am-close-spawn-${mode}-`));
        cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
        const pidFile = join(dir, "spawned.pid");
        const wrapper = join(dir, "broker-wrapper.mjs");
        // a host where no broker can be started: the command records its pid (one line per run) and fails
        writeFileSync(wrapper, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\nprocess.exit(1);\n`);
        const pids = (): string[] => (existsSync(pidFile) ? readFileSync(pidFile, "utf8").split("\n").filter(Boolean) : []);

        const fake = await fakeLocalBroker();
        const base = loadConfig({
          AGENT_MESSENGER_DISCOVERY: "off",
          AGENT_MESSENGER_PORT: String(fake.port),
          AGENT_MESSENGER_BROKER_CMD: `${process.execPath} ${wrapper}`,
          AGENT_MESSENGER_GRACE_MS: "500",
          AGENT_MESSENGER_HEARTBEAT_MS: "200",
        });
        const config = { ...base, host: "", port: fake.port, stateDir: join(dir, "state"), configFile: join(dir, "config.json"), clientFile: join(dir, "client.json"), discoveryEnabled: false };
        const logs: string[] = [];
        // /health requests held when the re-resolution began (-1 = not begun): the stream asks /health too
        const at = { reresolve: -1 };
        const client = createMessengerClient({
          config,
          // no AGENT_MESSENGER_* of the environment this test runs in reaches the client
          env: { PATH: process.env.PATH, HOME: dir, AGENT_MESSENGER_DISCOVERY: "off" },
          autoStartBroker: true,
          name: `close-spawn-${mode}`,
          log: (m) => {
            logs.push(m);
            if (at.reresolve < 0 && m.startsWith("Re-resolving broker")) at.reresolve = fake.heldHealth();
          },
          streamTiming: { reconnectMinMs: 50, reconnectMaxMs: 200 },
        });
        cleanups.push(() => client.close().catch(() => {}));
        await client.connect();
        expect(pids()).toEqual([]);

        // the broker stops answering; after the grace period the re-resolution asks /health and waits there
        fake.outage();
        expect(await until(() => at.reresolve >= 0 && fake.heldHealth() > at.reresolve, 15000)).toBe(true);
        expect(pids()).toEqual([]);

        if (mode === "close") {
          const closing = client.close();
          await sleep(50);
          await fake.stop(); // the held /health fails now: without close() the local broker would be started here
          await closing;
          await sleep(2000);
          expect(pids()).toEqual([]);
        } else {
          await fake.stop();
          expect(await until(() => pids().length >= 1, 15000)).toBe(true);
          await client.close();
          await sleep(500); // a command already started when close() came may still be writing its line
          const n = pids().length;
          await sleep(6000);
          expect(pids().length).toBe(n);
        }
      },
      60000
    );
  }
});
