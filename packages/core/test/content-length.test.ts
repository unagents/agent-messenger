/**
 * Issue #36 (BR-F): the body of an answer is checked against its Content-Length. A length that is not a non-negative
 * integer, or a body shorter than the length, is not an answer that can be read; a send then is SEND_UNCONFIRMED.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, raw TCP servers; no broker process.
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createBrokerClient, httpRequest } from "../src/broker.js";
import { sendUnconfirmedText } from "../src/constants.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A TCP server that reads one request and answers 200 with the given Content-Length value and body, then closes. */
async function answering(contentLength: string, body: string): Promise<{ url: string; requests: () => number }> {
  let requests = 0;
  const socks = new Set<Socket>();
  const srv = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => {
      requests++;
      s.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${contentLength}\r\nConnection: close\r\n\r\n${body}`);
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        for (const x of socks) x.destroy();
        srv.close(() => r());
      })
  );
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, requests: () => requests };
}

async function caught(p: Promise<unknown>): Promise<Error & { requestSent?: unknown }> {
  try {
    await p;
  } catch (e) {
    return e as Error & { requestSent?: unknown };
  }
  throw new Error("expected a rejection");
}

function postTo(url: string): Promise<unknown> {
  const b = createBrokerClient("");
  b.setUrl(url);
  return b.post("/send-message" as never, {} as never);
}

describe("broker client: Content-Length of the answer (#36)", () => {
  it("the body has exactly the declared length: a normal answer", async () => {
    const s = await answering("11", '{"ok":true}');
    expect(await postTo(s.url)).toEqual({ ok: true });
    expect(s.requests()).toBe(1);
  });

  it("the length counts bytes, not characters", async () => {
    // 3 characters, 5 bytes
    const s = await answering("5", '"あ"');
    const r = await httpRequest("POST", `${s.url}/send-message`, {}, "{}", 2000);
    expect(r.body).toBe('"あ"');
    const short = await answering("6", '"あ"');
    const e = await caught(httpRequest("POST", `${short.url}/send-message`, {}, "{}", 2000));
    expect(e.message).toContain("truncated HTTP response (5 of 6 body bytes)");
    expect(e.requestSent).toBe(true);
  });

  it("the same length given twice: a normal answer", async () => {
    const s = await answering("11\r\nContent-Length: 11", '{"ok":true}');
    expect(await postTo(s.url)).toEqual({ ok: true });
  });

  // "9" x 400 is all digits and no number this client can compare with; the last one is two different lengths
  it.each(["11.5", "abc", "-1", "", "1e1", "0x0b", "11 11", "9".repeat(400), "100\r\nContent-Length: 11", "11\r\nContent-Length: 100"])("Content-Length %j is not a length: not a success, SEND_UNCONFIRMED for a send, one request", async (value) => {
    const s = await answering(value, '{"ok":true}');
    const e = await caught(postTo(s.url));
    expect(e.message).toContain("malformed HTTP response (Content-Length");
    expect(e.requestSent).toBe(true);
    expect(sendUnconfirmedText(e)).toMatch(/^SEND_UNCONFIRMED: /);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.requests()).toBe(1);
  });
});
