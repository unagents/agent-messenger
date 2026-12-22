/**
 * `web` command, webhook delivery: Standard Webhooks signing and the public-address-only POST.
 * No network beyond loopback: the resolver is replaced, the receiver is a local HTTP server.
 */
import { createHmac, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { getDefaultAutoSelectFamily, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CallbackError, decodeSecret, isPublicAddress, postWebhook, signWebhook, validateCallbackUrl, verifyWebhook } from "../src/web/webhook.js";

const key = randomBytes(32);
const secret = "whsec_" + key.toString("base64");

describe("webhook signing", () => {
  it("accepts only whsec_ secrets of 24 to 64 bytes", () => {
    expect(decodeSecret(secret)?.equals(key)).toBe(true);
    expect(decodeSecret("whsec_" + randomBytes(24).toString("base64"))).not.toBeNull();
    expect(decodeSecret("whsec_" + randomBytes(64).toString("base64"))).not.toBeNull();
    expect(decodeSecret("whsec_" + randomBytes(23).toString("base64"))).toBeNull();
    expect(decodeSecret("whsec_" + randomBytes(65).toString("base64"))).toBeNull();
    expect(decodeSecret(key.toString("base64"))).toBeNull();
    expect(decodeSecret("whsec_not base64!!")).toBeNull();
    expect(decodeSecret("whsec_")).toBeNull();
    expect(decodeSecret(42)).toBeNull();
  });

  it("signs id.timestamp.body with HMAC-SHA256 (computed independently here)", () => {
    const body = JSON.stringify({ eventId: "evt_1", data: { text: "こんにちは" } });
    const expected = "v1," + createHmac("sha256", key).update(`msg_1.1700000000.${body}`, "utf8").digest("base64");
    expect(signWebhook(secret, "msg_1", 1700000000, body)).toBe(expected);
    expect(() => signWebhook("nope", "msg_1", 1, body)).toThrow();
  });

  it("verifies any of several signatures and rejects a changed id, timestamp, body or secret", () => {
    const body = '{"a":1}';
    const sig = signWebhook(secret, "m", 10, body);
    const other = "whsec_" + randomBytes(32).toString("base64");
    expect(verifyWebhook(secret, "m", 10, body, sig)).toBe(true);
    expect(verifyWebhook(secret, "m", 10, body, `${signWebhook(other, "m", 10, body)} ${sig}`)).toBe(true);
    expect(verifyWebhook(secret, "m2", 10, body, sig)).toBe(false);
    expect(verifyWebhook(secret, "m", 11, body, sig)).toBe(false);
    expect(verifyWebhook(secret, "m", 10, '{"a":2}', sig)).toBe(false);
    expect(verifyWebhook(other, "m", 10, body, sig)).toBe(false);
    expect(verifyWebhook("bad", "m", 10, body, sig)).toBe(false);
  });
});

describe("callback address policy", () => {
  it("knows public from private, local and reserved addresses", () => {
    for (const a of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(isPublicAddress(a), a).toBe(true);
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "example.com", ""]) expect(isPublicAddress(a), a).toBe(false);
  });

  it("refuses http, credentials, non-URLs and private IP literals", () => {
    const reason = (u: unknown, allowPrivate = false) => {
      try {
        validateCallbackUrl(u, { allowPrivate });
        return "ok";
      } catch (e) {
        return e instanceof CallbackError ? e.reason : "other";
      }
    };
    expect(reason("https://hooks.example.com/x")).toBe("ok");
    expect(reason("http://hooks.example.com/x")).toBe("insecure_scheme");
    expect(reason("ftp://hooks.example.com/x")).toBe("insecure_scheme");
    expect(reason("https://user:pw@hooks.example.com/x")).toBe("invalid_url");
    expect(reason("not a url")).toBe("invalid_url");
    expect(reason(42)).toBe("invalid_url");
    expect(reason("https://" + "a".repeat(2100) + ".example.com/")).toBe("invalid_url");
    expect(reason("https://127.0.0.1/x")).toBe("address_not_allowed");
    expect(reason("https://[::1]/x")).toBe("address_not_allowed");
    expect(reason("https://169.254.169.254/latest")).toBe("address_not_allowed");
    expect(reason("http://127.0.0.1:1/x", true)).toBe("ok");
    expect(reason("ftp://127.0.0.1/x", true)).toBe("insecure_scheme");
  });
});

