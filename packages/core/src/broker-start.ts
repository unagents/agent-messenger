import { spawn } from "node:child_process";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { connect as netConnect } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import type { HealthResponse } from "@unagents/messenger-protocol";
import { FALLBACK_ENV } from "./constants.js";
import type { Env } from "./config.js";
import { CodedError } from "./peer.js";

/**
 * Start of the local fallback broker, shared by every session of one host (Issue #34).
 *
 * Several sessions that lose their broker at the same moment all reach this function. Only one of them may run
 * the broker command for a port; the others wait for that broker and use it.
 *
 * How it is kept to one:
 *  - a lock file `broker-start-<hostname>-<port>.lock` in the state directory, made with an exclusive create. The
 *    hostname is this machine's, with characters that are unsafe in a file name replaced, so a state directory shared
 *    with another host does not share the lock. It records the owner (pid, hostname, time, a random nonce). A lock is
 *    taken over only when its owner is gone (same hostname and the pid does not exist) or it is older than
 *    `lockStaleMs`. Nothing is ever signalled except `kill(pid, 0)`, which only asks whether the pid exists.
 *  - health is asked again after the lock is taken (another session may have started the broker meanwhile) and
 *    after the spawn. Only a `/health` answer with `status: "ok"` counts; an open port alone does not.
 *  - a failed start is recorded in `broker-start-<hostname>-<port>.fail`. Until its wait is over (doubling from
 *    `backoffBaseMs` up to `backoffMaxMs`, with jitter), further calls of any session fail at once without a spawn.
 *    A healthy broker clears the record.
 *
 * The lock is a guard against the common race, not a proof: two sessions that both take over the same stale lock in
 * the same instant can both spawn. The port then lets only one broker listen, and both sessions use that one.
 *
 * Time, with the defaults, one call returns or throws within about 25 seconds (25200 ms):
 *  - lock: the wait ends at `lockWaitMs + HEALTH_SLACK_MS` of elapsed time (10000 ms), and that check follows a health
 *    call of up to `HEALTH_SLACK_MS` (2000 ms) — 12000 ms
 *  - then one health call after the lock is taken, before the spawn — 2000 ms
 *  - start: the loop condition allows `startWaitMs + HEALTH_SLACK_MS` (8000 ms); the body may still sleep `pollMs`
 *    (200 ms) and run one health call (2000 ms) — 10200 ms
 *  - a failed start then probes the port for 1000 ms
 *
 * The command, its environment and the log file (`<stateDir>/broker.log`) are the ones the client used before.
 * Nothing of the environment (token included) is logged or written to the lock or the failure record.
 *
 * Only `node:` built-ins that core already uses in the native build path (`node:net`, `node:fs`, `node:child_process`).
 */

/** The code of every failure thrown here (the same string as `BROKER_START_FAILED` of messenger.ts). */
const START_FAILED = "BROKER_START_FAILED";

/**
 * Why the start failed (`reason` on the thrown error):
 *  - `timeout`: the command ran but no broker answered `/health` within `startWaitMs`
 *  - `exited`: the command ended with a failure and no broker answers
 *  - `spawn_error`: the command could not be run
 *  - `port_in_use`: something that is not a broker listens on the port
 *  - `lock_busy`: another live session holds the start lock and no broker came up within `lockWaitMs`
 *  - `backoff`: a recent start failed; no spawn until its wait is over
 */
export type BrokerStartFailure = "timeout" | "exited" | "spawn_error" | "port_in_use" | "lock_busy" | "backoff";

export interface BrokerStartTiming {
  /** spacing of the health checks after the spawn */
  pollMs: number;
  /** how long the spawned broker may take to answer `/health` */
  startWaitMs: number;
  /** after the command ended with a failure: how long a broker of another process may still take to answer */
  exitSettleMs: number;
  /** how long to wait for a start lock held by another live session */
  lockWaitMs: number;
  /** a lock older than this is taken over even when its owner still exists */
  lockStaleMs: number;
  /** spacing of the lock retries: starts at min, doubles up to max, each with jitter */
  lockPollMinMs: number;
  lockPollMaxMs: number;
  /** wait after a failed start: base, doubled per failure up to max, with jitter */
  backoffBaseMs: number;
  backoffMaxMs: number;
}

