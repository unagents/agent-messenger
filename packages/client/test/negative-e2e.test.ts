/**
 * Issue #37 (BR-G) end condition 3: negative cases with real processes. A case passes when the client does NOT
 * recover in a way it must not (no other broker taken, no local broker started) and the failure is bounded:
 * the process ends or keeps answering, and the broker command is not run again and again.
 *
 * Real processes: the stdio host (`dist/main.mjs` or AGENT_MESSENGER_CLIENT_BIN) and the broker
 * (`packages/broker/dist/main.mjs`). The stdio host always runs with autoStartBroker on, so the autoStartBroker=false
 * case uses the library client (core source) against a real broker process. A 403 is never answered by the broker
 * itself, so the 401 / 403 on /health cases use a small HTTP server of this file in its place.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, discovery off, temp HOME / config / state files. No token of a real
 * environment is used; the tokens below are test strings.
 */
import { execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createSocket } from "node:dgram";
import { loadConfig } from "../../core/src/config.js";
import { DISCOVERY_KEY, DISCOVERY_REPLY_VALUE } from "../../core/src/constants.js";
import { createMessengerClient } from "../../core/src/messenger.js";
import { baseEnv, BROKER_BIN, listenFree, McpTestClient, sleep, startBrokerPort } from "./helpers.js";
import type { ToolResult } from "./helpers.js";

const GRACE_MS = 1500;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  // a failed cleanup must not keep the later ones (processes, temp directory) from running; it is reported after all ran
  const failed: string[] = [];
  while (cleanups.length) {
    try {
      await cleanups.pop()!();
    } catch (e) {
      failed.push(String(e));
    }
  }
  if (failed.length) throw new Error(`cleanup failed: ${failed.join("; ")}`);
});

/** measured values of each case (Issue #37: record times and counts) */
const metrics: Record<string, unknown>[] = [];
afterAll(() => {
  console.log(`[negative-e2e metrics] ${JSON.stringify(metrics)}`);
});

async function freeTcpPort(): Promise<number> {
  const s = createServer();
  const port = await listenFree(s);
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

async function until(pred: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(100);
  }
  return pred();
}

/**
 * SIGTERM, then SIGKILL when the process is still there after 5 s, then an error when it is still there 5 s after
 * that: a stop never waits for ever, and a process that could not be stopped is said so. Only this pid is signalled.
 */
function stop(p: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const gone = () => p.exitCode !== null || p.signalCode !== null;
    if (gone()) return resolve();
    let kill: ReturnType<typeof setTimeout> | undefined;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const onExit = () => done();
    // every way out clears both timers and the listener: nothing is left behind, whichever comes first
    const done = (e?: Error) => {
      clearTimeout(kill);
      clearTimeout(giveUp);
      p.off("exit", onExit);
      if (e) reject(e);
      else resolve();
    };
    p.once("exit", onExit);
    kill = setTimeout(() => {
      try {
        p.kill("SIGKILL");
      } catch (e) {
        done(new Error(`process ${p.pid}: SIGKILL could not be sent: ${String(e)}`));
      }
    }, 5000);
    giveUp = setTimeout(() => (gone() ? done() : done(new Error(`process ${p.pid} is still running 5 s after SIGKILL`))), 10_000);
    try {
      p.kill("SIGTERM");
    } catch (e) {
      done(new Error(`process ${p.pid}: SIGTERM could not be sent: ${String(e)}`));
    }
  });
}

const textOf = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

/** peers registered at the broker on this port; null when nothing answers as a broker */
const peersAt = (port: number) =>
  fetch(`http://127.0.0.1:${port}/health`).then(
    async (r) => (r.ok ? ((await r.json()) as { peers?: number }).peers ?? null : null),
    () => null
  );

const pidGone = (pid: string) => {
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch {
    return true;
  }
};

function scene(tag: string) {
  const dir = mkdtempSync(join(tmpdir(), `am-neg-${tag}-`));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, "config.json");
  const common: Record<string, string | undefined> = {
    ...baseEnv(),
    HOME: dir,
    // the client state file is inside the test's own directory too: nothing of this test is written outside it
    AGENT_MESSENGER_CLIENT_STATE: join(dir, "client-state.json"),
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_DISCOVERY: "off",
    AGENT_MESSENGER_CONFIG: config,
  };
  return { dir, config, common };
}
type Scene = ReturnType<typeof scene>;

