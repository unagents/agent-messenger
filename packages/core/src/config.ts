import { homedir } from "node:os";
import { join } from "node:path";
import {
  BROKER_CMD_ENV,
  CLIENT_STATE_ENV,
  DEFAULT_BROKER_CMD,
  DEFAULT_DISCOVERY_PORT,
  DEFAULT_DISCOVERY_TIMEOUT_MS,
  DEFAULT_GRACE_MS,
  DEFAULT_HTTP_PORT,
  DISCOVERY_TARGETS_ENV,
  ENV,
  GRACE_MS_ENV,
  HEARTBEAT_INTERVAL_MS,
  LOCAL_HOSTS,
} from "./constants.js";

/** Environment map (defaults to `process.env`). */
export type Env = Record<string, string | undefined>;

/**
 * Client configuration, read from the environment once at startup.
 * Same variables and defaults as the current `legacy/src/config.js` / `legacy/src/server.js`.
 */
export interface ClientConfig {
  /** Explicit broker host (`AGENT_MESSENGER_HOST`); `""` when unset or `"auto"`. */
  host: string;
  port: number;
  token: string;
  name: string;
  stateDir: string;
  /** Legacy client config (`config.json`, `brokers`): still read as a saved broker, deprecated (removed in 0.12.0). */
  configFile: string;
  /** Saved broker (`client.json`, `AGENT_MESSENGER_CLIENT_STATE`), written by `set_broker(url, persist: true)`. */
  clientFile: string;
  /** Explicit discovery send targets (`host:port`, `AGENT_MESSENGER_DISCOVERY_TARGETS`); empty = broadcast. */
  discoveryTargets: string[];
  discoveryEnabled: boolean;
  discoveryPort: number;
  discoveryAddr: string;
  discoveryTimeoutMs: number;
  heartbeatIntervalMs: number;
  /** Time the previous broker URL is retried after a failure before re-resolving (`AGENT_MESSENGER_GRACE_MS`, default 30000). */
  graceMs: number;
  brokerCmd: string;
}

/** Upper bound of the heartbeat interval set by env (design 形87): a name mark's wait gets at least one heartbeat. */
export const HEARTBEAT_INTERVAL_MAX_MS = 15_000;
let heartbeatCapWarned = false;

/** Heartbeat interval from env; above `HEARTBEAT_INTERVAL_MAX_MS` it is capped, with one warning per process (形87) to `log`, or stderr without one (形97 (5)). */
function heartbeatInterval(raw: string | undefined, log?: (msg: string) => void): number {
  const ms = parseInt(raw ?? String(HEARTBEAT_INTERVAL_MS), 10);
  if (!(ms > HEARTBEAT_INTERVAL_MAX_MS)) return ms;
  if (!heartbeatCapWarned) {
    heartbeatCapWarned = true;
    const msg = `heartbeat interval ${ms} ms is above ${HEARTBEAT_INTERVAL_MAX_MS} ms; using ${HEARTBEAT_INTERVAL_MAX_MS} ms`;
    if (log) log(msg);
    else process.stderr.write(`agent-messenger: ${msg}\n`);
  }
  return HEARTBEAT_INTERVAL_MAX_MS;
}

/** `log`: where the 形87 warning goes (design 形97 (5)); without it, stderr. */
export function loadConfig(env: Env, log?: (msg: string) => void): ClientConfig {
  const rawHost = (env[ENV.HOST] ?? "").trim();
  const stateDir = join(homedir(), ".agent-messenger");
  return {
    host: rawHost && rawHost.toLowerCase() !== "auto" ? rawHost : "",
    port: parseInt(env[ENV.PORT] ?? String(DEFAULT_HTTP_PORT), 10),
    token: env[ENV.TOKEN] ?? "",
    name: env[ENV.NAME] ?? "",
    stateDir,
    configFile: env[ENV.CONFIG] ?? join(stateDir, "config.json"),
    clientFile: env[CLIENT_STATE_ENV] ?? join(stateDir, "client.json"),
    discoveryTargets: (env[DISCOVERY_TARGETS_ENV] ?? "").split(",").map((s) => s.trim()).filter((s) => s !== ""),
    discoveryEnabled: (env[ENV.DISCOVERY] ?? "on").toLowerCase() !== "off",
    discoveryPort: parseInt(env[ENV.DISCOVERY_PORT] ?? String(DEFAULT_DISCOVERY_PORT), 10),
    discoveryAddr: env[ENV.DISCOVERY_ADDR] ?? "",
    discoveryTimeoutMs: parseInt(env[ENV.DISCOVERY_TIMEOUT_MS] ?? String(DEFAULT_DISCOVERY_TIMEOUT_MS), 10),
    heartbeatIntervalMs: heartbeatInterval(env[ENV.HEARTBEAT_MS], log),
    graceMs: parseInt(env[GRACE_MS_ENV] ?? String(DEFAULT_GRACE_MS), 10),
    brokerCmd: env[BROKER_CMD_ENV] ?? DEFAULT_BROKER_CMD,
  };
}

export function isLocalHost(host: string): boolean {
  for (const h of LOCAL_HOSTS) if (h === host) return true;
  return false;
}
