/**
 * ensureBroker must not treat a JSON 200 that is not a broker health as "already running" (Issue #34 review).
 * Loopback only. The foreign server is this test's; it is closed in afterEach.
 */
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMessengerClient, loadConfig } from "../src/index.js";

let dir = "";
const servers: Server[] = [];

function foreignJson(): Promise<number> {
  const body = JSON.stringify({ hello: "world" });
  const s = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
  });
  servers.push(s);
  return new Promise((resolve, reject) => {
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => resolve((s.address() as { port: number }).port));
  });
}

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

function cfg(port: number) {
  dir = mkdtempSync(join(tmpdir(), "am-foreign-health-"));
  const stateDir = join(dir, "state");
  const base = loadConfig({
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_PORT: String(port),
    AGENT_MESSENGER_BROKER_CMD: process.execPath + " " + join(dir, "no-broker.mjs"),
  });
  return {
    ...base,
    host: "",
    port,
    stateDir,
    configFile: join(dir, "config.json"),
    clientFile: join(dir, "client.json"),
    discoveryEnabled: false,
  };
}

describe("ensureBroker: a JSON 200 that is not a broker (Issue #34)", () => {
  it("local autoStart does not treat it as already running; the start fails as port_in_use and the other process stays", async () => {
    const port = await foreignJson();
    const logs: string[] = [];
    const c = createMessengerClient({
      config: cfg(port),
      autoStartBroker: true,
      name: "foreign-health",
      log: (m) => logs.push(m),
    });
    await expect(c.connect()).rejects.toMatchObject({ code: "BROKER_START_FAILED", reason: "port_in_use" });
    expect(logs).not.toContain("Broker already running");
    expect(servers[0]?.listening).toBe(true);
    await c.close().catch(() => {});
  }, 20000);

  it("without autoStart the same answer is BROKER_UNREACHABLE, not a start", async () => {
    const port = await foreignJson();
    const logs: string[] = [];
    const c = createMessengerClient({
      config: cfg(port),
      autoStartBroker: false,
      name: "foreign-off",
      log: (m) => logs.push(m),
    });
    await expect(c.connect()).rejects.toMatchObject({ code: "BROKER_UNREACHABLE" });
    expect(logs).not.toContain("Broker already running");
    expect(logs.some((l) => l.startsWith("Starting local broker"))).toBe(false);
    await c.close().catch(() => {});
  }, 20000);
});
