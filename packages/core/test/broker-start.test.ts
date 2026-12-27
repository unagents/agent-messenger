/**
 * Start of the local fallback broker (Issue #34): one spawn per host and port for sessions that start at the same
 * time, the start lock (owner check, take-over of a dead owner), health re-checks, the failure kinds and their bounds.
 * Loopback only; the "broker" is a small node script that answers /health, started as a real process.
 */
import { createServer as createNetServer } from "node:net";
import type { Server } from "node:net";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrokerClient } from "../src/broker.js";
import { startFileToken, startLocalBroker, startRecordPaths } from "../src/broker-start.js";
import type { BrokerStartTiming } from "../src/broker-start.js";

const SECRET = "s3cr3t-token-do-not-log";
let dir = "";
let stateDir = "";
let pidFile = "";
let script = "";
const servers: Server[] = [];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until(f: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await f()) return true;
    if (Date.now() > end) return false;
    await sleep(50);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

function pids(): number[] {
  try {
    return readFileSync(pidFile, "utf8").split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

function gone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

/** a pid that does not exist: a child that has already ended */
async function deadPid(): Promise<number> {
  const { spawn } = await import("node:child_process");
  const p = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = p.pid as number;
  await new Promise<void>((r) => p.once("exit", () => r()));
  return pid;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "am-broker-start-"));
  stateDir = join(dir, "state");
  pidFile = join(dir, "spawned.pid");
  script = join(dir, "fake-broker.mjs");
  // records every run, then answers /health on the given port; a busy port ends it with a failure
  writeFileSync(
    script,
    [
      `import { createServer } from "node:http";`,
      `import { appendFileSync } from "node:fs";`,
      `appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");`,
      `const port = Number(process.env.AGENT_MESSENGER_PORT);`,
      `const s = createServer((_req, res) => {`,
      `  res.setHeader("content-type", "application/json");`,
      `  res.end(JSON.stringify({ status: "ok", version: "test", id: "fake-" + process.pid, port, peers: 0, fallback: process.env.AGENT_MESSENGER_FALLBACK === "1", features: ["events"] }));`,
      `});`,
      `s.on("error", () => process.exit(1));`,
      `s.listen(port, "127.0.0.1");`,
      `process.on("SIGTERM", () => process.exit(0));`,
      ``,
    ].join("\n")
  );
});

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
  const all = pids();
  for (const pid of all) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
  await until(() => all.every(gone), 3000);
  rmSync(dir, { recursive: true, force: true });
});

const FAST: Partial<BrokerStartTiming> = { startWaitMs: 5000, exitSettleMs: 400, lockWaitMs: 6000 };

function make(port: number, over: { cmd?: string; timing?: Partial<BrokerStartTiming>; signal?: AbortSignal } = {}) {
  const url = `http://127.0.0.1:${port}`;
  const b = createBrokerClient(SECRET);
  b.setUrl(url);
  const logs: string[] = [];
  const run = () =>
    startLocalBroker({
      url,
      brokerCmd: over.cmd ?? `${process.execPath} ${script}`,
      stateDir,
      env: { ...process.env, AGENT_MESSENGER_TOKEN: SECRET },
      health: () => b.health(),
      log: (l) => logs.push(l),
      signal: over.signal,
      aborted: () => new Error("aborted-in-test"),
      timing: { ...FAST, ...over.timing },
    });
  const paths = startRecordPaths(stateDir, String(port));
  return { url, b, logs, run, lock: paths.lockPath, fail: paths.failPath };
}

const caught = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { code?: string; reason?: string; message: string });