export const BROKER_START_TIMING: BrokerStartTiming = {
  pollMs: 200,
  startWaitMs: 6000,
  exitSettleMs: 1000,
  lockWaitMs: 8000,
  lockStaleMs: 20000,
  lockPollMinMs: 100,
  lockPollMaxMs: 500,
  backoffBaseMs: 1000,
  backoffMaxMs: 60000,
};

/** one health request may take this long (the default of `BrokerClient.health`); part of the time bounds */
const HEALTH_SLACK_MS = 2000;

export interface StartLocalBrokerOptions {
  /** URL of the local broker to start, e.g. `http://127.0.0.1:7901`. Its port is given to the command and names the lock. */
  url: string;
  /** the broker command, whitespace separated (`ClientConfig.brokerCmd`) */
  brokerCmd: string;
  /** where the lock, the failure record and `broker.log` live (`ClientConfig.stateDir`) */
  stateDir: string;
  /** environment given to the command (plus the port and the fallback mark) */
  env: Env;
  /** `GET /health` of `url`; `null` when unreachable or not 2xx (`BrokerClient.health`) */
  health: () => Promise<HealthResponse | null>;
  log: (msg: string) => void;
  /** checked before the spawn and between waits; an aborted call never spawns */
  signal?: AbortSignal;
  /** the error thrown when `signal` is aborted */
  aborted: () => Error;
  timing?: Partial<BrokerStartTiming>;
}

export interface StartLocalBrokerResult {
  /** true: this call ran the command and its broker answers. false: a broker of another process answers. */
  started: boolean;
}

interface LockInfo {
  pid: number;
  host: string;
  at: number;
  nonce: string;
}

interface FailRecord {
  count: number;
  at: number;
  waitMs: number;
}


/** File-name token for this machine, so a shared state directory does not collide with another host's lock. */
export function startFileToken(host: string): string {
  const s = host.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64);
  return s || "host";
}

/** Lock and failure-record paths for this machine and port. */
export function startRecordPaths(stateDir: string, port: string, host = hostname()): { lockPath: string; failPath: string } {
  const base = `broker-start-${startFileToken(host)}-${port || "80"}`;
  return { lockPath: join(stateDir, `${base}.lock`), failPath: join(stateDir, `${base}.fail`) };
}

const errno = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const jitter = (ms: number) => Math.round(ms * (0.75 + Math.random() * 0.5));

function failure(reason: BrokerStartFailure, text: string): Error {
  return Object.assign(new CodedError(`${START_FAILED}: ${text}`, START_FAILED), { reason });
}

export function isBroker(h: HealthResponse | null): boolean {
  return !!h && (h as { status?: unknown }).status === "ok";
}

function tryAcquire(path: string, me: LockInfo): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (e) {
    if (errno(e) === "EEXIST") return false;
    throw e;
  }
  try {
    writeSync(fd, JSON.stringify(me));
  } finally {
    closeSync(fd);
  }
  return true;
}

function readLock(path: string): { raw: string; info: LockInfo | null; mtimeMs: number } | null {
  try {
    const raw = readFileSync(path, "utf8");
    const mtimeMs = statSync(path).mtimeMs;
    let info: LockInfo | null = null;
    try {
      const v = JSON.parse(raw) as Partial<LockInfo>;
      if (typeof v.pid === "number" && typeof v.at === "number" && typeof v.nonce === "string") {
        info = { pid: v.pid, at: v.at, nonce: v.nonce, host: typeof v.host === "string" ? v.host : "" };
      }
    } catch {
      // being written, or damaged: judged by its age below
    }
    return { raw, info, mtimeMs };
  } catch {
    return null; // gone meanwhile
  }
}

/** Does the pid exist? Signal 0 delivers nothing. Anything but "no such process" counts as existing. */
function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errno(e) !== "ESRCH";
  }
}

function isStale(l: { info: LockInfo | null; mtimeMs: number }, staleMs: number): boolean {
  const now = Date.now();
  if (!l.info) return now - l.mtimeMs > Math.min(staleMs, 2000); // the write follows the create at once
  if (now - l.info.at > staleMs) return true;
  return l.info.host === hostname() && !pidExists(l.info.pid);
}

