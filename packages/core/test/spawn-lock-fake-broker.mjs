/**
 * Test-only fake broker for Issue #34 process tests.
 * Records one spawn line, answers /health and /register on loopback.
 * If AM_HEALTH_GATE is set, /health waits until that file exists.
 */
import { createServer } from "node:http";
import { appendFileSync, existsSync } from "node:fs";

const port = Number(process.env.AGENT_MESSENGER_PORT);
const spawnLog = process.env.AM_SPAWN_LOG;
const registerLog = process.env.AM_REGISTER_LOG;
const gate = process.env.AM_HEALTH_GATE || "";
const id = process.env.AM_BROKER_ID || `fake-${process.pid}`;

if (spawnLog) appendFileSync(spawnLog, `${process.pid}\n`);

function waitGate() {
  if (!gate) return Promise.resolve();
  return new Promise((resolve) => {
    const tick = () => {
      if (existsSync(gate)) resolve();
      else setTimeout(tick, 20);
    };
    tick();
  });
}

let regs = 0;
const server = createServer(async (req, res) => {
  const url = req.url || "/";
  if (url.startsWith("/health")) {
    await waitGate();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ status: "ok", version: "test", id, port, peers: regs, fallback: true, features: ["events"] }));
    return;
  }
  if (req.method === "POST" && url.startsWith("/register")) {
    regs += 1;
    const peerId = `peer-${process.pid}-${regs}`;
    if (registerLog) appendFileSync(registerLog, `${peerId}\n`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: peerId }));
    return;
  }
  if (req.method === "POST" && (url.startsWith("/unregister") || url.startsWith("/heartbeat"))) {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.startsWith("/events")) {
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(JSON.stringify({ type: "hello", broker_id: id, version: "test", server_time: new Date().toISOString(), keepalive_ms: 60000 }) + "\n");
    return;
  }
  res.statusCode = 404;
  res.end();
});
server.on("error", () => process.exit(1));
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