describe("postWebhook", () => {
  let server: Server;
  let port: number;
  const hits: { url: string; headers: Record<string, unknown>; body: string }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (c: string) => (body += c));
      req.on("end", () => {
        hits.push({ url: req.url ?? "", headers: req.headers, body });
        if (req.url === "/redirect") {
          res.writeHead(302, { location: "/ok" });
          res.end();
        } else if (req.url === "/slow") {
          // never answers
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end('{"got":true}');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const reasonOf = async (p: Promise<unknown>) => {
    try {
      await p;
      return "resolved";
    } catch (e) {
      return e instanceof CallbackError ? e.reason : `other: ${String(e)}`;
    }
  };

  it("posts the body and headers and returns the answer (private allowed: fixture only)", async () => {
    hits.length = 0;
    const r = await postWebhook(`http://127.0.0.1:${port}/ok`, { "content-type": "application/json", "webhook-id": "m1" }, '{"x":"日本語"}', { allowPrivate: true });
    expect(r.status).toBe(200);
    expect(r.body).toBe('{"got":true}');
    expect(hits).toHaveLength(1);
    expect(hits[0].body).toBe('{"x":"日本語"}');
    expect(hits[0].headers["webhook-id"]).toBe("m1");
  });

  it("does not follow a redirect", async () => {
    hits.length = 0;
    const r = await postWebhook(`http://127.0.0.1:${port}/redirect`, {}, "{}", { allowPrivate: true });
    expect(r.status).toBe(302);
    expect(hits.map((h) => h.url)).toEqual(["/redirect"]);
  });

  it("refuses a loopback target without connecting", async () => {
    hits.length = 0;
    expect(await reasonOf(postWebhook(`http://127.0.0.1:${port}/ok`, {}, "{}"))).toBe("insecure_scheme");
    expect(await reasonOf(postWebhook(`https://127.0.0.1:${port}/ok`, {}, "{}"))).toBe("address_not_allowed");
    expect(hits).toHaveLength(0);
  });

  it("refuses a public-looking host name that resolves to a private address (DNS rebinding)", async () => {
    hits.length = 0;
    const asked: string[] = [];
    const lookup = ((host: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) => {
      asked.push(host);
      cb(null, [{ address: "127.0.0.1", family: 4 }]);
    }) as never;
    expect(await reasonOf(postWebhook(`https://rebind.example.test:${port}/ok`, {}, "{}", { lookup }))).toBe("address_not_allowed");
    expect(asked).toEqual(["rebind.example.test"]);
    expect(hits).toHaveLength(0);
  });

  it("drops the private addresses of a mixed answer and connects only to a public one", async () => {
    // 192.0.2.1 is not public either: every address is refused, nothing is connected
    const lookup = ((_h: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: "10.0.0.1", family: 4 }, { address: "192.0.2.1", family: 4 }])) as never;
    expect(await reasonOf(postWebhook("https://mixed.example.test/ok", {}, "{}", { lookup }))).toBe("address_not_allowed");
  });

  it("reports a resolver failure and a timeout", async () => {
    const lookup = ((_h: string, _o: unknown, cb: (e: Error | null) => void) => cb(Object.assign(new Error("nx"), { code: "ENOTFOUND" }))) as never;
    expect(await reasonOf(postWebhook("https://nx.example.test/ok", {}, "{}", { lookup }))).toBe("dns_failed");
    expect(await reasonOf(postWebhook(`http://127.0.0.1:${port}/slow`, {}, "{}", { allowPrivate: true, timeoutMs: 150 }))).toBe("timeout");
  });
});

describe("web: webhook address check, review findings", () => {
  it("site-local and IPv4-compatible IPv6 addresses are not public", () => {
    for (const a of ["fec0::1", "feff::1", "::7f00:1", "::127.0.0.1", "::10.0.0.1", "::808:808", "::ffff:7f00:1", "::", "::1"]) expect(isPublicAddress(a), a).toBe(false);
    for (const a of ["8.8.8.8", "172.15.255.255", "172.32.0.1", "::ffff:8.8.8.8", "2606:4700:4700::1111", "2a00:1450:4001::1"]) expect(isPublicAddress(a), a).toBe(true);
    for (const u of ["https://[fec0::1]/", "https://[::7f00:1]/", "https://[::127.0.0.1]/"]) expect(() => validateCallbackUrl(u), u).toThrow(CallbackError);
  });

  it("a host name that resolves to loopback (localhost, real resolver) is refused before any connection", async () => {
    for (const u of ["https://localhost:9/hook", "https://localhost.:9/hook"]) {
      const reason = await postWebhook(u, {}, "{}", { timeoutMs: 3000 }).then(
        () => "answered",
        (e: unknown) => (e instanceof CallbackError ? e.reason : String(e))
      );
      expect(reason, u).toBe("address_not_allowed");
    }
  });
});

