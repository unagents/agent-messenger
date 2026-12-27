import { createSocket } from "node:dgram";
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import type { DiscoveryReply } from "@unagents/messenger-protocol";
import { DEFAULT_HTTP_PORT, DISCOVERY_BROADCAST_ADDR, DISCOVERY_KEY, DISCOVERY_PROBE_VALUE, DISCOVERY_REPLY_VALUE } from "./constants.js";
import type { BrokerClient } from "./broker.js";
import { checkCandidate } from "./candidate.js";
import type { ClientConfig } from "./config.js";
import { isLocalHost } from "./config.js";
import { CodedError } from "./peer.js";
import { brokerError } from "./protocol-error.js";
import { readSavedBroker } from "./saved-broker.js";

/** Where the current broker came from (vocabulary of `get_broker`'s `source`). */
export type BrokerKind = "env" | "saved" | "discovery" | "fallback" | "set_broker";

export interface ResolvedBroker {
  url: string;
  host: string;
  /** `"env"` / `"set_broker"` / `"saved <file>"` / `"config <file>"` / `"config (options)"` / `"discovery (<id>)"` / `"local fallback"` (log text) */
  source: string;
  /** Same thing as a fixed word: `env` / `saved` (client.json, legacy config.json, `options.brokers`) / `discovery` / `fallback` / `set_broker`. */
  kind: BrokerKind;
  isLocal: boolean;
}

export interface DiscoveredBroker {
  url: string;
  host: string;
  port: number;
  id: string;
  version: string;
  /** The broker is a local fallback (it will hand over to a real broker and exit). */
  fallback: boolean;
  /** The broker takes part in the mesh (`mesh: true` in its reply). */
  mesh: boolean;
}

export type Logger = (msg: string) => void;

/** `config.json brokers` deprecation is logged once per file and process. */
const warnedLegacyConfig = new Set<string>();

/** One `/health` per named broker under the `preferred` policy (asked in order, so at most this long each). */
const NAMED_HEALTH_TIMEOUT_MS = 1500;

/**
 * Find the broker and set the client URL.
 *
 *   0. pin      `set_broker(url)` for this session (`pin`)
 *   1. env      AGENT_MESSENGER_HOST (+PORT)
 *   2. saved    a non-empty `options.brokers` alone (before and instead of `client.json`; design 形123 (2)), else
 *               `client.json` broker, then (legacy) `config.json` `brokers`; first reachable.
 *               A non-empty `options.brokers` names the broker: when none of them answers, BROKER_UNREACHABLE
 *               (no saved choice, no discovery, no local; design 形122 (2))
 *   3. discover UDP probe: a real broker beats a fallback, a mesh broker beats a non-mesh one; an old broker
 *               (no `events` in `/health` features) is skipped unless every one found is old; a broker whose
 *               `/health` does not answer as a broker is skipped (none usable: go on to 4; only 401/403: UNAUTHORIZED)
 *   4. local    127.0.0.1:PORT (caller may auto-launch)
 *
 * Policy (`cfg.brokerPolicy`, Issue #35). `strict` (default): as above, a named broker (0, 1, `options.brokers`) is
 * returned or fails without looking further. `preferred`: each named broker's `/health` is asked first, in the order
 * 0, 1, `options.brokers`; one that does not answer is skipped, and when none answers the resolution goes on to the
 * following steps (2 saved unless `options.brokers` is given, 3, 4). A named broker that answers 401 / 403 or not as
 * a broker is neither taken nor gone around: when no other named broker is usable, UNAUTHORIZED / BROKER_UNREACHABLE.
 * The judgement is `checkCandidate` (#33), not a copy of it.
 */
