import { createSocket, type Socket } from "node:dgram";
import { afterEach, describe, expect, test } from "vitest";
import { DISCOVERY_KEY, DISCOVERY_REPLY_VALUE } from "@unagents/messenger-protocol";
import { buildAnnounce, probeBrokers, sendAnnounce } from "../src/discovery.js";

// bun reports ECONNREFUSED of a send to a closed port as the error of the next send and drops that packet;
// discovery resends to the same target while ECONNREFUSED comes back (at most targets.length resends in all). Loopback only.
const socks: Socket[] = [];
afterEach(() => {
  for (const s of socks.splice(0)) s.close();
});

function bindUdp(): Promise<Socket> {
  return new Promise((resolve) => {
    const s = createSocket({ type: "udp4" });
    socks.push(s);
    s.bind(0, "127.0.0.1", () => resolve(s));
  });
}

/** A port nothing listens on (bound then closed). */
async function closedPort(): Promise<number> {
  const s = await bindUdp();
  const port = s.address().port;
  socks.splice(socks.indexOf(s), 1);
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/**
 * Models bun: a send to a closed port is delivered nowhere and leaves a refusal pending; the next send reports
 * that refusal as its own error (async) and its packet is dropped.
 */
function bunLikeSocket(closed: Set<number>): { sock: Socket; delivered: number[] } {
  let pending = 0;
  const delivered: number[] = [];
  const sock = {
    send(_buf: Buffer, port: number, _host: string, cb: (err: Error | null) => void) {
      let err: Error | null = null;
      if (pending > 0) {
        pending--;
        err = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
      } else if (closed.has(port)) pending++;
      else delivered.push(port);
      setImmediate(() => cb(err));
    },
  } as unknown as Socket;
  return { sock, delivered };
}

describe("discovery resend on ECONNREFUSED", () => {
  test("sendAnnounce resends at most targets.length times in all", () => {
    const calls: string[] = [];
    const fake = {
      send(_buf: Buffer, port: number, host: string, cb: (err: Error | null) => void) {
        calls.push(`${host}:${port}`);
        cb(port === 1 ? Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) : null);
      },
    } as unknown as Socket;
    const pkt = buildAnnounce({ token: "t", id: "a", port: 1234, version: "0", ts: 1 });
    sendAnnounce(fake, pkt, [
      { host: "127.0.0.1", port: 1 },
      { host: "127.0.0.1", port: 2 },
    ]);
    // 2 targets → at most 2 resends, then the next target
    expect(calls).toEqual(["127.0.0.1:1", "127.0.0.1:1", "127.0.0.1:1", "127.0.0.1:2"]);
  });

  test("sendAnnounce gets through closed1, live, closed2 on a bun-like socket", async () => {
    const { sock, delivered } = bunLikeSocket(new Set([1, 3]));
    sendAnnounce(sock, buildAnnounce({ token: "t", id: "a", port: 1234, version: "0", ts: 1 }), [
      { host: "127.0.0.1", port: 1 },
      { host: "127.0.0.1", port: 2 },
      { host: "127.0.0.1", port: 3 },
    ]);
    await new Promise((r) => setTimeout(r, 20));
    expect(delivered).toContain(2);
  });

  test("sendAnnounce does not resend on other errors", () => {
    const calls: string[] = [];
    const fake = {
      send(_buf: Buffer, port: number, host: string, cb: (err: Error | null) => void) {
        calls.push(`${host}:${port}`);
        cb(Object.assign(new Error("x"), { code: "EHOSTUNREACH" }));
      },
    } as unknown as Socket;
    sendAnnounce(fake, buildAnnounce({ token: "t", id: "a", port: 1234, version: "0", ts: 1 }), [{ host: "127.0.0.1", port: 1 }]);
    expect(calls).toEqual(["127.0.0.1:1"]);
  });

  test("probeBrokers finds the live target behind a closed one", async () => {
    const live = await bindUdp();
    live.on("message", (_m, rinfo) => {
      live.send(JSON.stringify({ [DISCOVERY_KEY]: DISCOVERY_REPLY_VALUE, port: 4242, id: "live" }), rinfo.port, rinfo.address);
    });
    const closed = await closedPort();
    const found = await probeBrokers({ port: 0, addr: "", timeoutMs: 300, targets: [`127.0.0.1:${closed}`, `127.0.0.1:${live.address().port}`] });
    expect(found.map((b) => b.url)).toEqual(["http://127.0.0.1:4242"]);
  });

  test("sendAnnounce reaches the live target behind a closed one", async () => {
    const live = await bindUdp();
    const got = new Promise<string>((r) => live.once("message", (m) => r(m.toString())));
    const sender = await bindUdp();
    const closed = await closedPort();
    sendAnnounce(sender, buildAnnounce({ token: "t", id: "a", port: 1234, version: "0", ts: 1 }), [
      { host: "127.0.0.1", port: closed },
      { host: "127.0.0.1", port: live.address().port },
    ]);
    expect(JSON.parse(await got).id).toBe("a");
  });
});
