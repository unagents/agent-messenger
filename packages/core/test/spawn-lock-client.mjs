/**
 * One client process for Issue #34: connect with autoStartBroker and write the broker id it got.
 * Imports the built core package (packages/core/dist), not the TypeScript source.
 */
import { writeFileSync } from "node:fs";
import { createMessengerClient } from "../dist/index.mjs";

const port = Number(process.env.AM_PORT);
const stateDir = process.env.AM_STATE;
const out = process.env.AM_OUT;
const name = process.env.AM_NAME || "c";
const brokerCmd = process.env.AM_BROKER_CMD;
const env = {
  AGENT_MESSENGER_DISCOVERY: "off",
  AGENT_MESSENGER_PORT: String(port),
  AGENT_MESSENGER_HOST: "",
  AGENT_MESSENGER_BROKER_CMD: brokerCmd,
  AM_SPAWN_LOG: process.env.AM_SPAWN_LOG,
  AM_REGISTER_LOG: process.env.AM_REGISTER_LOG,
  AM_HEALTH_GATE: process.env.AM_HEALTH_GATE || "",
  AM_BROKER_ID: process.env.AM_BROKER_ID || "",
};

const client = createMessengerClient({
  name,
  autoStartBroker: true,
  log: () => {},
  env,
  config: {
    host: "",
    port,
    token: "",
    name,
    stateDir,
    configFile: `${stateDir}/config.json`,
    clientFile: `${stateDir}/client-${name}.json`,
    discoveryTargets: [],
    discoveryEnabled: false,
    discoveryPort: 0,
    discoveryAddr: "",
    discoveryTimeoutMs: 50,
    heartbeatIntervalMs: 60000,
    graceMs: 30000,
    brokerCmd,
  },
});

try {
  await client.connect();
  const info = await client.getBroker();
  writeFileSync(out, JSON.stringify({ ok: true, brokerId: info.id, url: info.url, name }) + "\n");
  if (process.env.AM_HOLD === "1") {
    setInterval(() => {}, 1000);
  } else {
    await client.close().catch(() => {});
    process.exit(0);
  }
} catch (e) {
  writeFileSync(out, JSON.stringify({ ok: false, name, error: e instanceof Error ? e.message : String(e) }) + "\n");
  process.exit(1);
}
