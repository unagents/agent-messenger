/**
 * Test helpers for the core (design 6.5): a fake broker client (the `brokerClient` seam) that records every POST route,
 * and a tiny /events server (raw TCP) that answers hello, or 401. Both write to one shared log, so a test can check the
 * order of the POST routes and the /events open / close.
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";

export type LogEntry = { kind: "post"; route: string; body: unknown } | { kind: "events-open" } | { kind: "events-close" };

export const noLog = () => {};
export const cfgEnv = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off" };

export const bob = {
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

export async function eventsServer(log: LogEntry[], opts: { status?: 401 } = {}) {
  const socks = new Set<Socket>();
  const server = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => {
      log.push({ kind: "events-open" });
      s.once("close", () => log.push({ kind: "events-close" }));
      if (opts.status === 401) {
        s.end("HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
        return;
      }
      s.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
      const t = '{"type":"hello","broker_id":"f","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":600000}\n';
      s.write(`${Buffer.byteLength(t).toString(16)}\r\n${t}\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    openCount: () => log.filter((e) => e.kind === "events-open").length,
    close: () =>
      new Promise<void>((r) => {
        for (const x of socks) x.destroy();
        server.close(() => r());
      }),
  };
}

type Answer = unknown | ((body: any) => unknown);

export function fakeBroker(url: string, log: LogEntry[], over: Record<string, Answer> = {}) {
  const answers: Record<string, Answer> = {
    "/register": { id: "me" },
    "/list-peers": [bob],
    "/poll-messages": { messages: [] },
    "/get-buffered-messages": { messages: [] },
    ...over,
  };
  return {
    log,
    routes: () => log.flatMap((e) => (e.kind === "post" ? [e.route] : [])),
    bodies: (route: string) => log.flatMap((e) => (e.kind === "post" && e.route === route ? [e.body] : [])),
    setUrl: () => {},
    getUrl: () => url,
    health: async () => ({ status: "ok", features: ["events"] }) as unknown,
    post: async (route: string, body: unknown) => {
      log.push({ kind: "post", route, body });
      const a = answers[route];
      if (a === undefined) return { ok: true };
      return typeof a === "function" ? (a as (b: unknown) => unknown)(body) : a;
    },
  };
}

/** Wait on real I/O without timers (setImmediate is not faked in these tests); the deadline is real time. */
export async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setImmediate(r));
  }
}