export async function resolveBroker(
  cfg: ClientConfig,
  broker: BrokerClient,
  log: Logger,
  brokers?: string[],
  pin?: string | null,
  isCurrent?: () => boolean
): Promise<ResolvedBroker> {
  // isCurrent: false once a newer resolution started (a stopped connect's late result must not move the URL; design 形98)
  const done = (r: ResolvedBroker): ResolvedBroker => {
    if (!isCurrent || isCurrent()) broker.setUrl(r.url);
    return r;
  };

  const preferred = cfg.brokerPolicy === "preferred";
  /** preferred: named brokers that answered, but not as a broker we may use (never gone around) */
  const refused: string[] = [];
  const notBroker: string[] = [];
  /** Is this named broker taken? strict: always (as before). preferred: only when it answers as a broker. */
  const takeNamed = async (url: string, what: string): Promise<boolean> => {
    if (!preferred) return true;
    const c = await checkCandidate(broker, url, NAMED_HEALTH_TIMEOUT_MS);
    if (c.kind === "ok") return true;
    if (c.kind === "unreachable") {
      log(`named broker (${what}) not reachable: ${url} (policy preferred: trying the next candidate)`);
    } else if (c.kind === "unauthorized") {
      refused.push(url);
      log(`named broker (${what}) ${url} answered /health with ${c.status}: not usable, not gone around`);
    } else {
      notBroker.push(url);
      log(`named broker (${what}) ${url} answered /health with ${c.status}, not a broker's answer: not usable, not gone around`);
    }
    return false;
  };
  /** preferred, no named broker taken: one that answered and refused us ends the resolution here */
  const failRefused = () => {
    if (refused.length) {
      throw new CodedError(`UNAUTHORIZED: named broker refused /health (401/403): ${refused.join(", ")}`, "UNAUTHORIZED");
    }
    if (notBroker.length) {
      throw new CodedError(`BROKER_UNREACHABLE: named broker did not answer /health as a broker: ${notBroker.join(", ")}`, "BROKER_UNREACHABLE");
    }
  };

  // 0. pinned by set_broker (the caller decides when a pin is dropped)
  if (pin && (await takeNamed(pin, "set_broker"))) {
    const host = hostOf(pin);
    return done({ url: pin, host, source: "set_broker", kind: "set_broker", isLocal: isLocalHost(host) });
  }

  // 1. explicit
  if (cfg.host) {
    const url = `http://${cfg.host}:${cfg.port}`;
    if (await takeNamed(url, "env")) return done({ url, host: cfg.host, source: "env", kind: "env", isLocal: isLocalHost(cfg.host) });
  }

  // 2. saved: client.json, then the legacy config file (or the library option)
  // a non-empty options.brokers (set in code by the embedding program) comes before the saved choice and replaces
  // it: another session's client.json on the host does not win over it (design 形123 (2))
  const named = brokers !== undefined && brokers.length > 0;
  const saved = named ? null : readSavedBroker(cfg);
  const candidates: { url: string; source: string }[] = [];
  if (saved) {
    try {
      candidates.push({ url: normalizeBrokerUrl(saved, cfg.port), source: `saved ${cfg.clientFile}` });
    } catch {
      log(`saved broker is not a valid URL: ${saved}`);
    }
  }
  if (brokers === undefined) {
    for (const url of readConfigBrokers(cfg)) candidates.push({ url, source: `config ${cfg.configFile}` });
  } else {
    for (const s of brokers) candidates.push({ url: normalizeBrokerUrl(s, cfg.port), source: "config (options)" });
  }
  if (!named) failRefused();
  for (const c of candidates) {
    if (named && preferred ? await takeNamed(c.url, "options.brokers") : await broker.health(c.url, 1500)) {
      if (c.source.startsWith("config ") && c.source !== "config (options)" && !warnedLegacyConfig.has(cfg.configFile)) {
        warnedLegacyConfig.add(cfg.configFile);
        log("config.json brokers is deprecated; use set_broker(url, persist: true)");
      }
      const host = hostOf(c.url);
      return done({ url: c.url, host, source: c.source, kind: "saved", isLocal: isLocalHost(host) });
    }
    if (!(named && preferred)) log(`${c.source.startsWith("saved") ? "saved" : "config"} broker not reachable: ${c.url}`);
  }
  if (named) failRefused();
  // options.brokers names the broker (like env and set_broker): never go on to another one (design 形122 (2), 7 章)
  // preferred: none of the named brokers answers, so discovery and the local step may be taken (Issue #35)
  if (named && !preferred) {
    throw new CodedError(
      `BROKER_UNREACHABLE: none of the named brokers (options.brokers) is reachable: ${candidates.filter((c) => c.source === "config (options)").map((c) => c.url).join(", ")}`,
      "BROKER_UNREACHABLE"
    );
  }

  // 3. discovery
  if (cfg.discoveryEnabled) {
    const found = await discoverBrokers(cfg);
    if (found.length) {
      // a real broker beats a fallback, a mesh broker beats a plain one; discoverBrokers sorts them first
      const b = await pickDiscovered(found, broker, log);
      if (b) return done({ url: b.url, host: b.host, source: `discovery (${b.id})`, kind: "discovery", isLocal: isLocalHost(b.host) });
    }
    log("discovery: no broker answered");
  }

  // 4. local
  const url = `http://127.0.0.1:${cfg.port}`;
  return done({ url, host: "127.0.0.1", source: "local fallback", kind: "fallback", isLocal: true });
}

