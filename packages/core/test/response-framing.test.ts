/**
 * Issue #36 (BR-F): an answer whose status line or framing this client cannot check is not an answer. A status that is
 * not three digits, a Transfer-Encoding other than a single "chunked", a folded header line and a chunk size that is
 * not plain hex are refused; a send then is SEND_UNCONFIRMED and is not resent.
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

/** 11 bytes: chunk size b */
const BODY = '{"ok":true}';
const CL = `Content-Length: 11\r\nConnection: close\r\n\r\n${BODY}`;
const CHUNKED = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";

/** A TCP server that reads one request and answers with the given raw bytes (the string is latin1: "\xb0" is the byte 0xb0), then closes. */
async function answering(raw: string): Promise<{ url: string; requests: () => number }> {
  let requests = 0;
  const socks = new Set<Socket>();
  const srv = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => {
      requests++;
      s.end(Buffer.from(raw, "latin1"));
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

describe("broker client: status line and framing of an answer (#36)", () => {
  it.each([
    ["HTTP/1.0", `HTTP/1.0 200 OK\r\n${CL}`],
    ["no reason phrase", `HTTP/1.1 200\r\n${CL}`],
    ["an empty reason phrase", `HTTP/1.1 200 \r\n${CL}`],
    ["Transfer-Encoding: Chunked (mixed case)", `HTTP/1.1 200 OK\r\nTransfer-Encoding: Chunked\r\n\r\nb\r\n${BODY}\r\n0\r\n\r\n`],
    ["leading zeros and an extension on the last chunk", `${CHUNKED}00b\r\n${BODY}\r\n0;x=1\r\n\r\n`],
    ["SP and HTAB around the size", `${CHUNKED} b\t\r\n${BODY}\r\n0\r\n\r\n`],
  ])("readable (%s): a normal answer", async (_name, raw) => {
    const s = await answering(raw);
    expect(await postTo(s.url)).toEqual({ ok: true });
    expect(s.requests()).toBe(1);
  });

  it.each([
    ["status 2e2", `HTTP/1.1 2e2 OK\r\n${CL}`, "malformed HTTP status line"],
    ["no HTTP version", `garbage 200 OK\r\n${CL}`, "malformed HTTP status line"],
    ["a two-digit status", `HTTP/1.1 20 OK\r\n${CL}`, "malformed HTTP status line"],
    ["a four-digit status", `HTTP/1.1 2000 OK\r\n${CL}`, "malformed HTTP status line"],
    ["two spaces before the status", `HTTP/1.1  200 OK\r\n${CL}`, "malformed HTTP status line"],
    ["Transfer-Encoding: gzip, chunked", `HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip, chunked\r\n\r\n${BODY}`, "malformed HTTP response (Transfer-Encoding"],
    ["Transfer-Encoding: gzip", `HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\n${BODY}`, "malformed HTTP response (Transfer-Encoding"],
    ["an empty Transfer-Encoding", `HTTP/1.1 200 OK\r\nTransfer-Encoding:\r\n\r\n${BODY}`, "malformed HTTP response (Transfer-Encoding"],
    ["Transfer-Encoding twice (chunked, gzip)", `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nTransfer-Encoding: gzip\r\n\r\n${BODY}`, "malformed HTTP response (Transfer-Encoding"],
    ["Transfer-Encoding twice (gzip, chunked)", `HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\nTransfer-Encoding: chunked\r\n\r\nb\r\n${BODY}\r\n0\r\n\r\n`, "malformed HTTP response (Transfer-Encoding"],
    ["a folded Transfer-Encoding", `HTTP/1.1 200 OK\r\nTransfer-Encoding:\r\n chunked\r\n\r\n${BODY}`, "malformed HTTP response (folded header line)"],
    ["a header folded with HTAB", `HTTP/1.1 200 OK\r\nX-A: 1\r\n\tmore\r\n${CL}`, "malformed HTTP response (folded header line)"],
    ["the byte 0xb0 as the last chunk size", `${CHUNKED}b\r\n${BODY}\r\n\xb0\r\n\r\n`, "malformed HTTP response (chunk size"],
    ["the byte 0xa0 before the last chunk size", `${CHUNKED}b\r\n${BODY}\r\n\xa00\r\n\r\n`, "malformed HTTP response (chunk size"],
    ["a chunk size of 400 hex digits", `${CHUNKED}${"F".repeat(400)}\r\n${BODY}\r\n0\r\n\r\n`, "malformed HTTP response (chunk size"],
    ["Content-Length without a colon", `HTTP/1.1 200 OK\r\nContent-Length 100\r\n\r\n${BODY}`, "malformed HTTP response (header line"],
    ["Transfer-Encoding without a colon", `HTTP/1.1 200 OK\r\nTransfer-Encoding chunked\r\n\r\n${BODY}`, "malformed HTTP response (header line"],
    ["a lone LF after the last chunk size", `${CHUNKED}b\r\n${BODY}\r\n0\n\r\n\r\n`, "malformed HTTP response (chunk size"],
    ["a lone CR after the last chunk size", `${CHUNKED}b\r\n${BODY}\r\n0\r\r\n\r\n`, "malformed HTTP response (chunk size"],
  ])("not readable (%s): not a success, SEND_UNCONFIRMED for a send, one request", async (_name, raw, message) => {
    const s = await answering(raw);
    const e = await caught(postTo(s.url));
    expect(e.message).toContain(message);
    expect(e.requestSent).toBe(true);
    expect(sendUnconfirmedText(e)).toMatch(/^SEND_UNCONFIRMED: /);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.requests()).toBe(1);
  });
});
