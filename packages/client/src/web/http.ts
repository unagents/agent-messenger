/**
 * Streamable HTTP transport for the MCP dispatcher of `../mcp.ts` (the `web` command). The same dispatcher the stdio
 * transport uses answers here: no stdio process is relayed.
 *
 * - `POST <path>`: one JSON-RPC message per request (no batches). A request is answered with `application/json`;
 *   a notification or a response gets 202 without a body.
 * - `initialize` creates an HTTP session and returns its id in `Mcp-Session-Id`; every later request carries it.
 * - `DELETE <path>` ends the session. `GET <path>` is 405: this server sends nothing on its own over HTTP
 *   (events leave through webhooks).
 * - An HTTP session is only an id with an idle timeout. It owns no peer, no subscription and no message: creating,
 *   deleting or expiring one changes nothing at the broker.
 * - Every request needs `Authorization: Bearer <token>`; the `Host` header must name an allowed host and an `Origin`
 *   header, when present, an allowed origin (DNS rebinding protection).
 * - Optional (`queryToken`): a second secret accepted as `?token=<value>` on the MCP path, for a client that can only be
 *   given a URL. It stands for the same principal as the bearer token. A wrong, empty or repeated `token` is 401, and so
 *   is a valid one next to a wrong `Authorization`. The URL is never logged, echoed or redirected.
 * - Optional (`pathSecret`): `<path>/<secret>` is accepted as the MCP path, again for the same principal and without
 *   `Authorization` (what an entry relay did by forwarding a secret path with the bearer token). Any other path under
 *   `<path>/` is 404, exactly as when the option is unset. A wrong `Authorization` or a wrong query token next to it is 401.
 */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { SUPPORTED_PROTOCOL_VERSIONS } from "../mcp.js";
import type { McpDispatcher } from "../mcp.js";

export const DEFAULT_MCP_PATH = "/mcp";
export const HEALTH_PATH = "/health";
export const SESSION_HEADER = "mcp-session-id";
/** name of the query parameter that carries the optional query token */
export const QUERY_TOKEN_PARAM = "token";
export const DEFAULT_SESSION_IDLE_MS = 30 * 60_000;
export const DEFAULT_MAX_SESSIONS = 1000;
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"];

export interface McpHttpServerOptions {
  dispatcher: McpDispatcher;
  /** bearer token every request must carry (not empty) */
  token: string;
  /** optional second secret accepted as `?token=<value>` on the MCP path (unset = the query is ignored, as before) */
  queryToken?: string;
  /** optional secret path segment: `<path>/<pathSecret>` is accepted as the MCP path without `Authorization` (unset = 404, as before) */
  pathSecret?: string;
  /** bind address (default 127.0.0.1) */
  host?: string;
  /** 0 = the OS picks */
  port?: number;
  path?: string;
  /** host names (no port) accepted in `Host`, besides the loopback names and the bind address; `*` accepts any */
  allowedHosts?: string[];
  /** values accepted in `Origin` (exact match, e.g. `https://app.example`); a request without `Origin` is accepted */
  allowedOrigins?: string[];
  sessionIdleMs?: number;
  maxSessions?: number;
  maxBodyBytes?: number;
  log?: (msg: string) => void;
  /** test seam */
  now?: () => number;
}

export interface McpHttpServer {
  listen(): Promise<{ host: string; port: number }>;
  close(): Promise<void>;
  /** number of live HTTP sessions */
  sessionCount(): number;
  /** drop the sessions idle for longer than the timeout (also runs on a timer); returns how many were dropped */
  sweep(): number;
  /** the principal a token maps to (subscriptions belong to it, not to a session) */
  readonly principal: string;
}

interface Session {
  id: string;
  principal: string;
  lastSeen: number;
}

/** A stable, non reversible name for the holder of a token. */
export function principalOf(token: string): string {
  return "token:" + createHash("sha256").update(token, "utf8").digest("hex").slice(0, 16);
}

function sameSecret(a: string, b: string): boolean {
  const x = createHash("sha256").update(a, "utf8").digest();
  const y = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(x, y);
}