/** One `/health` per discovery candidate; all are asked at once, so the whole pick takes at most this long. */
const DISCOVERY_HEALTH_TIMEOUT_MS = 1500;

/**
 * Discovery only (design 形120 (3), Issue #33). A UDP reply alone does not make a broker alive: every candidate's
 * `/health` is asked (`checkCandidate`, all at once, bounded by DISCOVERY_HEALTH_TIMEOUT_MS), then in rank order:
 *
 *   1. the first candidate that answers as a broker with `events` is taken;
 *   2. else, if one answered as an old broker (no `events` in `features`), the first old one is used as before, so
 *      the start fails with BROKER_TOO_OLD;
 *   3. else, if one answered 401 / 403, UNAUTHORIZED is thrown: it is alive and refuses us, which is not "down", so
 *      the local fallback is not taken instead of it;
 *   4. else `null`: nothing usable (no answer, or not a broker's answer); the caller goes on to the local step.
 *
 * A candidate that does not answer, or answers something else, is skipped and logged.
 */
async function pickDiscovered(found: DiscoveredBroker[], broker: BrokerClient, log: Logger): Promise<DiscoveredBroker | null> {
  const checks = await Promise.all(found.map((b) => checkCandidate(broker, b.url, DISCOVERY_HEALTH_TIMEOUT_MS)));
  const old: DiscoveredBroker[] = [];
  const refused: DiscoveredBroker[] = [];
  for (let i = 0; i < found.length; i++) {
    const b = found[i];
    const c = checks[i];
    if (c.kind === "ok") {
      if (!c.events) {
        old.push(b);
        continue;
      }
      for (const o of old) log(`discovery: skipped old broker ${o.url} (${o.id}; no events in /health features)`);
      return b;
    }
    if (c.kind === "unauthorized") {
      refused.push(b);
      log(`discovery: ${b.url} (${b.id}) answered /health with ${c.status}: not usable`);
    } else if (c.kind === "invalid") {
      log(`discovery: skipped ${b.url} (${b.id}; /health answered ${c.status}, not a broker's answer)`);
    } else {
      log(`discovery: skipped ${b.url} (${b.id}; /health did not answer)`);
    }
  }
  if (old.length) {
    log(`discovery: every broker found is old (no events in /health features): ${old.map((o) => o.url).join(", ")}`);
    return old[0];
  }
  if (refused.length) {
    throw new CodedError(`UNAUTHORIZED: discovered broker refused /health (401/403): ${refused.map((o) => o.url).join(", ")}`, "UNAUTHORIZED");
  }
  return null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** ~/.agent-messenger/config.json → ["http://host:port", ...] */
export function readConfigBrokers(cfg: ClientConfig): string[] {
  try {
    const parsed = JSON.parse(readFileSync(cfg.configFile, "utf8")) as { brokers?: unknown; broker?: unknown };
    const list: unknown[] = Array.isArray(parsed.brokers) ? parsed.brokers : parsed.broker ? [parsed.broker] : [];
    const out: string[] = [];
    for (const s of list) {
      if (typeof s === "string" && s.trim()) out.push(normalizeBrokerUrl(s, cfg.port));
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * `host`, `host:port` or `http://host[:port]` → `http://host:port` (default port 7901). Only http is supported;
 * anything else throws `INVALID_BROKER_URL`.
 */
export function normalizeBrokerUrl(s: string, defaultPort: number = DEFAULT_HTTP_PORT): string {
  const raw = s.trim();
  try {
    if (raw === "" || /\s/.test(raw)) throw new Error("empty or has whitespace");
    const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw);
    if (hasScheme && !/^http:\/\//i.test(raw)) throw new Error("not http");
    const u = new URL(hasScheme ? raw : `http://${raw}`);
    if (!u.hostname) throw new Error("no host");
    if (!u.port) u.port = String(defaultPort);
    return u.origin;
  } catch {
    throw brokerError("INVALID_BROKER_URL", `Invalid broker URL: ${s}`);
  }
}

/** Probe targets: explicit `host:port` list, else the pinned address, else 255.255.255.255 plus every IPv4 interface's directed broadcast. */
function probeTargets(cfg: ClientConfig): { host: string; port: number }[] {
  const explicit: { host: string; port: number }[] = [];
  for (const s of cfg.discoveryTargets) {
    const i = s.lastIndexOf(":");
    const port = Number(s.slice(i + 1));
    if (i > 0 && Number.isInteger(port) && port >= 1 && port <= 65535) explicit.push({ host: s.slice(0, i), port });
  }
  if (explicit.length) return explicit;
  return broadcastHosts(cfg).map((host) => ({ host, port: cfg.discoveryPort }));
}

function broadcastHosts(cfg: ClientConfig): string[] {
  if (cfg.discoveryAddr) return [cfg.discoveryAddr];
  const targets = new Set<string>([DISCOVERY_BROADCAST_ADDR]);
  const ifaces = networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    const list = ifaces[name] ?? [];
    for (const i of list) {
      if (i.family !== "IPv4" || i.internal || !i.netmask) continue;
      const ip = i.address.split(".").map(Number);
      const mask = i.netmask.split(".").map(Number);
      const parts: string[] = [];
      for (let k = 0; k < 4; k++) parts.push(String((ip[k] & mask[k]) | (~mask[k] & 255)));
      targets.add(parts.join("."));
    }
  }
  return [...targets];
}

/** Non-fallback first, then mesh first; equal rank keeps arrival order (Array.sort is stable). */
export function rankBrokers(list: DiscoveredBroker[]): DiscoveredBroker[] {
  return list.slice().sort((a, b) => Number(a.fallback) - Number(b.fallback) || Number(b.mesh) - Number(a.mesh));
}

/**
 * Send a UDP probe and collect broker answers for `discoveryTimeoutMs`.
 * Answers: {"agent-messenger":"broker","id":..,"port":..,"version":..}; the broker's
 * address is the packet's source address.
 */
export function discoverBrokers(cfg: ClientConfig, timeoutMs = cfg.discoveryTimeoutMs): Promise<DiscoveredBroker[]> {
  return new Promise<DiscoveredBroker[]>((resolve) => {
    const sock = createSocket({ type: "udp4", reuseAddr: true });
    const found = new Map<string, DiscoveredBroker>();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // already closed
      }
      resolve(rankBrokers([...found.values()]));
    };
    const timer = setTimeout(finish, timeoutMs);
    sock.on("error", finish);
    sock.on("message", (msg, rinfo) => {
      try {
        const m = JSON.parse(msg.toString()) as Partial<DiscoveryReply>;
        if (m[DISCOVERY_KEY] !== DISCOVERY_REPLY_VALUE || !m.port) return;
        const host = rinfo.address;
        const url = `http://${host}:${m.port}`;
        if (!found.has(url)) {
          found.set(url, { url, host, port: m.port, id: m.id ?? host, version: m.version ?? "", fallback: m.fallback === true, mesh: m.mesh === true });
        }
      } catch {
        // not ours
      }
    });
    sock.bind(0, () => {
      try {
        sock.setBroadcast(true);
      } catch {
        // some platforms refuse; directed sends still work
      }
      const probe = Buffer.from(JSON.stringify({ [DISCOVERY_KEY]: DISCOVERY_PROBE_VALUE }));
      // bun reports a refused earlier send as the error of the next send and drops that packet: resend to the
      // same target while ECONNREFUSED comes back, at most targets.length resends in all (one refusal per closed target).
      const targets = probeTargets(cfg);
      let resends = targets.length;
      const send = (t: { host: string; port: number }): void => {
        try {
          sock.send(probe, t.port, t.host, (err) => {
            if ((err as NodeJS.ErrnoException | null)?.code === "ECONNREFUSED" && resends > 0 && !settled) {
              resends--;
              send(t);
            }
          });
        } catch {
          // socket closing
        }
      };
      for (const t of targets) send(t);
    });
  });
}
