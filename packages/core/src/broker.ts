import { connect as netConnect } from "node:net";
import type {
  BrokerPostRoute,
  BrokerRouteMap,
  HealthResponse,
  ProtocolRoute,
  ProtocolRouteMap,
  WatchRoute,
  WatchRouteMap,
} from "@unagents/messenger-protocol";
import { HEALTH_ROUTE } from "./constants.js";

/**
 * Broker HTTP client (same behaviour as the current `src/client.js`).
 *
 * Transport: a minimal HTTP/1.1 client over `node:net` (`Connection: close`).
 * `node:http` is not usable in the PerryTS native build, and PerryTS's `fetch`
 * drops every request header (so the `Authorization: Bearer` token could not be
 * sent) — see `reports/20260928-ts-03-client.md`. The same code path is used
 * under node.
 */
/** Every POST route: the legacy table plus the protocol registry and wait-ledger routes. */
type PostRoute = BrokerPostRoute | ProtocolRoute | WatchRoute;
type PostRouteMap = BrokerRouteMap & ProtocolRouteMap & WatchRouteMap;

export interface BrokerClient {
  setUrl(url: string): void;
  getUrl(): string;
  /** POST JSON to the broker. Throws on non-2xx. */
  post<R extends PostRoute>(path: R, body: PostRouteMap[R]["request"], opts?: { timeoutMs?: number }): Promise<PostRouteMap[R]["response"]>;
  /** GET /health; `null` when unreachable or non-2xx. */
  health(url?: string, timeoutMs?: number): Promise<HealthResponse | null>;
  /**
   * GET /health with the kind of answer kept apart (Issue #33). Optional: a client without it is asked with `health()`.
   * No token is sent. Never throws; takes at most `timeoutMs`.
   */
  probe?(url?: string, timeoutMs?: number): Promise<HealthProbe>;
}

/**
 * `ok`: 2xx with a broker's health body (`status: "ok"`). `unreachable`: connection error, timeout or no HTTP answer.
 * `unauthorized`: 401 / 403. `invalid`: any other status, or a 2xx whose body is not a broker's health.
 */
export type HealthProbe =
  | { kind: "ok"; health: HealthResponse }
  | { kind: "unreachable" }
  | { kind: "unauthorized"; status: number }
  | { kind: "invalid"; status: number };

export interface HttpResponse {
  status: number;
  ok: boolean;
  body: string;
}

/** One HTTP/1.1 request over a fresh TCP connection. Rejects on connection error or timeout. */
export function httpRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number
): Promise<HttpResponse> {
  return new Promise<HttpResponse>((resolve, reject) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    if (u.protocol !== "http:") {
      reject(new Error(`unsupported protocol: ${u.protocol}`));
      return;
    }
    const host = u.hostname;
    const port = u.port ? Number(u.port) : 80;
    const path = `${u.pathname}${u.search}`;
    const chunks: Buffer[] = [];
    let settled = false;
    // true once the request bytes were handed to the socket: a failure after that leaves the outcome unknown (Issue #36)
    let written = false;
    const sock = netConnect(port, host);
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        sock.destroy();
        reject(Object.assign(err, { requestSent: written }));
        return;
      }
      try {
        resolve(parseResponse(Buffer.concat(chunks)));
      } catch (e) {
        reject(Object.assign(e instanceof Error ? e : new Error(String(e)), { requestSent: written }));
      }
    };
    const timer = setTimeout(() => finish(new Error(`request timeout after ${timeoutMs}ms`)), timeoutMs);
    sock.on("connect", () => {
      const lines = [
        `${method} ${path} HTTP/1.1`,
        `Host: ${host}:${port}`,
        "Connection: close",
        `Content-Length: ${Buffer.byteLength(body)}`,
      ];
      for (const k of Object.keys(headers)) lines.push(`${k}: ${headers[k]}`);
      // set before the write: an error raised inside write() comes after bytes were queued. A write that throws
      // queued nothing, so only that case is taken back (Issue #36)
      written = true;
      try {
        sock.write(lines.join("\r\n") + "\r\n\r\n" + body);
      } catch (e) {
        written = false;
        finish(e instanceof Error ? e : new Error(String(e)));
      }
    });
    sock.on("data", (d: Buffer) => {
      chunks.push(d);
    });
    sock.on("error", (e: Error) => finish(e));
    sock.on("close", () => finish(null));
  });
}

