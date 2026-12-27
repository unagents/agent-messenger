/**
 * Form 120 (1): several names in one process. Several AgentMessengers of this process connect to a real broker under
 * their own names; with `instanceId` all of them stay registered (list_peers, delivery by name, across heartbeats),
 * without it the later registration replaces the earlier one (same pid and hostname), as before.
 * Brokers: this repo's broker, and the published 0.13.1 when `AM_TEST_BROKER_0131_BIN` points at its dist/main.mjs.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AgentMessenger } from "../../core/src/index.js";
import { BROKER_BIN, baseEnv, sleep } from "./helpers.js";

const TOKEN = "multi-name-token";
const HEARTBEAT_MS = 200;
const bins: [string, string][] = [["repo broker", BROKER_BIN]];
if (process.env.AM_TEST_BROKER_0131_BIN) bins.push(["published broker 0.13.1", process.env.AM_TEST_BROKER_0131_BIN]);

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "am-multi-name-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function startBin(bin: string, state: string): Promise<{ proc: ChildProcess; port: number }> {
  const env = {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_PORT: "0",
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_STATE: join(dir, state),
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
    CONSOLA_LEVEL: "3",
  };
  const proc = spawn(process.execPath, [bin], { env, stdio: ["ignore", "ignore", "pipe"] });
  const port = await new Promise<number | null>((resolve) => {
    let buf = "";
    const timer = setTimeout(() => resolve(null), 10_000);
    proc.stderr!.on("data", (d: Buffer) => {
      buf += d.toString();
      const m = /listening on [^\s]*:(\d+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
  if (port === null) {
    proc.kill();
    throw new Error(`broker did not start: ${bin}`);
  }
  return { proc, port };
}

async function stop(p: ChildProcess): Promise<void> {
  if (p.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    p.once("exit", () => resolve());
    p.kill("SIGTERM");
  });
}

function messenger(port: number, name: string, instanceId?: number): AgentMessenger {
  const env = {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_HOST: "127.0.0.1",
    AGENT_MESSENGER_PORT: String(port),
    AGENT_MESSENGER_TOKEN: TOKEN,
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
    AGENT_MESSENGER_HEARTBEAT_MS: String(HEARTBEAT_MS),
  };
  return new AgentMessenger({ env, log: () => {}, name, ...(instanceId === undefined ? {} : { instanceId }) });
}

async function raw<T = any>(port: number, path: string, body: unknown): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return (await r.json()) as T;
}

const NAMES = ["mn-a", "mn-b", "mn-c", "mn-d"];

for (const [label, bin] of bins) {
  describe(`form 120 (1) several names in one process: ${label}`, () => {
    let broker: { proc: ChildProcess; port: number };
    const open: AgentMessenger[] = [];
    afterEach(async () => {
      for (const m of open.splice(0)) await m.close().catch(() => {});
      if (broker) await stop(broker.proc);
    });

    it("with instanceId: all names stay registered across heartbeats and each receives its own message by name", async () => {
      broker = await startBin(bin, `state-on-${label.length}.json`);
      for (const [i, name] of NAMES.entries()) {
        const m = messenger(broker.port, name, i + 1);
        open.push(m);
        await m.connect();
      }
      await sleep(HEARTBEAT_MS * 6); // several heartbeat rounds: no registration replaces another
      // list_peers (the caller itself is not listed): each sees the other names
      for (const [i, m] of open.entries()) {
        const seen = (await m.list_peers()).map((p) => p.name).filter((n) => NAMES.includes(n));
        expect(seen.sort()).toEqual(NAMES.filter((_, j) => j !== i));
      }
      const mine = (await raw<{ name: string; pid: number; hostname: string }[]>(broker.port, "/list-peers", { scope: "all" })).filter((p) =>
        NAMES.includes(p.name)
      );
      expect(mine.map((p) => p.name).sort()).toEqual(NAMES);
      // the pid is an integer (readers take it as u32), pid % 10,000,000 is this process's pid, and each name has its own
      for (const p of mine) {
        expect(Number.isInteger(p.pid)).toBe(true);
        expect(p.pid).toBeLessThanOrEqual(4_294_967_295);
        expect(p.pid % 10_000_000).toBe(process.pid);
      }
      expect(new Set(mine.map((p) => p.pid)).size).toBe(NAMES.length);
      expect(mine.every((p) => p.hostname === mine[0]!.hostname)).toBe(true);
      // by name, from each to the next
      for (const [i, m] of open.entries()) {
        const r = await m.send_message({ to: NAMES[(i + 1) % NAMES.length]!, message: `hi ${NAMES[(i + 1) % NAMES.length]}` });
        expect(r.to_name).toBe(NAMES[(i + 1) % NAMES.length]);
      }
      for (const [i, m] of open.entries()) {
        let got: string[] = [];
        const end = Date.now() + 3000;
        while (Date.now() < end && got.length === 0) {
          got = (await m.check_messages()).messages.map((x) => x.text);
          if (got.length === 0) await sleep(50);
        }
        expect(got).toEqual([`hi ${NAMES[i]}`]);
      }
      await sleep(HEARTBEAT_MS * 4);
      const list = await raw<{ name: string }[]>(broker.port, "/list-peers", { scope: "all" });
      expect(list.filter((p) => NAMES.includes(p.name)).map((p) => p.name).sort()).toEqual(NAMES);
    }, 30_000);

    it("without instanceId (as before): a registration of the same process replaces the other one, so one name at a time", async () => {
      broker = await startBin(bin, `state-off-${label.length}.json`);
      const a = messenger(broker.port, "mn-x");
      open.push(a);
      await a.connect();
      const first = (await raw<{ name: string; pid: number }[]>(broker.port, "/list-peers", { scope: "all" })).find((p) => p.name === "mn-x");
      expect(first?.pid).toBe(process.pid);
      const b = messenger(broker.port, "mn-y");
      open.push(b);
      await b.connect();
      await sleep(HEARTBEAT_MS * 3);
      const names = (await raw<{ name: string }[]>(broker.port, "/list-peers", { scope: "all" })).map((p) => p.name);
      // the two keep replacing each other's registration (heartbeat → re-register): only one is there at a time
      expect(names.filter((n) => n === "mn-x" || n === "mn-y")).toHaveLength(1);
    }, 30_000);
  });
}
