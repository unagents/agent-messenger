/**
 * Webhook delivery for MCP Events (the `web` command only): Standard Webhooks signing and a POST that only reaches
 * public addresses over HTTPS.
 *
 * - secret: `whsec_` + base64 of a 24–64 byte key
 * - signature: `v1,` + base64(HMAC-SHA256(key, `${id}.${timestampSeconds}.${body}`))
 * - the callback host is resolved at connection time, every address is checked, and the socket connects to a checked
 *   address (the hostname stays for TLS); private / local / reserved addresses are refused; redirects are not followed
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import type { LookupAddress } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";

/** one event per request, the whole body at most this (MCP Events) */
export const MAX_EVENT_BYTES = 256 * 1024;
export const DELIVERY_TIMEOUT_MS = 10_000;
const SECRET_PREFIX = "whsec_";
const MAX_RESPONSE_BYTES = 64 * 1024;

/** Why a callback could not be used; `reason` is the `data.reason` of JSON-RPC error -32027 (CallbackEndpointError). */
export class CallbackError extends Error {
  reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.name = "CallbackError";
    this.reason = reason;
  }
}

/** The signing key of a `whsec_` secret, or null when it is not one (wrong prefix, not base64, not 24–64 bytes). */
export function decodeSecret(secret: unknown): Buffer | null {
  if (typeof secret !== "string" || !secret.startsWith(SECRET_PREFIX)) return null;
  const b64 = secret.slice(SECRET_PREFIX.length).replace(/=+$/, "");
  if (b64.length === 0 || !/^[A-Za-z0-9+/]+$/.test(b64) || b64.length % 4 === 1) return null;
  const key = Buffer.from(b64, "base64");
  if (key.length < 24 || key.length > 64) return null;
  return key;
}

/** The `webhook-signature` value for one attempt. Throws when the secret is not valid. */
export function signWebhook(secret: string, id: string, timestampSeconds: number, body: string): string {
  const key = decodeSecret(secret);
  if (!key) throw new Error("invalid signing secret");
  return "v1," + createHmac("sha256", key).update(`${id}.${timestampSeconds}.${body}`, "utf8").digest("base64");
}

/** Receiver side check (fixtures and tests): any of the space separated signatures matches, in constant time. */
export function verifyWebhook(secret: string, id: string, timestampSeconds: number, body: string, header: string): boolean {
  let expected: Buffer;
  try {
    expected = Buffer.from(signWebhook(secret, id, timestampSeconds, body));
  } catch {
    return false;
  }
  for (const part of header.split(" ")) {
    const got = Buffer.from(part);
    if (got.length === expected.length && timingSafeEqual(got, expected)) return true;
  }
  return false;
}

const blocked = new BlockList();
const V4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];
const V6: [string, number][] = [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  // documentation (RFC 9637)
  ["3fff::", 20],
  ["fc00::", 7],
  ["fe80::", 10],
  // site-local (deprecated, RFC 3879): still routed inside some networks
  ["fec0::", 10],
  ["ff00::", 8],
];
for (const [a, p] of V4) blocked.addSubnet(a, p, "ipv4");
for (const [a, p] of V6) blocked.addSubnet(a, p, "ipv6");
// IPv4-mapped IPv6 is kept out of `blocked`: node's BlockList also matches every IPv4 address against that subnet
const mappedV4 = new BlockList();
mappedV4.addSubnet("::ffff:0:0", 96, "ipv6");
// IPv4-compatible IPv6 (::a.b.c.d, deprecated; holds :: and ::1): an IPv4 address in disguise, never public.
// Only checked for IPv6 literals, so it cannot catch a plain IPv4 address.
mappedV4.addSubnet("::", 96, "ipv6");
// the only IPv6 space with public hosts; everything outside it (unassigned, reserved, local) is refused
const globalUnicast = new BlockList();
globalUnicast.addSubnet("2000::", 3, "ipv6");

/** True only for an IP literal outside the private, local, documentation, multicast and reserved ranges. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return isPublicAddress(mapped[1]);
    // the hex form of a mapped address (::ffff:7f00:1): never treated as public
    if (mappedV4.check(address, "ipv6")) return false;
    if (!globalUnicast.check(address, "ipv6")) return false;
    return !blocked.check(address, "ipv6");
  }
  return false;
}

export interface CallbackPolicy {
  /**
   * Test / development only: also accept http: and private addresses (a local webhook fixture). Never set for a
   * server other people can reach: a subscriber could make it POST into the local network.
   */
  allowPrivate?: boolean;
}

