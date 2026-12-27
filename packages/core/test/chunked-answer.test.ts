/**
 * Issue #36 (BR-F): a chunked answer is read only when it is complete (every chunk whole, the last chunk and the
 * empty line after it present). A chunked body cut short is not an answer; a send then is SEND_UNCONFIRMED.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, raw TCP servers; no broker process.
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createBrokerClient } from "../src/broker.js";
import { sendUnconfirmedText } from "../src/constants.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const HEAD = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
/** 11 bytes: chunk size b */
const BODY = '{"ok":true}';

/** A TCP server that reads one request and answers 200 chunked with the given raw body bytes, then closes. */
async function answering(raw: string): Promise<{ url: string; requests: () => number }> {
  let requests = 0;
  const socks = new Set<Socket>();
  const srv = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => {
      requests++;
      s.end(HEAD + raw);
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

describe("broker client: a chunked answer (#36)", () => {
  it.each([
    ["one chunk", `b\r\n${BODY}\r\n0\r\n\r\n`],
    ["two chunks", `5\r\n{"ok"\r\n6\r\n:true}\r\n0\r\n\r\n`],
    ["a chunk extension and a trailer", `b;x=1\r\n${BODY}\r\n0\r\nX-T: 1\r\n\r\n`],
    ["an upper-case size", `B\r\n${BODY}\r\n0\r\n\r\n`],
  ])("complete (%s): a normal answer", async (_name, raw) => {
    const s = await answering(raw);
    expect(await postTo(s.url)).toEqual({ ok: true });
    expect(s.requests()).toBe(1);
  });

  it.each([
    ["a chunk shorter than its size", `20\r\n${BODY}`, "truncated HTTP response"],
    ["a whole chunk without the CRLF after it", `b\r\n${BODY}`, "truncated HTTP response"],
    ["no last chunk", `b\r\n${BODY}\r\n`, "truncated HTTP response"],
    ["the last chunk without the empty line", `b\r\n${BODY}\r\n0\r\n`, "truncated HTTP response"],
    ["no body at all", "", "truncated HTTP response"],
    ["a size that is not hex", `zz\r\n${BODY}\r\n0\r\n\r\n`, "malformed HTTP response (chunk size"],
    ["chunk data not followed by CRLF", `b\r\n${BODY}XX0\r\n\r\n`, "malformed HTTP response (chunk data"],
  ])("not complete (%s): not a success, SEND_UNCONFIRMED for a send, one request", async (_name, raw, message) => {
    const s = await answering(raw);
    const e = await caught(postTo(s.url));
    expect(e.message).toContain(message);
    expect(e.requestSent).toBe(true);
    expect(sendUnconfirmedText(e)).toMatch(/^SEND_UNCONFIRMED: /);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.requests()).toBe(1);
  });
});
