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
      // nothing was connected: the request was not sent (Issue #36)
      reject(Object.assign(e instanceof Error ? e : new Error(String(e)), { requestSent: false }));
      return;
    }
    if (u.protocol !== "http:") {
      reject(Object.assign(new Error(`unsupported protocol: ${u.protocol}`), { requestSent: false }));
      return;
    }
    const host = u.hostname;
    const port = u.port ? Number(u.port) : 80;
    const path = `${u.pathname}${u.search}`;
    const chunks: Buffer[] = [];
    let settled = false;
    // true once the request bytes were handed to the socket: a failure after that leaves the outcome unknown (Issue #36)
    let written = false;
    let sock: ReturnType<typeof netConnect>;
    try {
      sock = netConnect(port, host);
    } catch (e) {
      // no socket: the request was not sent (Issue #36)
      reject(Object.assign(e instanceof Error ? e : new Error(String(e)), { requestSent: false }));
      return;
    }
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
      // the request already ended (timeout): nothing is written after that
      if (settled) return;
      // set before the write and never taken back: once write() was called, this client cannot tell that no byte
      // left, also when write() throws. false means "not sent" and invites a resend, so the doubt goes to true (Issue #36)
      written = true;
      try {
        sock.write(lines.join("\r\n") + "\r\n\r\n" + body);
      } catch (e) {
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
  // status-line = HTTP-version SP 3DIGIT [SP reason]: Number() alone would read "2e2" as 200 (Issue #36)
  const sl = /^HTTP\/\d\.\d (\d{3})(?: .*)?$/.exec(headLines[0]);
  if (sl === null) throw new Error(`malformed HTTP status line: ${headLines[0]}`);
  const status = Number(sl[1]);
  const h: Record<string, string> = {};
  for (let i = 1; i < headLines.length; i++) {
    // a folded line continues the header before it; this client does not join them, so the framing headers cannot be trusted (Issue #36)
    if (/^[ \t]/.test(headLines[i])) throw new Error("malformed HTTP response (folded header line)");
    const c = headLines[i].indexOf(":");
    // a line that is no header is not dropped: `Content-Length 100` would turn into a read-to-close success (Issue #36)
    if (c === -1) throw new Error("malformed HTTP response (header line without a colon)");
    const name = headLines[i].slice(0, c).trim().toLowerCase();
    const value = headLines[i].slice(c + 1).trim();
    // two different lengths: there is no length to check the body against (Issue #36)
    if (name === "content-length" && h[name] !== undefined && h[name] !== value) {
      throw new Error(`malformed HTTP response (Content-Length: ${h[name]} and ${value})`);
    }
    // a second Transfer-Encoding line: the last one would win and hide the first (Issue #36)
    if (name === "transfer-encoding" && h[name] !== undefined) {
      throw new Error(`malformed HTTP response (Transfer-Encoding: ${h[name]} and ${value})`);
    }
    h[name] = value;
  }
  let bodyBuf = raw.subarray(sep + 4);
  const te = h["transfer-encoding"];
  // only "chunked" is read here: any other coding leaves a body this client cannot delimit (Issue #36)
  if (te !== undefined && te.toLowerCase() !== "chunked") throw new Error(`malformed HTTP response (Transfer-Encoding: ${te})`);
  if (te !== undefined) {
    bodyBuf = dechunk(bodyBuf);
  } else if (h["content-length"] !== undefined) {
    // Content-Length is 1*DIGIT: anything else is not a length this client can check the body against (Issue #36)
    if (!/^\d+$/.test(h["content-length"])) throw new Error(`malformed HTTP response (Content-Length: ${h["content-length"]})`);
    const length = Number(h["content-length"]);
    // the connection closed before the declared body arrived: not an answer that can be read (Issue #36)
    if (!Number.isSafeInteger(length)) throw new Error(`malformed HTTP response (Content-Length: ${h["content-length"]})`);
    if (bodyBuf.length < length) throw new Error(`truncated HTTP response (${bodyBuf.length} of ${length} body bytes)`);
    bodyBuf = bodyBuf.subarray(0, length);
  }
  return { status, ok: status >= 200 && status < 300, body: bodyBuf.toString("utf8") };
}

function dechunk(buf: Buffer): Buffer {
  const out: Buffer[] = [];
  let pos = 0;
  for (;;) {
    // a chunked body that stops before its last chunk is not an answer that can be read (Issue #36)
    const eol = buf.indexOf("\r\n", pos);
    if (eol === -1) throw new Error("truncated HTTP response (chunked body ends before the last chunk)");
    // latin1 keeps every byte apart ("ascii" drops the high bit: 0xb0 would read as "0"); blanks are SP / HTAB only (Issue #36)
    const sizeLine = buf.subarray(pos, eol).toString("latin1");
    const sm = /^[ \t]*([0-9a-fA-F]+)[ \t]*(?:;.*)?$/.exec(sizeLine);
    if (sm === null) throw new Error(`malformed HTTP response (chunk size: ${sizeLine.slice(0, 40)})`);
    const sizeText = sm[1];
    const size = parseInt(sizeText, 16);
    if (!Number.isSafeInteger(size)) throw new Error(`malformed HTTP response (chunk size: ${sizeText})`);
    if (size === 0) {
      // the last chunk: the trailer section (possibly empty) ends with an empty line
      if (buf.indexOf("\r\n\r\n", eol) === -1) throw new Error("truncated HTTP response (chunked body ends inside the last chunk)");
      return Buffer.concat(out);
    }
    const start = eol + 2;
    const end = start + size;
    if (buf.length < end + 2) throw new Error(`truncated HTTP response (chunk of ${size} bytes, ${Math.max(0, buf.length - start)} arrived)`);
    if (buf[end] !== 0x0d || buf[end + 1] !== 0x0a) throw new Error("malformed HTTP response (chunk data not followed by CRLF)");
    out.push(buf.subarray(start, end));
    pos = end + 2;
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
        const err = Object.assign(new Error(`Broker error (${path}): ${res.status} ${res.body}`), { status: res.status });
        // a 5xx comes after the broker took the request: what it did with it is unknown. A 4xx is a refusal and carries
        // no requestSent (absent does not mean "not sent") (Issue #36)
        throw res.status >= 500 ? Object.assign(err, { requestSent: true }) : err;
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