/** The checks that need no network: scheme, no credentials, an IP literal host must be public. Throws CallbackError. */
export function validateCallbackUrl(target: unknown, policy: CallbackPolicy = {}): URL {
  if (typeof target !== "string" || target.length === 0 || target.length > 2048) throw new CallbackError("invalid_url", "callback url must be a string of at most 2048 characters");
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    throw new CallbackError("invalid_url", "callback url is not a URL");
  }
  if (u.protocol !== "https:" && !(policy.allowPrivate && u.protocol === "http:")) throw new CallbackError("insecure_scheme", "callback url must use https");
  if (u.username !== "" || u.password !== "") throw new CallbackError("invalid_url", "callback url must not carry credentials");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "") throw new CallbackError("invalid_url", "callback url has no host");
  if (isIP(host) !== 0 && !policy.allowPrivate && !isPublicAddress(host)) throw new CallbackError("address_not_allowed", "callback address is not a public address");
  return u;
}

export interface WebhookResponse {
  status: number;
  /** the first 64 KiB of the response body */
  body: string;
}

export interface PostOptions extends CallbackPolicy {
  timeoutMs?: number;
  /** the resolver (tests replace it); default dns.lookup */
  lookup?: typeof dnsLookup;
}

type LookupDone = (err: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void;

/**
 * POST `body` to the callback. Resolves with the status and body of whatever answer came (a redirect is an answer:
 * it is never followed); rejects with CallbackError for a refused address, a timeout or a connection failure.
 */
export function postWebhook(target: string, headers: Record<string, string>, body: string, opts: PostOptions = {}): Promise<WebhookResponse> {
  const timeoutMs = opts.timeoutMs ?? DELIVERY_TIMEOUT_MS;
  const resolver = opts.lookup ?? dnsLookup;
  const allowPrivate = opts.allowPrivate === true;
  return new Promise<WebhookResponse>((resolve, reject) => {
    let u: URL;
    try {
      u = validateCallbackUrl(target, opts);
    } catch (e) {
      reject(e);
      return;
    }
    let settled = false;
    const fail = (e: CallbackError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    };
    // every connection resolves anew and connects only to an address that passed the check (no second lookup in between)
    const guard = (hostname: string, options: unknown, cb?: LookupDone) => {
      const done = (typeof options === "function" ? options : cb) as LookupDone;
      const o = (typeof options === "object" && options !== null ? options : {}) as { all?: boolean; family?: number };
      resolver(hostname, { family: o.family ?? 0, all: true }, (err, addrs) => {
        if (err) return done(err);
        const list = addrs as LookupAddress[];
        const ok = allowPrivate ? list : list.filter((a) => isPublicAddress(a.address));
        if (ok.length === 0) return done(new CallbackError("address_not_allowed", "callback host does not resolve to a public address") as NodeJS.ErrnoException);
        if (o.all) done(null, ok);
        else done(null, ok[0].address, ok[0].family);
      });
    };
    const send = u.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(
      u,
      {
        method: "POST",
        agent: false,
        lookup: guard as never,
        headers: { ...headers, "content-length": String(Buffer.byteLength(body, "utf8")) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          if (settled) return;
          chunks.push(c);
          size += c.length;
          if (size > MAX_RESPONSE_BYTES) {
            // the status is known and the rest is not needed: stop reading instead of holding the socket until the timeout
            settled = true;
            clearTimeout(timer);
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).subarray(0, MAX_RESPONSE_BYTES).toString("utf8") });
            req.destroy();
          }
        });
        res.on("error", () => fail(new CallbackError("connection_failed", "callback response failed")));
        res.on("end", () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).subarray(0, MAX_RESPONSE_BYTES).toString("utf8") });
        });
      }
    );
    const timer = setTimeout(() => {
      fail(new CallbackError("timeout", `callback did not answer within ${timeoutMs} ms`));
      req.destroy();
    }, timeoutMs);
    req.on("socket", (socket) => {
      // the address the socket really connected to, whatever the resolver said
      socket.once("connect", () => {
        const remote = socket.remoteAddress ?? "";
        if (!allowPrivate && !isPublicAddress(remote)) {
          fail(new CallbackError("address_not_allowed", "callback connected to a non-public address"));
          req.destroy();
        }
      });
    });
    req.on("error", (e: unknown) => {
      if (e instanceof CallbackError) return fail(e);
      const code = (e as NodeJS.ErrnoException | null)?.code ?? "";
      const reason = code === "ENOTFOUND" || code === "EAI_AGAIN" ? "dns_failed" : /CERT|TLS|SSL/i.test(code) ? "tls_failed" : "connection_failed";
      fail(new CallbackError(reason, `callback request failed${code ? ` (${code})` : ""}`));
    });
    req.end(body, "utf8");
  });
}