describe("local broker start (Issue #34)", () => {
  it("sessions that start at the same time run the command once and all get the same broker", async () => {
    const port = await freePort();
    const sessions = Array.from({ length: 6 }, () => make(port));
    const results = await Promise.all(sessions.map((s) => s.run()));
    expect(pids()).toHaveLength(1);
    expect(results.filter((r) => r.started)).toHaveLength(1);
    const ids = await Promise.all(sessions.map(async (s) => (await s.b.health())?.id));
    expect(new Set(ids)).toEqual(new Set([`fake-${pids()[0]}`]));
    expect(sessions.flatMap((s) => s.logs).filter((l) => l === "Starting local broker daemon...")).toHaveLength(1);
    expect(existsSync(sessions[0].lock)).toBe(false); // released
  }, 20000);

  it("a broker that already answers is used: no spawn", async () => {
    const port = await freePort();
    await make(port).run();
    const again = make(port);
    expect(await again.run()).toEqual({ started: false });
    expect(again.logs).toEqual(["Broker already running"]);
    expect(pids()).toHaveLength(1);
  }, 20000);

  it("after the broker stopped, the same call starts it again", async () => {
    const port = await freePort();
    const s = make(port);
    expect(await s.run()).toEqual({ started: true });
    process.kill(pids()[0], "SIGTERM");
    expect(await until(async () => (await s.b.health()) === null, 3000)).toBe(true);
    expect(await s.run()).toEqual({ started: true });
    expect(pids()).toHaveLength(2);
    expect((await s.b.health())?.id).toBe(`fake-${pids()[1]}`);
  }, 20000);

  it("a lock left by a session that ended (pid gone) is taken over", async () => {
    const port = await freePort();
    const s = make(port);
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(s.lock, JSON.stringify({ pid: await deadPid(), host: hostname(), at: Date.now(), nonce: "left-behind" }));
    const t0 = Date.now();
    expect(await s.run()).toEqual({ started: true });
    expect(Date.now() - t0).toBeLessThan(4000); // not the lock wait
    expect(pids()).toHaveLength(1);
    expect(readdirSync(stateDir).filter((f) => f.includes(".stale"))).toEqual([]);
  }, 20000);

  it("a session that ended after its spawn: the lock is taken over and the running broker is used, no second spawn", async () => {
    const port = await freePort();
    const first = make(port);
    await first.run();
    writeFileSync(first.lock, JSON.stringify({ pid: await deadPid(), host: hostname(), at: Date.now(), nonce: "left-behind" }));
    const s = make(port);
    expect(await s.run()).toEqual({ started: false });
    expect(pids()).toHaveLength(1);
  }, 20000);

  it("a lock held by a live session and no broker: fails as lock_busy within the wait, no spawn, the lock stays", async () => {
    const port = await freePort();
    const s = make(port, { timing: { lockWaitMs: 600 } });
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stateDir, { recursive: true });
    const held = JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), nonce: "someone-else" });
    writeFileSync(s.lock, held);
    const t0 = Date.now();
    const err = await caught(s.run());
    expect(err).toMatchObject({ code: "BROKER_START_FAILED", reason: "lock_busy" });
    expect(Date.now() - t0).toBeLessThan(3500);
    expect(pids()).toEqual([]);
    expect(readFileSync(s.lock, "utf8")).toBe(held);
  }, 20000);

  it("a lock held by a live session whose broker comes up: the waiter uses it, no spawn", async () => {
    const port = await freePort();
    const s = make(port);
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(s.lock, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), nonce: "someone-else" }));
    const { spawn } = await import("node:child_process");
    const p = s.run();
    await sleep(300);
    const other = spawn(process.execPath, [script], { stdio: "ignore", env: { ...process.env, AGENT_MESSENGER_PORT: String(port) } });
    expect(await p).toEqual({ started: false });
    expect(pids()).toEqual([other.pid]);
    expect(s.logs).toEqual(["Broker started by another session"]);
  }, 20000);

  it("an old lock of a live pid is taken over once it is older than lockStaleMs", async () => {
    const port = await freePort();
    const s = make(port, { timing: { lockStaleMs: 1000 } });
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(s.lock, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now() - 5000, nonce: "old" }));
    expect(await s.run()).toEqual({ started: true });
    expect(pids()).toHaveLength(1);
  }, 20000);

  it("port taken by another program: port_in_use, that program is left alone, the next call does not spawn (backoff)", async () => {
    const port = await freePort();
    let hits = 0;
    const foreign = createNetServer((sock) => {
      sock.on("error", () => {});
      sock.on("data", () => {
        hits++;
        sock.end("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello");
      });
    });
    await new Promise<void>((r) => foreign.listen(port, "127.0.0.1", () => r()));
    servers.push(foreign);
    const s = make(port);
    const t0 = Date.now();
    const err = await caught(s.run());
    expect(err).toMatchObject({ code: "BROKER_START_FAILED", reason: "port_in_use" });
    expect(Date.now() - t0).toBeLessThan(5000); // the command ended at once: not the full start wait
    expect(pids()).toHaveLength(1);
    expect(foreign.listening).toBe(true);
    expect(hits).toBeGreaterThan(0);
    const err2 = await caught(s.run());
    expect(err2).toMatchObject({ code: "BROKER_START_FAILED", reason: "backoff" });
    expect(pids()).toHaveLength(1);
    expect(existsSync(s.lock)).toBe(false);
  }, 20000);

  it("a JSON answer that is not a broker health does not count as a broker", async () => {
    const port = await freePort();
    const body = JSON.stringify({ hello: "world" });
    const foreign = createNetServer((sock) => {
      sock.on("error", () => {});
      sock.on("data", () => sock.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`));
    });
    await new Promise<void>((r) => foreign.listen(port, "127.0.0.1", () => r()));
    servers.push(foreign);
    const err = await caught(make(port).run());
    expect(err).toMatchObject({ code: "BROKER_START_FAILED", reason: "port_in_use" });
  }, 20000);

  it("a command that ends with a failure: exited, well before the start wait; the wait before the next spawn grows and is capped", async () => {
    const port = await freePort();
    const failing = join(dir, "failing.mjs");
    writeFileSync(failing, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\nprocess.exit(3);\n`);
    const s = make(port, { cmd: `${process.execPath} ${failing}`, timing: { backoffBaseMs: 100, backoffMaxMs: 250 } });
    const t0 = Date.now();
    const err = await caught(s.run());
    expect(err).toMatchObject({ code: "BROKER_START_FAILED", reason: "exited" });
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(pids()).toHaveLength(1);
    expect(await caught(s.run())).toMatchObject({ reason: "backoff" });
    expect(pids()).toHaveLength(1);
    const waits: number[] = [JSON.parse(readFileSync(s.fail, "utf8")).waitMs];
    for (let i = 0; i < 3; i++) {
      await sleep(waits[waits.length - 1] + 20);
      expect(await caught(s.run())).toMatchObject({ reason: "exited" });
      waits.push(JSON.parse(readFileSync(s.fail, "utf8")).waitMs);
    }
    expect(pids()).toHaveLength(4); // one spawn per allowed try, none in between
    expect(waits[0]).toBeGreaterThanOrEqual(100);
    expect(waits[0]).toBeLessThanOrEqual(125);
    expect(waits[1]).toBeGreaterThanOrEqual(200);
    for (const w of waits) expect(w).toBeLessThanOrEqual(250);
  }, 30000);

  it("a command that cannot be run: spawn_error, no crash", async () => {
    const port = await freePort();
    const s = make(port, { cmd: join(dir, "no-such-command") });
    expect(await caught(s.run())).toMatchObject({ code: "BROKER_START_FAILED", reason: "spawn_error" });
    expect(existsSync(s.lock)).toBe(false);
  }, 20000);

  it("a command that runs but never answers: timeout after the start wait, with the text of before", async () => {
    const port = await freePort();
    const idle = join(dir, "idle.mjs");
    writeFileSync(idle, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\nprocess.on("SIGTERM", () => process.exit(0));\nsetInterval(() => {}, 1000);\n`);
    const s = make(port, { cmd: `${process.execPath} ${idle}`, timing: { startWaitMs: 1000 } });
    const t0 = Date.now();
    const err = await caught(s.run());
    expect(err).toMatchObject({ code: "BROKER_START_FAILED", reason: "timeout" });
    expect(err?.message).toBe("BROKER_START_FAILED: Failed to start broker daemon after 1 seconds");
    expect(Date.now() - t0).toBeLessThan(4500);
    expect(pids()).toHaveLength(1);
    expect(gone(pids()[0])).toBe(false); // the command is not stopped by the client
  }, 20000);

  it("an aborted call never spawns and leaves no lock", async () => {
    const port = await freePort();
    const ac = new AbortController();
    ac.abort();
    const s = make(port, { signal: ac.signal });
    expect((await caught(s.run()))?.message).toBe("aborted-in-test");
    expect(pids()).toEqual([]);
    expect(existsSync(s.lock)).toBe(false);
  }, 20000);

  it("an abort during the wait for /health stops the wait and releases the lock", async () => {
    const port = await freePort();
    const idle = join(dir, "idle.mjs");
    writeFileSync(idle, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\nprocess.on("SIGTERM", () => process.exit(0));\nsetInterval(() => {}, 1000);\n`);
    const ac = new AbortController();
    const s = make(port, { cmd: `${process.execPath} ${idle}`, signal: ac.signal });
    const p = caught(s.run());
    await sleep(500);
    ac.abort();
    const t0 = Date.now();
    expect((await p)?.message).toBe("aborted-in-test");
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(existsSync(s.lock)).toBe(false);
  }, 20000);

  it("nothing of the environment (token) reaches the log, the lock or the failure record", async () => {
    const port = await freePort();
    const failing = join(dir, "failing.mjs");
    writeFileSync(failing, `process.exit(3);\n`);
    const s = make(port, { cmd: `${process.execPath} ${failing}` });
    const err = await caught(s.run());
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stateDir, { recursive: true });
    const held = make(port, { timing: { lockWaitMs: 300 } });
    writeFileSync(held.lock, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), nonce: "someone-else" }));
    const err2 = await caught(held.run());
    const text = [...s.logs, ...held.logs, err?.message, err2?.message, ...readdirSync(stateDir).map((f) => readFileSync(join(stateDir, f), "utf8"))].join("\n");
    expect(text).not.toContain(SECRET);
    const names = startRecordPaths(stateDir, String(port));
    expect(readdirSync(stateDir).sort()).toEqual([names.failPath.split("/").pop(), names.lockPath.split("/").pop(), "broker.log"].sort());
  }, 20000);
});