/** Parse status line + headers; body by Content-Length, chunked encoding, or read-to-close. */
function parseResponse(raw: Buffer): HttpResponse {
  const sep = raw.indexOf("\r\n\r\n");
  if (sep === -1) throw new Error("malformed HTTP response (no header terminator)");
  const head = raw.subarray(0, sep).toString("utf8");
  const headLines = head.split("\r\n");
  const status = Number(headLines[0].split(" ")[1]);
  if (!Number.isFinite(status)) throw new Error(`malformed HTTP status line: ${headLines[0]}`);
  const h: Record<string, string> = {};
  for (let i = 1; i < headLines.length; i++) {
    const c = headLines[i].indexOf(":");
    if (c === -1) continue;
    h[headLines[i].slice(0, c).trim().toLowerCase()] = headLines[i].slice(c + 1).trim();
  }
  let bodyBuf = raw.subarray(sep + 4);
  if ((h["transfer-encoding"] ?? "").toLowerCase() === "chunked") {
    bodyBuf = dechunk(bodyBuf);
  } else if (h["content-length"] !== undefined) {
    // Content-Length is 1*DIGIT: anything else is not a length this client can check the body against (Issue #36)
    if (!/^\d+$/.test(h["content-length"])) throw new Error(`malformed HTTP response (Content-Length: ${h["content-length"]})`);
    const length = Number(h["content-length"]);
    // the connection closed before the declared body arrived: not an answer that can be read (Issue #36)
    if (Number.isFinite(length) && bodyBuf.length < length) throw new Error(`truncated HTTP response (${bodyBuf.length} of ${length} body bytes)`);
    bodyBuf = bodyBuf.subarray(0, length);
  }
  return { status, ok: status >= 200 && status < 300, body: bodyBuf.toString("utf8") };
}

function dechunk(buf: Buffer): Buffer {
  const out: Buffer[] = [];
  let pos = 0;
  for (;;) {
    const eol = buf.indexOf("\r\n", pos);
    if (eol === -1) break;
    const size = parseInt(buf.subarray(pos, eol).toString("ascii").split(";")[0], 16);
    if (!Number.isFinite(size) || size === 0) break;
    out.push(buf.subarray(eol + 2, eol + 2 + size));
    pos = eol + 2 + size + 2;
  }
  return Buffer.concat(out);
}

export function createBrokerClient(token: string): BrokerClient {
  let brokerUrl = "";
  return {
    setUrl(url: string) {
      brokerUrl = url.replace(/\/$/, "");
    },
    getUrl() {
      return brokerUrl;
    },
    async post(path, body, opts = {}) {
      // the text stays (the tools show it); the codeHint makes a public method give it out as NOT_CONNECTED, like the snake_case one
      if (!brokerUrl) throw Object.assign(new Error("broker not resolved"), { codeHint: "NOT_CONNECTED" });
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers["Authorization"] = `Bearer ${token}`;
      const res = await httpRequest("POST", `${brokerUrl}${path}`, headers, JSON.stringify(body ?? {}), opts.timeoutMs ?? 5000);
      if (!res.ok) {
        throw new Error(`Broker error (${path}): ${res.status} ${res.body}`);
      }
      try {
        return JSON.parse(res.body) as never;
      } catch (e) {
        // a 2xx whose body cannot be read: the broker did something, we cannot tell what
        throw Object.assign(e instanceof Error ? e : new Error(String(e)), { requestSent: true });
      }
    },
    async health(url = brokerUrl, timeoutMs = 2000) {
      if (!url) return null;
      try {
        const res = await httpRequest("GET", `${url}${HEALTH_ROUTE}`, {}, "", timeoutMs);
        if (!res.ok) return null;
        return JSON.parse(res.body) as HealthResponse;
      } catch {
        return null;
      }
    },
    async probe(url = brokerUrl, timeoutMs = 2000): Promise<HealthProbe> {
      if (!url) return { kind: "unreachable" };
      let res: HttpResponse;
      try {
        // no Authorization header: /health needs none, and the candidate is not verified yet
        res = await httpRequest("GET", `${url}${HEALTH_ROUTE}`, {}, "", timeoutMs);
      } catch {
        return { kind: "unreachable" };
      }
      if (res.status === 401 || res.status === 403) return { kind: "unauthorized", status: res.status };
      if (!res.ok) return { kind: "invalid", status: res.status };
      try {
        const h = JSON.parse(res.body) as HealthResponse | null;
        if (h !== null && typeof h === "object" && h.status === "ok") return { kind: "ok", health: h };
      } catch {
        // not JSON
      }
      return { kind: "invalid", status: res.status };
    },
  };
}