async function brokerAt(s: Scene, id: string, extra: Record<string, string> = {}) {
  const env0 = { ...s.common, ...extra, AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: join(s.dir, `${id}.json`), AGENT_MESSENGER_BROKER_ID: id };
  // the stop is registered when the broker is spawned, before the wait for its port
  const b = await startBrokerPort(env0, (p) => cleanups.push(() => stop(p)));
  return { proc: b.proc, port: b.port, env: { ...env0, AGENT_MESSENGER_PORT: String(b.port) } };
}

/**
 * The broker command the client is given: it records its pid (one line per run), then either ends with a failure
 * ("fail": a host where no broker can be started) or runs the real broker ("broker").
 */
function brokerCmd(s: Scene, mode: "fail" | "broker") {
  const pidFile = join(s.dir, "spawned.pid");
  const file = join(s.dir, "broker-wrapper.mjs");
  const stopFile = join(s.dir, "spawned.stop");
  // the wrapper ends by itself once the stop file exists (looked at before the broker is loaded and every 100 ms after):
  // the cleanup needs no signal for a fallback broker that still obeys
  const stopWatch = `import { existsSync } from "node:fs";\nconst stopNow = () => { if (existsSync(${JSON.stringify(stopFile)})) process.exit(0); };\nstopNow();\nsetInterval(stopNow, 100).unref();\n`;
  writeFileSync(
    file,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\n` +
      (mode === "fail" ? "process.exit(1);\n" : `${stopWatch}await import(${JSON.stringify(BROKER_BIN)});\n`)
  );
  const pids = (): string[] => {
    try {
      return readFileSync(pidFile, "utf8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  cleanups.push(async () => {
    // a recorded pid is signalled only while its command line still names this test's wrapper: a pid the OS has
    // given to another process since is left alone (checked right before each signal; the gap in between is not closed)
    const runsWrapper = (pid: string): boolean => {
      try {
        return execFileSync("ps", ["-ww", "-o", "command=", "-p", pid], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).includes(file);
      } catch (e) {
        // ps exits 1 when there is no such process; any other failure leaves open whether the pid is ours
        if ((e as { status?: number | null }).status !== 1) psFailed.add(pid);
        return false;
      }
    };
    const psFailed = new Set<string>();
    const ours = () => pids().filter((p) => !pidGone(p) && runsWrapper(p));
    const signal = (sig: NodeJS.Signals) => {
      for (const pid of ours()) {
        try {
          process.kill(Number(pid), sig);
        } catch {
          // not signalled (gone in between, or refused): what is still running is reported below
        }
      }
    };
    // first the stop file: a wrapper that still obeys ends by itself and no pid is signalled. The pid file is read again
    // on every look, so a wrapper started late is seen too (it finds the stop file before it loads the broker).
    writeFileSync(stopFile, "stop\n");
    if (!(await until(() => pids().every(pidGone), 3000))) signal("SIGTERM");
    let left: string[] = [];
    if (!(await until(() => ours().length === 0, 5000))) {
      signal("SIGKILL");
      await until(() => ours().length === 0, 5000);
      left = ours();
    }
    const problems: string[] = [];
    if (left.length) problems.push(`fallback broker ${left.join(", ")} is still running after SIGKILL and a 5 s wait`);
    // a recorded pid that is alive while ps could not show its command line was not signalled: it is not counted as stopped
    const unsure = Array.from(psFailed).filter((p) => !pidGone(p));
    if (unsure.length) problems.push(`recorded pid ${unsure.join(", ")} is alive but ps could not show its command line: not signalled, not known to be stopped`);
    if (problems.length) throw new Error(problems.join("; "));
  });
  return { cmd: `${process.execPath} ${file}`, pids };
}

function hostEnv(s: Scene, port: number, cmd: string, name: string, extra: Record<string, string> = {}) {
  return {
    ...s.common,
    AGENT_MESSENGER_PORT: String(port),
    AGENT_MESSENGER_STATE: join(s.dir, "local.json"),
    AGENT_MESSENGER_GRACE_MS: String(GRACE_MS),
    AGENT_MESSENGER_BROKER_CMD: cmd,
    AGENT_MESSENGER_NAME: name,
    ...extra,
  };
}

function host(env: Record<string, string | undefined>) {
  const c = new McpTestClient(env);
  cleanups.push(() => c.close().then(() => undefined));
  return c;
}

/** exit code and time of a host that is expected to end by itself; "timeout" = it is still running (a hang) */
async function exitWithin(c: McpTestClient, ms: number): Promise<{ code: number | null | "timeout"; ms: number }> {
  const t0 = Date.now();
  const code = await Promise.race([c.exited, sleep(ms).then(() => "timeout" as const)]);
  return { code, ms: Date.now() - t0 };
}

/** an HTTP server of this test that answers every request with one status */
async function answering(status: number, body: unknown): Promise<{ server: Server; port: number; hits: () => number }> {
  const text = JSON.stringify(body);
  let n = 0;
  const server = createHttpServer((_req, res) => {
    n++;
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
    res.end(text);
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
  });
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      })
  );
  return { server, port, hits: () => n };
}

describe("negative cases, real processes (#37 end condition 3)", () => {
  it("strict (default): the named broker stops; the host stays on it, another live broker is not taken, the failing broker command is not run without bound, and the same host works again when the broker is back", async () => {
    const s = scene("strict");
    const a = await brokerAt(s, "named");
    const b = await brokerAt(s, "other");
    writeFileSync(s.config, JSON.stringify({ brokers: [`http://127.0.0.1:${b.port}`] }));
    const w = brokerCmd(s, "fail");
    const c = host(hostEnv(s, a.port, w.cmd, "neg-strict", { AGENT_MESSENGER_HOST: "127.0.0.1" }));
    expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000)).toBe(true);
    await c.initialize();
    await c.confirm();
    const pid = c.proc.pid;
    expect(await peersAt(a.port)).toBe(1);
    expect(await peersAt(b.port)).toBe(0);

    const t0 = Date.now();
    await stop(a.proc);
    expect(await until(() => /unreachable/.test(c.stderrText()), 10000)).toBe(true);
    await sleep(GRACE_MS + 6500);
    const n1 = w.pids().length;
    await sleep(4000);
    const n2 = w.pids().length;
    const observedMs = Date.now() - t0;

    expect(c.proc.exitCode).toBeNull();
    expect(await peersAt(b.port)).toBe(0);
    expect(c.stderrText()).not.toContain(`broker=http://127.0.0.1:${b.port}`);
    const down = await c.callTool("list_peers");
    expect(down.isError).toBe(true);
    expect(textOf(down)).not.toMatch(/Found \d+ peer|No peers/);
    // bounded: the failing command is spaced out by the start backoff, and none of its runs is left behind
    expect(n2).toBeLessThanOrEqual(8);
    expect(await until(() => w.pids().every(pidGone), 3000)).toBe(true);

    const t1 = Date.now();
    const again = await startBrokerPort(a.env, (p) => cleanups.push(() => stop(p)));
    expect(await until(async () => (await peersAt(a.port)) === 1, 40000)).toBe(true);
    const recoveredMs = Date.now() - t1;
    expect(await until(async () => (await c.callTool("list_peers")).isError !== true, 10000)).toBe(true);
    expect(c.proc.pid).toBe(pid);
    expect(c.proc.exitCode).toBeNull();
    expect(await peersAt(b.port)).toBe(0);
    metrics.push({ case: "strict", observedMs, spawnsAtFirstCheck: n1, spawnsAtSecondCheck: n2, spawnsTotal: w.pids().length, recoveredMs });
  }, 120_000);

  it("control, preferred: in the same scene the host moves to the other live broker (so the strict case above is a real refusal)", async () => {
    const s = scene("preferred");
    const a = await brokerAt(s, "named");
    const b = await brokerAt(s, "other");
    writeFileSync(s.config, JSON.stringify({ brokers: [`http://127.0.0.1:${b.port}`] }));
    const w = brokerCmd(s, "fail");
    const c = host(hostEnv(s, a.port, w.cmd, "neg-preferred", { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_BROKER_POLICY: "preferred" }));
    expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000)).toBe(true);
    expect(await peersAt(a.port)).toBe(1);
    const t0 = Date.now();
    await stop(a.proc);
    expect(await until(async () => (await peersAt(b.port)) === 1, 30000)).toBe(true);
    metrics.push({ case: "preferred control", movedMs: Date.now() - t0, spawns: w.pids().length });
    expect(w.pids().length).toBe(0);
    expect(c.proc.exitCode).toBeNull();
  }, 90_000);

  for (const policy of ["strict", "preferred"] as const) {
    it(`another token (${policy}): the broker refuses the host; it ends, registers nowhere, takes no other broker and starts none`, async () => {
      const s = scene(`token-${policy}`);
      const a = await brokerAt(s, "tokened", { AGENT_MESSENGER_TOKEN: "neg-test-right-token" });
      const b = await brokerAt(s, "open");
      writeFileSync(s.config, JSON.stringify({ brokers: [`http://127.0.0.1:${b.port}`] }));
      const w = brokerCmd(s, "fail");
      const c = host(
        hostEnv(s, a.port, w.cmd, `neg-token-${policy}`, {
          AGENT_MESSENGER_HOST: "127.0.0.1",
          AGENT_MESSENGER_TOKEN: "neg-test-wrong-token",
          AGENT_MESSENGER_BROKER_POLICY: policy,
        })
      );
      const end = await exitWithin(c, 20000);
      metrics.push({ case: `token ${policy}`, exit: end.code, exitMs: end.ms, spawns: w.pids().length, stderrTail: c.stderrText().slice(-300) });
      expect(end.code).toBe(1);
      // the refusal is the real broker's 401 on /register. The error code label the host prints beside it is not
      // asserted here: its classification differs from the /health 401 / 403 path (recorded on Issue #37).
      expect(c.stderrText()).toMatch(/\(\/register\): 401 /);
      expect(c.stderrText()).not.toMatch(/Registered as peer/);
      expect(c.stderrText()).not.toContain("neg-test-wrong-token");
      expect(c.stderrText()).not.toContain("neg-test-right-token");
      expect(await peersAt(a.port)).toBe(0);
      expect(await peersAt(b.port)).toBe(0);
      expect(w.pids().length).toBe(0);
    }, 60_000);
  }

  for (const status of [401, 403] as const) {
    it(`preferred: the named address answers /health with ${status}; the host ends as UNAUTHORIZED, the other live broker is not taken, nothing is started`, async () => {
      const s = scene(`health-${status}`);
      const refusing = await answering(status, { error: status === 401 ? "unauthorized" : "forbidden" });
      const b = await brokerAt(s, "other");
      writeFileSync(s.config, JSON.stringify({ brokers: [`http://127.0.0.1:${b.port}`] }));
      const w = brokerCmd(s, "fail");
      const c = host(hostEnv(s, refusing.port, w.cmd, `neg-health-${status}`, { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_BROKER_POLICY: "preferred" }));
      const end = await exitWithin(c, 20000);
      metrics.push({ case: `health ${status}`, exit: end.code, exitMs: end.ms, spawns: w.pids().length, requests: refusing.hits(), stderrTail: c.stderrText().slice(-300) });
      expect(end.code).toBe(1);
      expect(c.stderrText()).toMatch(/UNAUTHORIZED/);
      expect(c.stderrText()).not.toMatch(/Registered as peer/);
      expect(await peersAt(b.port)).toBe(0);
      expect(w.pids().length).toBe(0);
      // the refusal came from this server: the host asked it at least once
      expect(refusing.hits()).toBeGreaterThanOrEqual(1);
      expect(refusing.server.listening).toBe(true);
    }, 60_000);
  }

  it("closed port at start: the named local address has no listener and no broker can be started; the host ends with BROKER_START_FAILED after one run of the command", async () => {
    const s = scene("closed");
    const port = await freeTcpPort();
    const w = brokerCmd(s, "fail");
    const c = host(hostEnv(s, port, w.cmd, "neg-closed", { AGENT_MESSENGER_HOST: "127.0.0.1" }));
    const end = await exitWithin(c, 30000);
    metrics.push({ case: "closed port", exit: end.code, exitMs: end.ms, spawns: w.pids().length, stderrTail: c.stderrText().slice(-300) });
    expect(end.code).toBe(1);
    expect(c.stderrText()).toMatch(/BROKER_START_FAILED/);
    expect(c.stderrText()).not.toMatch(/Registered as peer/);
    expect(w.pids().length).toBe(1);
    expect(await until(() => w.pids().every(pidGone), 3000)).toBe(true);
    expect(await peersAt(port)).toBeNull();
  }, 60_000);

  it("port conflict: the local port is held by another program; the host ends with port_in_use, that program stays, and no broker process is left", async () => {
    const s = scene("conflict");
    const foreign = await answering(200, { hello: "world" });
    const w = brokerCmd(s, "broker");
    const c = host(hostEnv(s, foreign.port, w.cmd, "neg-conflict"));
    const end = await exitWithin(c, 40000);
    metrics.push({ case: "port conflict", exit: end.code, exitMs: end.ms, spawns: w.pids().length, stderrTail: c.stderrText().slice(-300) });
    expect(end.code).toBe(1);
    expect(c.stderrText()).toMatch(/port_in_use|in use/);
    expect(c.stderrText()).not.toMatch(/Registered as peer/);
    expect(w.pids().length).toBeLessThanOrEqual(1);
    expect(await until(() => w.pids().every(pidGone), 5000)).toBe(true);
    expect(foreign.server.listening).toBe(true);
    expect(await peersAt(foreign.port)).toBeNull();
  }, 90_000);

  it("autoStartBroker=false (library client, real broker): no broker is started at connect or after the broker stops, and the same client registers again when the broker is back", async () => {
    const s = scene("noautostart");
    const w = brokerCmd(s, "broker");
    const cfgFor = (port: number) => {
      const base = loadConfig({
        AGENT_MESSENGER_DISCOVERY: "off",
        AGENT_MESSENGER_PORT: String(port),
        AGENT_MESSENGER_BROKER_CMD: w.cmd,
        AGENT_MESSENGER_GRACE_MS: String(GRACE_MS),
      });
      return { ...base, host: "", port, stateDir: join(s.dir, "state"), configFile: join(s.dir, "config.json"), clientFile: join(s.dir, "client.json"), discoveryEnabled: false };
    };

    // 1. nothing listens: connect fails, bounded, without a start
    const closed = await freeTcpPort();
    const logs1: string[] = [];
    const c1 = createMessengerClient({ config: cfgFor(closed), autoStartBroker: false, name: "neg-noauto-closed", log: (m) => logs1.push(m) });
    const t0 = Date.now();
    await expect(c1.connect()).rejects.toMatchObject({ code: "BROKER_UNREACHABLE" });
    const connectFailMs = Date.now() - t0;
    await c1.close().catch(() => {});
    expect(connectFailMs).toBeLessThan(10000);
    expect(w.pids().length).toBe(0);

    // 2. a real broker, then it stops and comes back
    const a = await brokerAt(s, "local");
    const logs2: string[] = [];
    const c2 = createMessengerClient({ config: cfgFor(a.port), autoStartBroker: false, name: "neg-noauto", log: (m) => logs2.push(m) });
    cleanups.push(() => c2.close().catch(() => {}));
    await c2.connect();
    expect(await peersAt(a.port)).toBe(1);
    await stop(a.proc);
    expect(await until(() => logs2.some((l) => /unreachable/.test(l)), 15000)).toBe(true);
    await sleep(GRACE_MS + 5000);
    expect(w.pids().length).toBe(0);
    expect(logs2.some((l) => l.startsWith("Starting local broker"))).toBe(false);
    expect(await peersAt(a.port)).toBeNull();
    const t1 = Date.now();
    const again = await startBrokerPort(a.env, (p) => cleanups.push(() => stop(p)));
    expect(await until(async () => (await peersAt(a.port)) === 1, 40000)).toBe(true);
    metrics.push({ case: "autoStartBroker=false", connectFailMs, spawns: w.pids().length, recoveredMs: Date.now() - t1 });
    expect(w.pids().length).toBe(0);
  }, 120_000);

  /** a UDP socket of this test that answers every discovery question with one broker port (explicit target, no broadcast) */
  async function responder(port: number, id: string): Promise<{ target: string; asked: () => number }> {
    let n = 0;
    const sock = createSocket({ type: "udp4" });
    sock.on("message", (_m, rinfo) => {
      n++;
      try {
        sock.send(JSON.stringify({ [DISCOVERY_KEY]: DISCOVERY_REPLY_VALUE, port, id }), rinfo.port, rinfo.address);
      } catch {
        // closed
      }
    });
    await new Promise<void>((r) => sock.bind(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise<void>((r) => sock.close(() => r())));
    return { target: `127.0.0.1:${sock.address().port}`, asked: () => n };
  }

  /** host env with discovery on, sent only to the given targets */
  function discoveringEnv(s: Scene, localPort: number, cmd: string, name: string, targets: string[]) {
    const env: Record<string, string | undefined> = hostEnv(s, localPort, cmd, name, {
      AGENT_MESSENGER_DISCOVERY_TARGETS: targets.join(","),
      AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300",
    });
    delete env.AGENT_MESSENGER_DISCOVERY;
    return env;
  }

  it("stale discovery, nothing else: the reply names a broker that stopped; it is skipped, the local start fails once, and the host ends (no hang, no retry loop)", async () => {
    const s = scene("stale");
    const dead = await freeTcpPort();
    const local = await freeTcpPort();
    const stale = await responder(dead, "stale");
    const w = brokerCmd(s, "fail");
    const c = host(discoveringEnv(s, local, w.cmd, "neg-stale", [stale.target]));
    const end = await exitWithin(c, 40000);
    metrics.push({ case: "stale discovery", exit: end.code, exitMs: end.ms, spawns: w.pids().length, asked: stale.asked(), stderrTail: c.stderrText().slice(-400) });
    expect(end.code).toBe(1);
    expect(stale.asked()).toBeGreaterThanOrEqual(1);
    expect(c.stderrText()).toMatch(new RegExp(`discovery: skipped http://127\\.0\\.0\\.1:${dead} .*did not answer`));
    expect(c.stderrText()).toMatch(/BROKER_START_FAILED/);
    expect(c.stderrText()).not.toMatch(/Registered as peer/);
    expect(w.pids().length).toBe(1);
    expect(await until(() => w.pids().every(pidGone), 3000)).toBe(true);
    expect(await peersAt(dead)).toBeNull();
    expect(await peersAt(local)).toBeNull();
  }, 90_000);

  it("stale discovery beside a live broker: the stopped one is skipped, the host registers at the live one, nothing is started", async () => {
    const s = scene("stale-live");
    const dead = await freeTcpPort();
    const local = await freeTcpPort();
    const b = await brokerAt(s, "live");
    const stale = await responder(dead, "stale");
    const live = await responder(b.port, "live");
    const w = brokerCmd(s, "fail");
    const t0 = Date.now();
    const c = host(discoveringEnv(s, local, w.cmd, "neg-stale-live", [stale.target, live.target]));
    expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 20000)).toBe(true);
    const registeredMs = Date.now() - t0;
    await c.initialize();
    await c.confirm();
    metrics.push({ case: "stale discovery + live", registeredMs, spawns: w.pids().length, askedStale: stale.asked(), askedLive: live.asked() });
    expect(await peersAt(b.port)).toBe(1);
    expect(c.stderrText()).toMatch(new RegExp(`discovery: skipped http://127\\.0\\.0\\.1:${dead} .*did not answer`));
    expect((await c.callTool("list_peers")).isError).not.toBe(true);
    expect(w.pids().length).toBe(0);
    expect(c.proc.exitCode).toBeNull();
    expect(await peersAt(local)).toBeNull();
  }, 90_000);
});