/**
 * Take a stale lock away. The rename is atomic; when what was renamed is not the stale lock that was read (another
 * session took it over first and this is its fresh lock), it is put back unless a newer lock is already there.
 */
function removeStale(path: string, seenRaw: string, nonce: string): void {
  const tmp = `${path}.${process.pid}.${nonce}.stale`;
  try {
    renameSync(path, tmp);
  } catch {
    return;
  }
  let raw: string | null = null;
  try {
    raw = readFileSync(tmp, "utf8");
  } catch {
    // unreadable: dropped below
  }
  if (raw !== null && raw !== seenRaw) {
    try {
      linkSync(tmp, path);
    } catch {
      // a newer lock exists
    }
  }
  try {
    unlinkSync(tmp);
  } catch {
    // already gone
  }
}

function holds(path: string, nonce: string): boolean {
  return readLock(path)?.info?.nonce === nonce;
}

function release(path: string, nonce: string): void {
  const seen = readLock(path);
  if (seen?.info?.nonce !== nonce) return;
  // same shape as removeStale: rename first, delete only if the nonce is still ours, otherwise put it back
  const tmp = `${path}.${process.pid}.${nonce}.release`;
  try {
    renameSync(path, tmp);
  } catch {
    return;
  }
  let raw: string | null = null;
  try {
    raw = readFileSync(tmp, "utf8");
  } catch {
    // unreadable: dropped below
  }
  if (raw !== null && raw !== seen.raw) {
    try {
      linkSync(tmp, path);
    } catch {
      // a newer lock exists
    }
  }
  try {
    unlinkSync(tmp);
  } catch {
    // already gone
  }
}

function readFail(path: string): FailRecord | null {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Partial<FailRecord>;
    if (typeof v.count === "number" && typeof v.at === "number" && typeof v.waitMs === "number") return { count: v.count, at: v.at, waitMs: v.waitMs };
  } catch {
    // none
  }
  return null;
}

function clearFail(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // none
  }
}

/** Does anything accept a TCP connection there? (port taken by another program, or nothing listening at all) */
function portOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let done = false;
    const sock = netConnect(port, host);
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(v);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.on("connect", () => finish(true));
    sock.on("error", () => finish(false));
  });
}

/**
 * Make sure a local broker answers at `url`, starting it when none does. At most one spawn per call.
 *
 * Resolves when a broker answers `/health` (`started` tells whether this call ran the command).
 * Throws `aborted()` when `signal` is aborted, else a `CodedError` with code `BROKER_START_FAILED` and a
 * `reason` (`BrokerStartFailure`). It never stops another process: a command that is still running at the timeout is
 * left alone, as before.
 */
