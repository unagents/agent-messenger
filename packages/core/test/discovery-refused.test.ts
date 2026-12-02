import { createSocket, type Socket } from "node:dgram";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { DISCOVERY_KEY, DISCOVERY_REPLY_VALUE } from "../src/constants.js";
import { discoverBrokers } from "../src/resolve.js";

// bun reports ECONNREFUSED of a send to a closed port as the error of the next send and drops that packet;
// discoverBrokers resends once to the same target on ECONNREFUSED. Loopback only.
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

describe("discoverBrokers with a closed target first", () => {
  it("finds the live broker behind a closed target", async () => {
    const live = await bindUdp();
    live.on("message", (_m, rinfo) => {
      live.send(JSON.stringify({ [DISCOVERY_KEY]: DISCOVERY_REPLY_VALUE, port: 4242, id: "live" }), rinfo.port, rinfo.address);
    });
    const tmp = await bindUdp();
    const closed = tmp.address().port;
    socks.splice(socks.indexOf(tmp), 1);
    await new Promise<void>((r) => tmp.close(() => r()));
    const cfg = loadConfig({ AGENT_MESSENGER_DISCOVERY_TARGETS: `127.0.0.1:${closed},127.0.0.1:${live.address().port}` });
    const found = await discoverBrokers(cfg, 300);
    expect(found.map((b) => b.url)).toEqual(["http://127.0.0.1:4242"]);
  });
});
