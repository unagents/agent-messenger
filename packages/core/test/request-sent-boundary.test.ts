/**
 * Issue #36 (BR-F): where `requestSent` turns true. Three cases are told apart:
 *  - nothing written (the connection failed, or write() threw before queueing anything): requestSent is false
 *  - partly written (an error raised while write() was running, or after it returned): requestSent is true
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
  socks: [] as Fake[],
}));

vi.mock("node:net", async (importOriginal) => {
  const { EventEmitter: EE } = await import("node:events");
  const orig = await importOriginal<typeof import("node:net")>();
  return {
    ...orig,
    connect: () => {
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

  it("write() throws before queueing anything: requestSent is false, the request ends with that error", async () => {
    net.onWrite = () => {
      throw new Error("write failed before queueing");
    };
    const e = await caught(request());
    expect(e.message).toBe("write failed before queueing");
    expect(e.requestSent).toBe(false);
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
