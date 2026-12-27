/**
 * Issue #34 exit conditions with real processes (loopback, OS-assigned port, temp stateDir).
 * Clients import the built core package. The broker is a test double, not a deployed broker.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startRecordPaths } from "../src/broker-start.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const clientScript = join(here, "spawn-lock-client.mjs");
const brokerScript = join(here, "spawn-lock-fake-broker.mjs");

let dir = "";
const children: ChildProcess[] = [];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until(f: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await f()) return true;
    if (Date.now() > end) return false;
    await sleep(40);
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

function lines(path: string): string[] {
  try {
    return readFileSync(path, "utf8").split("\n").filter(Boolean);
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

function trackedPids(): number[] {
  const ids = new Set<number>();
  for (const c of children) if (c.pid) ids.add(c.pid);
  return [...ids];
}

function stop(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(pid, sig);
  } catch {
    // already gone
  }
}

afterEach(async () => {
  const spawned = dir ? lines(join(dir, "spawned.pid")).map(Number) : [];
  const mine = [...new Set([...trackedPids(), ...spawned])];
  for (const pid of mine) stop(pid, "SIGTERM");
  await until(() => mine.every(gone), 2500);
  for (const pid of mine) if (!gone(pid)) stop(pid, "SIGKILL");
  const cleared = await until(() => mine.every(gone), 2500);
  children.splice(0);
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
  expect(cleared).toBe(true);
  expect(mine.every(gone)).toBe(true);
});

function startClient(name: string, port: number, extra: Record<string, string> = {}): { child: ChildProcess; out: string } {
  const out = join(dir, `${name}.json`);
  const env = {
    ...process.env,
    AM_PORT: String(port),
    AM_STATE: join(dir, "state"),
    AM_OUT: out,
    AM_NAME: name,
    AM_BROKER_CMD: `${process.execPath} ${brokerScript}`,
    AM_SPAWN_LOG: join(dir, "spawned.pid"),
    AM_REGISTER_LOG: join(dir, "registers.txt"),
    AM_BROKER_ID: "fake-broker",
    ...extra,
  };
  const child = spawn(process.execPath, [clientScript], { env, stdio: "ignore" });
  children.push(child);
  return { child, out };
}

function readOut(path: string): { ok?: boolean; brokerId?: string; error?: string; name?: string } | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as { ok?: boolean; brokerId?: string; error?: string; name?: string };
  } catch {
    return null;
  }
}

describe("local broker start across processes (Issue #34)", () => {
  it("four processes start one broker and register with that same broker", async () => {
    dir = mkdtempSync(join(tmpdir(), "am-spawn-lock-"));
    const port = await freePort();
    const clients = ["c1", "c2", "c3", "c4"].map((name) => startClient(name, port));
    const done = await until(() => clients.every((c) => readOut(c.out)?.ok === true), 15000);
    const outs = clients.map((c) => readOut(c.out));
    expect(done, JSON.stringify(outs)).toBe(true);
    expect(lines(join(dir, "spawned.pid"))).toHaveLength(1);
    const ids = outs.map((o) => o?.brokerId);
    expect(new Set(ids)).toEqual(new Set(["fake-broker"]));
    expect(lines(join(dir, "registers.txt"))).toHaveLength(4);
  }, 20000);

  it("a parent killed after spawn but before health: the next client reclaims the lock and does not spawn a second broker", async () => {
    dir = mkdtempSync(join(tmpdir(), "am-spawn-kill-"));
    const port = await freePort();
    const gate = join(dir, "health-gate");
    const a = startClient("a", port, { AM_HEALTH_GATE: gate });
    const spawned = await until(() => lines(join(dir, "spawned.pid")).length === 1, 8000);
    expect(spawned).toBe(true);
    const lock = startRecordPaths(join(dir, "state"), String(port)).lockPath;
    const locked = await until(() => existsSync(lock), 2000);
    expect(locked).toBe(true);
    stop(a.child.pid as number, "SIGKILL");
    expect(await until(() => gone(a.child.pid as number), 2000)).toBe(true);
    const b = startClient("b", port, { AM_HEALTH_GATE: gate });
    const reclaimed = await until(() => {
      try {
        const info = JSON.parse(readFileSync(lock, "utf8")) as { pid?: number };
        return info.pid === b.child.pid;
      } catch {
        return false;
      }
    }, 8000);
    expect(reclaimed).toBe(true);
    writeFileSync(gate, "open\n");
    const done = await until(() => readOut(b.out)?.ok === true, 10000);
    expect(done, JSON.stringify(readOut(b.out))).toBe(true);
    expect(lines(join(dir, "spawned.pid"))).toHaveLength(1);
    expect(readOut(b.out)?.brokerId).toBe("fake-broker");
  }, 25000);

  it("lock and fail file names include the host token, so another host does not share them", () => {
    dir = mkdtempSync(join(tmpdir(), "am-spawn-name-"));
    const a = startRecordPaths(dir, "7901", "host-a");
    const b = startRecordPaths(dir, "7901", "host-b");
    expect(a.lockPath).not.toBe(b.lockPath);
    expect(a.failPath).not.toBe(b.failPath);
    expect(a.lockPath).toContain("broker-start-host-a-7901.lock");
    expect(a.failPath).toContain("broker-start-host-a-7901.fail");
    const unsafe = startRecordPaths(dir, "7901", "other/host name");
    expect(unsafe.lockPath.endsWith("broker-start-other_host_name-7901.lock")).toBe(true);
  });
});