/** Every value of the query token parameter in the request URL (none, one, or several when it is repeated). */
function queryTokens(url: string | undefined): string[] {
  const u = url ?? "";
  const q = u.indexOf("?");
  return q === -1 ? [] : new URLSearchParams(u.slice(q + 1)).getAll(QUERY_TOKEN_PARAM);
}

/** `Host` header → lower case host name without port and brackets; "" when missing or malformed. */
export function hostNameOf(header: string | undefined): string {
  if (!header) return "";
  const h = header.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end === -1 ? "" : h.slice(1, end);
  }
  const colon = h.lastIndexOf(":");
  return colon === -1 ? h : h.slice(0, colon);
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) return;
  if (body === undefined) {
    res.writeHead(status, { "content-length": "0", "cache-control": "no-store", ...headers });
    res.end();
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": String(Buffer.byteLength(text, "utf8")), "cache-control": "no-store", ...headers });
  res.end(text);
}

function rpcError(code: number, message: string): unknown {
  return { jsonrpc: "2.0", id: null, error: { code, message } };
}

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const declared = Number(header(req, "content-length") ?? "");
    if (Number.isFinite(declared) && declared > limit) return reject(new BodyTooLarge());
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on("data", (c: Buffer) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (e) => {
      if (done) return;
      done = true;
      reject(e);
    });
  });
}