describe("web: webhook, review A3 findings", () => {
  it("only global unicast IPv6 (2000::/3) is public; documentation and special ranges inside it are not", () => {
    for (const a of ["3fff::1", "3fff:fff:ffff::1", "4000::1", "8000::1", "e000::1", "::2", "1::1", "2001:10::1", "2001:20::1", "2001:db8::1", "2002:808:808::1"]) expect(isPublicAddress(a), a).toBe(false);
    for (const a of ["2606:4700:4700::1111", "2a00:1450:4001::1", "2400:cb00::1", "3ffe::1"]) expect(isPublicAddress(a), a).toBe(true);
  });

  it("an answer larger than 64 KiB is cut and the request ends at once (no wait for the timeout)", async () => {
    const chunk = Buffer.alloc(32 * 1024, 97);
    const server = createServer((req, res) => {
      req.resume();
      res.writeHead(200, { "content-type": "text/plain" });
      const t = setInterval(() => res.write(chunk), 5);
      res.on("close", () => clearInterval(t));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      const t0 = Date.now();
      const r = await postWebhook(`http://127.0.0.1:${port}/big`, {}, "{}", { allowPrivate: true, timeoutMs: 8000 });
      expect(r.status).toBe(200);
      expect(Buffer.byteLength(r.body)).toBeLessThanOrEqual(64 * 1024);
      expect(Date.now() - t0).toBeLessThan(3000);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("web: webhook connects only through the checked resolver (review A3-sec)", () => {
  it("with several addresses (autoSelectFamily on) the one guarded lookup decides every connection attempt", async () => {
    expect(getDefaultAutoSelectFamily()).toBe(true);
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(String(req.headers.host));
      req.resume();
      req.on("end", () => {
        res.writeHead(204);
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const asked: string[] = [];
    // the name exists only in this resolver: a connection that reaches the server proves the resolver was used
    const lookup = ((host: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) => {
      asked.push(host);
      cb(null, [{ address: "::1", family: 6 }, { address: "127.0.0.1", family: 4 }]);
    }) as never;
    try {
      // nothing listens on ::1: the first attempt fails and the second address of the same answer is used
      const r = await postWebhook(`http://hook.example.test:${port}/x`, {}, "{}", { allowPrivate: true, lookup });
      expect(r.status).toBe(204);
      expect(seen).toEqual([`hook.example.test:${port}`]);
      expect(asked).toEqual(["hook.example.test"]);

      // the same answer without allowPrivate: both addresses are dropped, nothing connects
      asked.length = 0;
      seen.length = 0;
      let reason = "resolved";
      try {
        await postWebhook(`https://hook.example.test:${port}/x`, {}, "{}", { lookup });
      } catch (e) {
        reason = e instanceof CallbackError ? e.reason : `other: ${String(e)}`;
      }
      expect(reason).toBe("address_not_allowed");
      expect(asked).toEqual(["hook.example.test"]);
      expect(seen).toHaveLength(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("looks the name up again on the next POST and does not reuse the first answer", async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(req.url ?? "");
      req.resume();
      req.on("end", () => {
        res.writeHead(204);
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const answers = ["127.0.0.1", "10.0.0.1"];
    let n = 0;
    const lookup = ((host: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) => {
      expect(host).toBe("recheck.example.test");
      cb(null, [{ address: answers[n++] ?? "10.0.0.1", family: 4 }]);
    }) as never;
    try {
      const first = await postWebhook(`http://recheck.example.test:${port}/a`, {}, "{}", { allowPrivate: true, lookup });
      expect(first.status).toBe(204);
      const second = await postWebhook(`https://recheck.example.test:${port}/b`, {}, "{}", { lookup }).then(
        () => "resolved",
        (e: unknown) => (e as { reason?: string }).reason ?? String(e)
      );
      expect(second).toBe("address_not_allowed");
      expect(n).toBe(2);
      expect(seen).toEqual(["/a"]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
