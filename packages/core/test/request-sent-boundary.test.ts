/**
 * Issue #36 (BR-F): where `requestSent` turns true. Three cases are told apart:
 *  - nothing written (no URL, no socket, the connection failed, or the request ended before connect): requestSent is false
 *  - write() was called (it threw, an error was raised while it was running, or after it returned): requestSent is true.
 *    A write() that throws is not taken as "not sent": this client cannot tell that no byte left.
 *  - written and the answer lost (the connection closed with no answer): requestSent is true
 *
 * Isolation: node:net connect is replaced by a fake socket; no TCP, no broker process.
 */
import type { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Fake = EventEmitter & { write: (data: string) => boolean; destroy: () => void; written: string[] };

const net = vi.hoisted(() => ({
  /** what the socket does after connect() returned. Default: emit "connect". */
  script: undefined as undefined | ((s: Fake) => void),
  /** what write() does. Default: record the data. */
  onWrite: undefined as undefined | ((s: Fake, data: string) => boolean),
  /** connect() itself throws this. */
  connectError: undefined as undefined | Error,
  socks: [] as Fake[],
}));

vi.mock("node:net", async (importOriginal) => {
  const { EventEmitter: EE } = await import("node:events");
  const orig = await importOriginal<typeof import("node:net")>();
  return {
    ...orig,
    connect: () => {
      if (net.connectError) throw net.connectError;
      const s = new EE() as Fake;
      s.written = [];
      s.destroy = () => {};
      s.write = (data: string) => {
        if (net.onWrite) return net.onWrite(s, data);
        s.written.push(data);
        return true;
      };
      net.socks.push(s);
      queueMicrotask(() => {
        // a throw out of the "connect" listener is kept inside the fake: the request then ends by its timeout
        try {
          if (net.script) net.script(s);
          else s.emit("connect");
        } catch {
          /* see above */
        }
      });
      return s;
    },
  };
});

import { httpRequest } from "../src/broker.js";

beforeEach(() => {
  net.script = undefined;
  net.onWrite = undefined;
  net.connectError = undefined;
  net.socks.length = 0;
});

async function caught(p: Promise<unknown>): Promise<Error & { requestSent?: unknown }> {
  try {
    await p;
  } catch (e) {
    return e as Error & { requestSent?: unknown };
  }
  throw new Error("expected a rejection");
}

const request = () => httpRequest("POST", "http://127.0.0.1:1/send-message", {}, "{}", 200);

describe("httpRequest: nothing written, partly written, answer lost (#36)", () => {
  it("the connection fails before connect: nothing written, requestSent is false", async () => {
    net.script = (s) => void s.emit("error", new Error("connect ECONNREFUSED"));
    const e = await caught(request());
    expect(e.message).toBe("connect ECONNREFUSED");
    expect(e.requestSent).toBe(false);
    expect(net.socks[0].written).toEqual([]);
  });

  it("write() throws: the request ends with that error, requestSent stays true (not taken as not sent)", async () => {
    net.onWrite = () => {
      throw new Error("write failed");
    };
    const e = await caught(request());
    expect(e.message).toBe("write failed");
    expect(e.requestSent).toBe(true);
  });

  it("a URL that cannot be parsed: requestSent is false, no socket", async () => {
    const e = await caught(httpRequest("POST", "not a url", {}, "{}", 200));
    expect(e.requestSent).toBe(false);
    expect(net.socks).toHaveLength(0);
  });

  it("a protocol other than http: requestSent is false, no socket", async () => {
    const e = await caught(httpRequest("POST", "https://127.0.0.1:1/send-message", {}, "{}", 200));
    expect(e.message).toBe("unsupported protocol: https:");
    expect(e.requestSent).toBe(false);
    expect(net.socks).toHaveLength(0);
  });

  it("connect() itself throws: requestSent is false", async () => {
    net.connectError = new Error("connect threw");
    const e = await caught(request());
    expect(e.message).toBe("connect threw");
    expect(e.requestSent).toBe(false);
  });

  it("the timeout passes before connect, connect comes later: requestSent is false and nothing is written afterwards", async () => {
    net.script = (s) => void setTimeout(() => s.emit("connect"), 300);
    const e = await caught(request());
    expect(e.message).toBe("request timeout after 200ms");
    expect(e.requestSent).toBe(false);
    await new Promise((r) => setTimeout(r, 250));
    expect(net.socks[0].written).toEqual([]);
  });

  it("an error raised while write() runs, after the bytes were queued: requestSent is true", async () => {
    net.onWrite = (s, data) => {
      s.written.push(data);
      s.emit("error", new Error("write EPIPE"));
      return false;
    };
    const e = await caught(request());
    expect(e.message).toBe("write EPIPE");
    expect(e.requestSent).toBe(true);
    expect(net.socks[0].written).toHaveLength(1);
  });

  it("an error after write() returned: requestSent is true", async () => {
    net.script = (s) => {
      s.emit("connect");
      queueMicrotask(() => void s.emit("error", new Error("read ECONNRESET")));
    };
    const e = await caught(request());
    expect(e.message).toBe("read ECONNRESET");
    expect(e.requestSent).toBe(true);
    expect(net.socks[0].written).toHaveLength(1);
  });

  it("written, then the connection closes with no answer: requestSent is true", async () => {
    net.script = (s) => {
      s.emit("connect");
      queueMicrotask(() => void s.emit("close"));
    };
    const e = await caught(request());
    expect(e.message).toContain("malformed HTTP response");
    expect(e.requestSent).toBe(true);
    expect(net.socks[0].written).toHaveLength(1);
  });
});