export async function startLocalBroker(o: StartLocalBrokerOptions): Promise<StartLocalBrokerResult> {
  const t: BrokerStartTiming = { ...BROKER_START_TIMING, ...o.timing };
  const u = new URL(o.url);
  const port = u.port;
  const healthy = async () => isBroker(await o.health());
  const checkAbort = () => {
    if (o.signal?.aborted) throw o.aborted();
  };
  checkAbort();
  mkdirSync(o.stateDir, { recursive: true });
  const { lockPath, failPath } = startRecordPaths(o.stateDir, port);
  const me: LockInfo = { pid: process.pid, host: hostname(), at: Date.now(), nonce: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}` };

  // 1. the start lock; while another session holds it, its broker may come up
  let slept = 0;
  let step = t.lockPollMinMs;
  const t0 = Date.now();
  for (;;) {
    checkAbort();
    me.at = Date.now();
    if (tryAcquire(lockPath, me)) break;
    const seen = readLock(lockPath);
    if (seen && isStale(seen, t.lockStaleMs)) {
      removeStale(lockPath, seen.raw, me.nonce);
      me.at = Date.now();
      if (tryAcquire(lockPath, me)) break;
    }
    if (await healthy()) {
      o.log("Broker started by another session");
      return { started: false };
    }
    if (slept >= t.lockWaitMs || Date.now() - t0 >= t.lockWaitMs + HEALTH_SLACK_MS) {
      throw failure("lock_busy", `another session is starting the local broker on port ${port} and it did not come up within ${Math.round(t.lockWaitMs / 1000)} seconds`);
    }
    const d = jitter(step);
    await sleep(d);
    slept += d;
    step = Math.min(step * 2, t.lockPollMaxMs);
  }

  try {
    // 2. with the lock: another session may have started the broker meanwhile
    if (await healthy()) {
      clearFail(failPath);
      o.log("Broker already running");
      return { started: false };
    }
    checkAbort();
    const prev = readFail(failPath);
    const now = Date.now();
    if (prev && now < prev.at + prev.waitMs) {
      throw failure("backoff", `the last start of the local broker on port ${port} failed; next try in ${Math.ceil((prev.at + prev.waitMs - now) / 1000)} seconds`);
    }
    if (!holds(lockPath, me.nonce)) throw failure("lock_busy", `the start lock for port ${port} was taken over by another session`);

    // 3. one spawn
    o.log("Starting local broker daemon...");
    const st: { exit: { code: number | null } | null; err: Error | null } = { exit: null, err: null };
    const argv = o.brokerCmd.trim().split(/\s+/);
    const out = openSync(`${o.stateDir}/broker.log`, "a");
    try {
      const proc = spawn(argv[0], argv.slice(1), {
        stdio: ["ignore", out, out],
        detached: true,
        // FALLBACK_ENV: this broker is a stop-gap; it hands over to a real broker once one shows up and exits
        env: { ...o.env, AGENT_MESSENGER_PORT: port, [FALLBACK_ENV]: "1" },
      });
      proc.on("error", (e: Error) => {
        st.err = e;
      });
      proc.on("exit", (code: number | null) => {
        st.exit = { code };
      });
      proc.unref();
    } catch (e) {
      st.err = e instanceof Error ? e : new Error(String(e));
    } finally {
      closeSync(out);
    }

    // 4. wait for /health; a command that ended with a failure gets only the settle time
    let waited = 0;
    let settle: number | null = null;
    const s0 = Date.now();
    while (waited < t.startWaitMs && Date.now() - s0 < t.startWaitMs + HEALTH_SLACK_MS) {
      checkAbort(); // the broker already started stays (fallback rules as before)
      await sleep(t.pollMs);
      waited += t.pollMs;
      if (await healthy()) {
        clearFail(failPath);
        const own = !st.err && !st.exit;
        o.log(own ? "Broker started" : "Broker started by another session");
        return { started: own };
      }
      if (st.err || (st.exit && st.exit.code !== 0)) {
        if (settle === null) settle = t.exitSettleMs;
        settle -= t.pollMs;
        if (settle <= 0) break;
      }
    }

    // 5. failed: say why, and make every session wait before the next spawn
    const occupied = await portOpen(u.hostname, Number(port || "80"), 1000);
    // a failure counts as one of a row when this try began soon after the wait of the one before was over
    // (measured at the begin of the try: the wait for the broker above is not part of the gap)
    const count = prev && now - (prev.at + prev.waitMs) <= t.backoffMaxMs * 2 ? prev.count + 1 : 1;
    const waitMs = Math.min(t.backoffMaxMs, Math.round(t.backoffBaseMs * 2 ** Math.min(count - 1, 20) * (1 + Math.random() * 0.25)));
    try {
      writeFileSync(failPath, JSON.stringify({ count, at: Date.now(), waitMs } satisfies FailRecord));
    } catch {
      // without the record the next call spawns again; the caller's own retry spacing still applies
    }
    if (occupied) throw failure("port_in_use", `port ${port} is in use by a program that does not answer as a broker`);
    if (st.err) throw failure("spawn_error", "the broker command could not be run");
    if (st.exit && st.exit.code !== 0) throw failure("exited", `the broker command ended (exit code ${st.exit.code ?? "none"}) and no broker answers; see broker.log`);
    throw failure("timeout", `Failed to start broker daemon after ${Math.round(t.startWaitMs / 1000)} seconds`);
  } finally {
    release(lockPath, me.nonce);
  }
}