export function createMcpHttpServer(opts: McpHttpServerOptions): McpHttpServer {
  if (!opts.token) throw new Error("web: a bearer token is required");
  const bindHost = opts.host ?? "127.0.0.1";
  const path = opts.path ?? DEFAULT_MCP_PATH;
  const idleMs = opts.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS;
  const maxSessions = opts.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const log = opts.log ?? (() => {});
  const now = opts.now ?? Date.now;
  const principal = principalOf(opts.token);
  const hosts = new Set<string>([...LOOPBACK_HOSTS, bindHost.toLowerCase(), ...(opts.allowedHosts ?? []).map((h) => h.toLowerCase())]);
  const anyHost = hosts.has("*");
  const origins = new Set<string>((opts.allowedOrigins ?? []).map((o) => o.toLowerCase()));
  const sessions = new Map<string, Session>();

  const sweep = (): number => {
    const t = now();
    let n = 0;
    for (const [id, s] of sessions) {
      if (t - s.lastSeen > idleMs) {
        sessions.delete(id);
        n++;
      }
    }
    return n;
  };

  /** The live session of the request, or the HTTP status to answer with. */
  const sessionOf = (req: IncomingMessage): Session | number => {
    const id = header(req, SESSION_HEADER);
    if (!id) return 400;
    const s = sessions.get(id);
    if (!s || s.principal !== principal) return 404;
    if (now() - s.lastSeen > idleMs) {
      sessions.delete(id);
      return 404;
    }
    s.lastSeen = now();
    return s;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!anyHost && !hosts.has(hostNameOf(header(req, "host")))) return send(res, 403, rpcError(-32000, "Host not allowed"));
    const origin = header(req, "origin");
    if (origin !== undefined && !origins.has(origin.toLowerCase())) return send(res, 403, rpcError(-32000, "Origin not allowed"));
    const pathname = (req.url ?? "/").split("?")[0];
    if (pathname === HEALTH_PATH && req.method === "GET") return send(res, 200, { ok: true });
    const viaSecretPath = !!opts.pathSecret && sameSecret(pathname, `${path}/${opts.pathSecret}`);
    if (pathname !== path && !viaSecretPath) return send(res, 404, rpcError(-32000, "Not found"));

    const auth = header(req, "authorization");
    const m = /^Bearer +(.+)$/i.exec(auth ?? "");
    const bearerOk = m !== null && sameSecret(m[1].trim(), opts.token);
    const query = opts.queryToken ? queryTokens(req.url) : [];
    const queryOk = query.length === 1 && sameSecret(query[0], opts.queryToken as string);
    // with a secret in the URL (path or query): a query token, when present, is exactly one and the right one, and no wrong Authorization next to it
    const authorized = viaSecretPath || query.length > 0 ? (query.length === 0 || queryOk) && (auth === undefined || bearerOk) : bearerOk;
    if (!authorized) return send(res, 401, rpcError(-32001, "Unauthorized"), { "www-authenticate": "Bearer" });

    if (req.method === "DELETE") {
      const s = sessionOf(req);
      if (typeof s === "number") return send(res, s, rpcError(-32000, s === 400 ? "Mcp-Session-Id required" : "Session not found"));
      sessions.delete(s.id);
      return send(res, 204);
    }
    if (req.method !== "POST") return send(res, 405, rpcError(-32000, "Method not allowed"), { allow: "POST, DELETE" });

    const type = (header(req, "content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") return send(res, 415, rpcError(-32000, "Content-Type must be application/json"));
    const accept = (header(req, "accept") ?? "*/*").toLowerCase();
    if (!/application\/json|application\/\*|\*\/\*/.test(accept)) return send(res, 406, rpcError(-32000, "Accept must allow application/json"));
    const version = header(req, "mcp-protocol-version");
    if (version !== undefined && !SUPPORTED_PROTOCOL_VERSIONS.includes(version)) return send(res, 400, rpcError(-32000, `Unsupported MCP-Protocol-Version: ${version}`));

    let text: string;
    try {
      text = await readBody(req, maxBody);
    } catch (e) {
      if (e instanceof BodyTooLarge) {
        send(res, 413, rpcError(-32000, "Request body too large"), { connection: "close" });
        return;
      }
      throw e;
    }
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return send(res, 400, rpcError(-32700, "Parse error"));
    }
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return send(res, 400, rpcError(-32600, "Invalid Request"));
    const rec = msg as Record<string, unknown>;
    const isInitialize = rec.method === "initialize" && (typeof rec.id === "number" || typeof rec.id === "string");

    let session: Session;
    const extra: Record<string, string> = {};
    if (isInitialize) {
      if (header(req, SESSION_HEADER)) return send(res, 400, rpcError(-32600, "initialize must not carry Mcp-Session-Id"));
      if (sessions.size >= maxSessions) sweep();
      if (sessions.size >= maxSessions) return send(res, 503, rpcError(-32000, "Too many sessions"), { "retry-after": "30" });
      session = { id: randomUUID(), principal, lastSeen: now() };
    } else {
      const s = sessionOf(req);
      if (typeof s === "number") return send(res, s, rpcError(-32000, s === 400 ? "Mcp-Session-Id required" : "Session not found"));
      session = s;
    }

    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    let response;
    try {
      response = await opts.dispatcher.dispatch(msg, { session: session.id, principal, signal: abort.signal });
    } catch {
      return send(res, 400, rpcError(-32600, "Invalid Request"));
    }
    if (response === null) return send(res, 202);
    if (isInitialize && !response.error) {
      // checked again: other initialize requests may have taken the last places while this one was dispatched
      if (sessions.size >= maxSessions) return send(res, 503, rpcError(-32000, "Too many sessions"), { "retry-after": "30" });
      // the session exists only once initialize succeeded
      sessions.set(session.id, session);
      extra["mcp-session-id"] = session.id;
    }
    return send(res, 200, response, extra);
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      log(`web: request failed: ${e instanceof Error ? e.message : String(e)}`);
      if (res.headersSent) res.destroy();
      else send(res, 500, rpcError(-32603, "Internal error"));
    });
  });
  let timer: ReturnType<typeof setInterval> | null = null;

  return {
    principal,
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(opts.port ?? 0, bindHost, () => {
          server.off("error", reject);
          timer = setInterval(sweep, Math.min(Math.max(1000, Math.floor(idleMs / 2)), 60_000));
          timer.unref();
          const a = server.address() as AddressInfo;
          resolve({ host: a.address, port: a.port });
        });
      });
    },
    close() {
      if (timer) clearInterval(timer);
      timer = null;
      sessions.clear();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
    sessionCount: () => sessions.size,
    sweep,
  };
}