describe("local broker start: the start lock under a colliding host token and a replaced lock (#34 review medium 1, 2)", () => {
  /** startLocalBroker with a health function of the test (no broker ever answers unless the test says so) */
  function direct(port: number, health: (n: number, lock: string) => void, over: { cmd?: string; timing?: Partial<BrokerStartTiming> } = {}) {
    const paths = startRecordPaths(stateDir, String(port));
    const logs: string[] = [];
    let calls = 0;
    const run = () =>
      startLocalBroker({
        url: `http://127.0.0.1:${port}`,
        brokerCmd: over.cmd ?? `${process.execPath} ${script}`,
        stateDir,
        env: { ...process.env, AGENT_MESSENGER_TOKEN: SECRET },
        health: async () => {
          calls++;
          health(calls, paths.lockPath);
          return null;
        },
        log: (l) => logs.push(l),
        aborted: () => new Error("aborted-in-test"),
        timing: { ...FAST, ...over.timing },
      });
    return { run, logs, lock: paths.lockPath, fail: paths.failPath, calls: () => calls };
  }

  it("two host names with the same file-name token share one lock; a lock of the other host is not taken over by its pid: lock_busy within the wait, no spawn, then one spawn once it is older than lockStaleMs", async () => {
    // the collision itself: both names give the same token and the same lock path
    expect(startFileToken("mac one")).toBe(startFileToken("mac_one"));
    expect(startRecordPaths(stateDir, "7901", "mac one").lockPath).toBe(startRecordPaths(stateDir, "7901", "mac_one").lockPath);

    const port = await freePort();
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stateDir, { recursive: true });
    const s = make(port, { timing: { lockWaitMs: 600 } });
    // the lock file of this host's token, written by a session of another host name; its pid does not exist here
    const held = JSON.stringify({ pid: await deadPid(), host: "elsewhere.example", at: Date.now(), nonce: "other-host" });
    writeFileSync(s.lock, held);
    const t0 = Date.now();
    const err = await caught(s.run());
    expect(err).toMatchObject({ code: "BROKER_START_FAILED", reason: "lock_busy" });
    expect(Date.now() - t0).toBeLessThan(3500);
    expect(pids()).toEqual([]);
    expect(readFileSync(s.lock, "utf8")).toBe(held);

    // only its age frees it
    await sleep(Math.max(0, 900 - (Date.now() - t0)));
    const later = make(port, { timing: { lockStaleMs: 800 } });
    expect(await later.run()).toEqual({ started: true });
    expect(pids()).toHaveLength(1);
    expect(existsSync(later.lock)).toBe(false);
  }, 20000);

  it("the lock is replaced by another session after it was taken, before the spawn: lock_busy, no spawn, the other lock stays", async () => {
    const port = await freePort();
    const foreign = JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), nonce: "someone-else" });
    // the first health call is the one made with the lock held (the lock was free, so the lock loop asked nothing)
    const s = direct(port, (n, lock) => {
      if (n === 1) writeFileSync(lock, foreign);
    });
    const err = await caught(s.run());
    expect(err).toMatchObject({ code: "BROKER_START_FAILED", reason: "lock_busy" });
    expect(err?.message).toContain("taken over by another session");
    expect(s.calls()).toBe(1);
    expect(pids()).toEqual([]);
    expect(s.logs).toEqual([]);
    expect(readFileSync(s.lock, "utf8")).toBe(foreign); // release leaves a lock that is not ours
    expect(readdirSync(stateDir).filter((f) => f.includes(".release") || f.includes(".stale"))).toEqual([]);
  }, 20000);

  it("the lock is replaced by another session during the wait for /health: one spawn, the failure is bounded, release leaves the other lock", async () => {
    const port = await freePort();
    const idle = join(dir, "idle.mjs");
    writeFileSync(idle, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\nprocess.on("SIGTERM", () => process.exit(0));\nsetInterval(() => {}, 1000);\n`);
    const foreign = JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), nonce: "someone-else" });
    const s = direct(
      port,
      (n, lock) => {
        if (n === 2) writeFileSync(lock, foreign);
      },
      { cmd: `${process.execPath} ${idle}`, timing: { startWaitMs: 800 } }
    );
    const t0 = Date.now();
    const err = await caught(s.run());
    expect(err).toMatchObject({ code: "BROKER_START_FAILED", reason: "timeout" });
    expect(Date.now() - t0).toBeLessThan(4500);
    expect(await until(() => pids().length === 1, 2000)).toBe(true);
    expect(readFileSync(s.lock, "utf8")).toBe(foreign);
    expect(readdirSync(stateDir).filter((f) => f.includes(".release") || f.includes(".stale"))).toEqual([]);
  }, 20000);
});
