import { homedir } from "node:os";
import { join } from "node:path";
import {
  BROKER_CMD_ENV,
  BROKER_POLICY_ENV,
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
  /** What to do when a named broker does not answer (`AGENT_MESSENGER_BROKER_POLICY`); unset = `strict`. See `BrokerPolicy`. */
  brokerPolicy?: BrokerPolicy;
}

/**
 * Policy for a named broker (set_broker pin, `AGENT_MESSENGER_HOST`, `options.brokers`) that does not answer (Issue #35).
 *
 * - `strict` (default, the behaviour before the setting existed): the named broker is the only one. It is retried;
 *   discovery and the local fallback are not taken instead of it (a pin from set_broker after connect is still
 *   given up after the grace period, as before).
 * - `preferred`: the named brokers come first, in the order pin, env, `options.brokers` (written order). One that
 *   does not answer `/health` is skipped; when none answers, the resolution goes on to the saved choice, discovery
 *   and the local step (started only where `autoStartBroker` allows it). A named broker that answers 401 / 403, or
 *   something that is not a broker's health, is alive and not ours to go around: UNAUTHORIZED / BROKER_UNREACHABLE.
 *   The client stays on the broker it moved to until that one fails (or set_broker): a named broker that comes back
 *   is not switched to by itself; the next resolution starts from the named brokers again.
 *
 * Priority: `MessengerClientOptions.brokerPolicy`, then the env variable, then `strict`.
 */
export type BrokerPolicy = "strict" | "preferred";

/** Policy from env; an unknown value is `strict`, with a warning to `log` (stderr without one). */
function brokerPolicy(raw: string | undefined, log?: (msg: string) => void): BrokerPolicy {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "preferred") return "preferred";
  if (v !== "" && v !== "strict") {
    const msg = `${BROKER_POLICY_ENV} must be strict or preferred; using strict`;
    if (log) log(msg);
    else process.stderr.write(`agent-messenger: ${msg}\n`);
  }
  return "strict";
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
    brokerPolicy: brokerPolicy(env[BROKER_POLICY_ENV], log),
  };
}

export function isLocalHost(host: string): boolean {
  for (const h of LOCAL_HOSTS) if (h === host) return true;
  return false;
}
