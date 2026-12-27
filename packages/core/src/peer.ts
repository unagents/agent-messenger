import { spawnSync } from "node:child_process";
import { hostname as osHostname } from "node:os";
import { NAME_PENDING, NAME_PENDING_RETRY_MS } from "@unagents/messenger-protocol";
import type { ProtocolDecl } from "@unagents/messenger-protocol";
import type { BrokerClient } from "./broker.js";
import type { Logger } from "./resolve.js";

/** Mutable identity of this peer. A plain object (no accessors) so it is safe in the native build. */
export interface PeerState {
  id: string | null;
  name: string;
  summary: string;
  hostname: string;
  cwd: string;
  gitRoot: string | null;
  tty: string | null;
  /**
   * The `pid` sent in `/register` (design 形120 (1)). Absent: `process.pid`. With the option `instanceId`:
   * `registrationPid(instanceId)`, so several messengers of one process do not replace each other's registration.
   */
  pid?: number;
}

/** Largest `instanceId` (`process.pid + 400 × 10,000,000` still fits a u32). */
export const MAX_INSTANCE_ID = 400;

/** The step of `registrationPid`: above every real pid (Linux at most 4,194,304, macOS 99,998). */
export const INSTANCE_PID_STEP = 10_000_000;

/**
 * The `pid` this process registers under with the option `instanceId` (design 形120 (1)): the integer
 * `process.pid + instanceId × 10,000,000` (e.g. pid 1234, instanceId 2 → `20001234`). A broker replaces an earlier
 * registration of the same `pid` and `hostname`; this pid is above every real pid, so it cannot match another process's
 * registration, and `pid % 10,000,000` is still this process's pid. It stays an integer that fits a u32, because readers
 * of `/list-peers` (bantou's desktop) read the pid as `u32`. The broker does not use the pid to check liveness (that is
 * `last_seen`).
 */
export function registrationPid(instanceId: number, pid: number = process.pid): number {
  if (!Number.isInteger(instanceId) || instanceId < 1 || instanceId > MAX_INSTANCE_ID) {
    throw new RangeError(`instanceId must be an integer from 1 to ${MAX_INSTANCE_ID}: ${String(instanceId)}`);
  }
  return pid + instanceId * INSTANCE_PID_STEP;
}

export function createPeerState(init: {
  name: string;
  summary?: string;
  hostname?: string;
  cwd?: string;
  instanceId?: number;
}): PeerState {
  return {
    ...(init.instanceId === undefined ? {} : { pid: registrationPid(init.instanceId) }),
    id: null,
    name: init.name,
    summary: init.summary ?? "",
    hostname: init.hostname ?? osHostname(),
    cwd: init.cwd ?? process.cwd(),
    gitRoot: null,
    tty: null,
  };
}

/**
 * Upper bound for the helper processes of the start (`git`, `ps`). They run synchronously before the peer registers,
 * so one that never ends would stop the start (the `web` host would never listen).
 */
export const HELPER_TIMEOUT_MS = 3000;

/**
 * Runs git and returns its trimmed stdout. `null` when the answer cannot be had: git is missing, exits non-zero,
 * prints nothing, throws, or does not end within `HELPER_TIMEOUT_MS` (it is then killed).
 */
function git(args: string[], cwd: string): string | null {
  try {
    const r = spawnSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"], timeout: HELPER_TIMEOUT_MS, killSignal: "SIGKILL" });
    if (r.error || r.status !== 0 || !r.stdout) return null;
    const out = r.stdout.toString().trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

export function detectGitRoot(cwd: string): string | null {
  return git(["rev-parse", "--show-toplevel"], cwd);
}

export function detectTty(): string | null {
  try {
    const r = spawnSync("ps", ["-o", "tty=", "-p", String(process.ppid)], { timeout: HELPER_TIMEOUT_MS, killSignal: "SIGKILL" });
    if (r.error || !r.stdout) return null;
    const tty = r.stdout.toString().trim();
    if (tty && tty !== "?" && tty !== "??") return tty;
  } catch {
    // ignore
  }
  return null;
}

/** An error with the broker's `code` (e.g. `NAME_TAKEN`). */
export class CodedError extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message);
    this.name = "CodedError";
  }
}

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;
/** stops its timer when `signal` aborts (an aborted wait must not delay the exit) */
const defaultSleep: Sleep = (ms, signal) =>
  new Promise((r) => {
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      r();
    }, ms);
    const stop = () => clearTimeout(t);
    signal?.addEventListener("abort", stop, { once: true });
  });

/** Text of a broker error: the broker's `error` already starts with its `code` (no doubling). */
export function brokerErrorText(r: { error: string; code?: string }): string {
  return r.code && !r.error.startsWith(`${r.code}:`) ? `${r.code}: ${r.error}` : r.error;
}

/**
 * `NAME_PENDING` (design 00 chapter 7): wait `retry_after_ms` (else NAME_PENDING_RETRY_MS) and send the same request
 * again. The broker answers on the retry with the id (new, or the taken-over holder's) or `NAME_TAKEN`.
 */
export async function postWithNameRetry<R extends object>(
  send: () => Promise<R>,
  log: Logger,
  sleep: Sleep = defaultSleep,
  signal?: AbortSignal
): Promise<R> {
  for (;;) {
    throwIfAborted(signal);
    const r = await send();
    const p = r as { code?: unknown; retry_after_ms?: unknown };
    if (p.code !== NAME_PENDING) return r;
    const ms = typeof p.retry_after_ms === "number" && p.retry_after_ms > 0 ? p.retry_after_ms : NAME_PENDING_RETRY_MS;
    log(`Name is held by another peer: retrying in ${ms} ms`);
    await abortableSleep(sleep, ms, signal);
  }
}

/** The NAME_PENDING wait was stopped (connect's signal / close()). */
export const ABORTED = "ABORTED";

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new CodedError(`${ABORTED}: name wait stopped`, ABORTED);
}

function abortableSleep(sleep: Sleep, ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms);
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new CodedError(`${ABORTED}: name wait stopped`, ABORTED));
    signal.addEventListener("abort", onAbort, { once: true });
    sleep(ms, signal).then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      }
    );
  });
}

export async function registerPeer(
  broker: Pick<BrokerClient, "post">,
  peer: PeerState,
  log: Logger,
  protocols?: ProtocolDecl[],
  sleep?: Sleep,
  signal?: AbortSignal
): Promise<void> {
  const body = {
    pid: peer.pid ?? process.pid,
    hostname: peer.hostname,
    cwd: peer.cwd,
    git_root: peer.gitRoot,
    tty: peer.tty,
    summary: peer.summary,
    name: peer.name,
    ...(protocols === undefined ? {} : { protocols }),
  };
  const reg = await postWithNameRetry(() => broker.post("/register", body), log, sleep, signal);
  if (!("id" in reg)) {
    const text = brokerErrorText(reg);
    throw new CodedError(reg.code ? text : `REGISTER_FAILED: ${text}`, reg.code ?? "REGISTER_FAILED");
  }
  peer.id = reg.id;
  log(`Registered as peer ${peer.id}`);
}
