/**
 * Run with bun: `bun scripts/bun-udp-discovery.ts` (needs the protocol package built).
 * bun reports ECONNREFUSED of a send to a closed port as the error of the next send and drops that packet.
 * Checks that client discovery, broker probe and broker announce still reach a live target listed after a closed one
 * (closed, live) and between two closed ones (closed1, live, closed2), and that the responder still answers a probe
 * after announcing to closed targets. Loopback only. Exits 1 on failure.
 * Run it next to the bun row of the e2e matrix (scripts/e2e-matrix.mjs on feature/e2e-matrix), with the same bun binary.
 */
import { createSocket, type Socket } from "node:dgram";
import { DISCOVERY_KEY, DISCOVERY_REPLY_VALUE } from "@unagents/messenger-protocol";
import { loadConfig } from "../packages/core/src/config.ts";
import { discoverBrokers } from "../packages/core/src/resolve.ts";
import { buildAnnounce, probeBrokers, sendAnnounce, startDiscoveryResponder } from "../packages/broker/src/discovery.ts";

const socks: Socket[] = [];
const bindUdp = () =>
  new Promise<Socket>((resolve) => {
    const s = createSocket({ type: "udp4" });
    socks.push(s);
    s.bind(0, "127.0.0.1", () => resolve(s));
  });
async function closedPort(): Promise<number> {
  const s = createSocket({ type: "udp4" });
  await new Promise<void>((r) => s.bind(0, "127.0.0.1", () => r()));
  const port = s.address().port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const live = await bindUdp();
const livePort = live.address().port;
let announced = 0;
live.on("message", (m, rinfo) => {
  const j = JSON.parse(m.toString());
  if (j.mesh) announced++;
  else live.send(JSON.stringify({ [DISCOVERY_KEY]: DISCOVERY_REPLY_VALUE, port: 4242, id: "live" }), rinfo.port, rinfo.address);
});

const results: Record<string, boolean> = {};
const orders: Record<string, () => Promise<string[]>> = {
  "closed, live": async () => [`127.0.0.1:${await closedPort()}`, `127.0.0.1:${livePort}`],
  "closed1, live, closed2": async () => [`127.0.0.1:${await closedPort()}`, `127.0.0.1:${livePort}`, `127.0.0.1:${await closedPort()}`],
};
const sender = await bindUdp();
for (const [name, order] of Object.entries(orders)) {
  const c = await discoverBrokers(loadConfig({ AGENT_MESSENGER_DISCOVERY_TARGETS: (await order()).join(",") }), 500);
  results[`client discoverBrokers (${name})`] = c.some((b) => b.url === "http://127.0.0.1:4242");

  const p = await probeBrokers({ port: 0, addr: "", timeoutMs: 500, targets: await order() });
  results[`broker probeBrokers (${name})`] = p.some((b) => b.url === "http://127.0.0.1:4242");

  announced = 0;
  const t = (await order()).map((s) => ({ host: "127.0.0.1", port: Number(s.split(":")[1]) }));
  sendAnnounce(sender, buildAnnounce({ token: "t", id: "a", port: 1234, version: "0", ts: Date.now() }), t);
  await new Promise((r) => setTimeout(r, 300));
  results[`broker sendAnnounce (${name})`] = announced > 0;
}

// responder: announce to two closed targets through the responder socket, then a probe must still get its reply
const responder = await startDiscoveryResponder({ port: 0, addr: "127.0.0.1", reply: () => ({ [DISCOVERY_KEY]: DISCOVERY_REPLY_VALUE, port: 5151, id: "resp", version: "0" }) as never });
socks.push(responder);
const closedTargets = [await closedPort(), await closedPort()].map((port) => ({ host: "127.0.0.1", port }));
sendAnnounce(responder, buildAnnounce({ token: "t", id: "r", port: 5151, version: "0", ts: Date.now() }), closedTargets);
await new Promise((r) => setTimeout(r, 100));
const r = await probeBrokers({ port: 0, addr: "", timeoutMs: 500, targets: [`127.0.0.1:${responder.address().port}`] });
results["responder reply after announcing to closed1, closed2"] = r.some((b) => b.url === "http://127.0.0.1:5151");

for (const s of socks) s.close();
let ok = true;
for (const [k, v] of Object.entries(results)) {
  console.log(`${v ? "ok  " : "FAIL"} ${k}`);
  ok &&= v;
}
console.log(`runtime: ${typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node"} ${process.version}`);
process.exit(ok ? 0 : 1);
