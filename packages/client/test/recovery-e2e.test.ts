/**
 * Issue #37 (BR-G): one isolated run through the whole broker outage story with two stdio MCP hosts that are
 * never restarted: standing broker up -> short flap -> long outage (an alternate broker alive) -> every broker
 * down (local fallback started) -> standing broker back -> standing broker down again.
 * After every step: list / name / protocol / send both ways (push and pull) / check / channel notices, the
 * number of deliveries, and that a send which failed during an outage never arrives later.
 * Measured values (recovery times, fallback starts, registrations) are printed as RECOVERY_E2E_REPORT.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files (same scheme as reresolve.test.ts).
 */
import type { ChildProcess } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdirSync, mkdtempSync, readFileSync, statSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { baseEnv, BROKER_BIN, listenFree, McpTestClient, sleep, startBrokerPort } from "./helpers.js";
import type { ToolResult } from "./helpers.js";

const GRACE_MS = 6000;

async function freeTcpPort(): Promise<number> {
  const s = createServer();
  const port = await listenFree(s);
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

async function freeUdpPort(): Promise<number> {
  const s = createSocket("udp4");
  await new Promise<void>((r) => s.bind(0, "127.0.0.1", () => r()));
  const port = s.address().port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) {
    try {
      await cleanups.pop()!();
    } catch {
      // a failed cleanup must not keep the later ones (processes, temp directory) from running
    }
  }
});

const alive = (port: number) =>
  fetch(`http://127.0.0.1:${port}/health`).then(
    (r) => r.json() as Promise<{ fallback?: boolean; peers: number }>,
    () => null
  );

async function until(pred: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await sleep(100);
  }
  return pred();
}

function stop(p: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (p.exitCode !== null || p.signalCode !== null) return resolve();
    // SIGKILL when it is still there after 5 s: a cleanup never waits for ever
    const timer = setTimeout(() => p.kill("SIGKILL"), 5000);
    p.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    p.kill("SIGTERM");
  });
}

const textOf = (r: ToolResult) => r.content.map((c) => c.text).join("\n");
const count = (s: string, re: RegExp) => (s.match(new RegExp(re.source, "g")) ?? []).length;
const occurrences = (s: string, part: string) => s.split(part).length - 1;
const pidGone = (pid: string) => {
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch {
    return true;
  }
};

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "am-recovery-e2e-"));
  const config = join(dir, "config.json");
  const DISCOVERY = await freeUdpPort();
  const LOCAL = await freeTcpPort();
  const pidFile = join(dir, "fallback.pid");
  const wrapper = join(dir, "broker-wrapper.mjs");
  writeFileSync(
    wrapper,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");\nawait import(${JSON.stringify(BROKER_BIN)});\n`
  );
  const fallbackPids = (): string[] => {
    try {
      return readFileSync(pidFile, "utf8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  const common = {
    ...baseEnv(),
    HOME: dir,
    AGENT_MESSENGER_BIND: "127.0.0.1",
    AGENT_MESSENGER_DISCOVERY_PORT: String(DISCOVERY),
    AGENT_MESSENGER_DISCOVERY_ADDR: "127.0.0.1",
    AGENT_MESSENGER_CONFIG: config,
  };
  // both hosts stand on one machine: the same local fallback port, state file and broker command
  const clientEnv = (name: string) => ({
    ...common,
    AGENT_MESSENGER_PORT: String(LOCAL),
    AGENT_MESSENGER_STATE: join(dir, "local.json"),
    AGENT_MESSENGER_BROKER_ID: "local-fallback",
    AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300",
    AGENT_MESSENGER_GRACE_MS: String(GRACE_MS),
    AGENT_MESSENGER_FALLBACK_INTERVAL_MS: "300",
    AGENT_MESSENGER_BROKER_CMD: `${process.execPath} ${wrapper}`,
    AGENT_MESSENGER_NAME: name,
  });
  cleanups.push(async () => {
    const pids = fallbackPids();
    for (const pid of pids) {
      try {
        process.kill(Number(pid), "SIGTERM");
      } catch {
        // already gone
      }
    }
    if (!(await until(() => pids.every(pidGone), 5000))) {
      for (const pid of pids.filter((p) => !pidGone(p))) process.kill(Number(pid), "SIGKILL");
      await until(() => pids.every(pidGone), 2000);
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const originalEnv0 = { ...common, AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: join(dir, "original.json"), AGENT_MESSENGER_BROKER_ID: "original" };
  const first = await startBrokerPort(originalEnv0);
  cleanups.push(() => stop(first.proc));
  const ORIGINAL = first.port;
  const originalEnv = { ...originalEnv0, AGENT_MESSENGER_PORT: String(ORIGINAL) };
  // the alternate broker: its own state, no discovery socket (it is reached through the config file only)
  const alt = await startBrokerPort({ ...common, AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: join(dir, "alt.json"), AGENT_MESSENGER_BROKER_ID: "alt", AGENT_MESSENGER_DISCOVERY: "off" });
  cleanups.push(() => stop(alt.proc));
  const ALT = alt.port;
  writeFileSync(config, JSON.stringify({ brokers: [`http://127.0.0.1:${ORIGINAL}`, `http://127.0.0.1:${ALT}`] }));
  // a local protocol repo for set_protocol
  const proto = join(dir, "proto");
  mkdirSync(proto);
  writeFileSync(join(proto, "protocol.json"), JSON.stringify({ name: "rec-proto", version: "1.0.0", description: "recovery e2e", messages: { req: { type: "object" } } }));
  writeFileSync(join(proto, "PROTOCOL.md"), "# rec-proto\nspeak JSON");
  const stateFiles = { original: join(dir, "original.json"), alt: join(dir, "alt.json"), local: join(dir, "local.json") };
  return { original: first.proc, originalEnv, alt: alt.proc, clientEnv, ORIGINAL, ALT, LOCAL, proto, fallbackPids, stateFiles };
}

async function startClient(env: Record<string, string | undefined>) {
  const c = new McpTestClient(env);
  cleanups.push(() => c.close().then(() => undefined));
  expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000)).toBe(true);
  await c.initialize();
  await c.confirm();
  return c;
}

const kindOf = (n: { params: unknown }) => (n.params as { meta?: { kind?: string } } | undefined)?.meta?.kind;
const noticesWith = (c: McpTestClient, part: string) => c.notifications.filter((n) => JSON.stringify(n.params).includes(part)).length;
const noticesOfKind = (c: McpTestClient, kind: string) => c.notifications.filter((n) => kindOf(n) === kind).length;

describe("broker outage story, two stdio hosts, no host restart (#37)", () => {
  it("flap -> long outage (alternate alive) -> all brokers down (fallback) -> standing broker back -> down again", async () => {
    const s = await setup();
    const { ORIGINAL, ALT, LOCAL } = s;
    let original = s.original;
    const a = await startClient(s.clientEnv("rec-a"));
    const b = await startClient(s.clientEnv("rec-b"));
    const pidA = a.proc.pid;
    const pidB = b.proc.pid;
    const report: Record<string, unknown> = { graceMs: GRACE_MS, startedAt: new Date().toISOString(), steps: {} as Record<string, unknown> };
    const steps = report.steps as Record<string, unknown>;
    const lost: { step: string; text: string; error: string }[] = [];
    const checksA: string[] = [];
    const checksB: string[] = [];
    const check = async (c: McpTestClient) => {
      const r = await c.callTool("check_messages");
      const t = textOf(r);
      (c === a ? checksA : checksB).push(t);
      expect(r.isError, t).not.toBe(true);
      return t;
    };
    const onBroker = (port: number) => new RegExp(`broker=http://127\\.0\\.0\\.1:${port} `);

    // host log lines with their arrival time: when each retry, re-resolution, broker start and registration happened
    const t00 = Date.now();
    const timeline: { t: number; host: string; line: string }[] = [];
    const stepStarts: Record<string, number> = {};
    const MARK = /unreachable|reachable again|Re-resolving broker|Re-resolve failed|Starting local broker daemon|Registered as peer|broker=http|pin dropped|reconnecting/;
    for (const [host, c] of [["a", a], ["b", b]] as const) {
      c.proc.stderr!.on("data", (d: string) => {
        const t = Date.now();
        for (const line of String(d).split("\n")) if (MARK.test(line)) timeline.push({ t, host, line: line.slice(0, 160) });
      });
    }
    // the broker both hosts are on after each step, and what it still holds unacknowledged (acknowledged messages are dropped from the store)
    const stateOf: Record<string, string> = {
      "s0-up": s.stateFiles.original,
      "s1-flap": s.stateFiles.original,
      "s2-long": s.stateFiles.alt,
      "s3-all-down": s.stateFiles.local,
      "s4-back": s.stateFiles.original,
      "s5-down-again": s.stateFiles.local,
    };
    const unacked = (file: string): string[] | null => {
      try {
        const st = JSON.parse(readFileSync(file, "utf8")) as { messages?: { acknowledged?: number }[]; held?: { message?: unknown }[] };
        // a message moved to `held` (kept for a name) is not acknowledged either: it counts as left
        return [...(st.messages ?? []).filter((m) => m.acknowledged === 0), ...(st.held ?? [])].map((m) => JSON.stringify(m).slice(0, 240));
      } catch {
        return null;
      }
    };

    /** a send that must fail (no broker answers): recorded, and checked at the end never to have arrived */
    const sendLost = async (step: string) => {
      const text = `lost-${step}`;
      stepStarts[step] = Date.now();
      const r = await a.callTool("send_message", { to: "rec-b", message: text, delivery: "pull" });
      expect(r.isError, textOf(r)).toBe(true);
      lost.push({ step, text, error: textOf(r).slice(0, 200) });
    };

    /** list / name / protocol / send both ways / check / notices on whatever broker both hosts are on now */
    const round = async (step: string) => {
      const t0 = Date.now();
      const sees = (c: McpTestClient, name: string) => async () => {
        const r = await c.callTool("list_peers");
        return r.isError !== true && textOf(r).includes(`Name: ${name}`);
      };
      expect(await until(sees(a, "rec-b"), 30000), `${step}: rec-a lists rec-b`).toBe(true);
      expect(await until(sees(b, "rec-a"), 30000), `${step}: rec-b lists rec-a`).toBe(true);
      const listMs = Date.now() - t0;
      // one entry per name: no leftover registration of the other host
      expect(occurrences(textOf(await a.callTool("list_peers")), "Name: rec-b"), `${step}: one rec-b`).toBe(1);
      expect(occurrences(textOf(await b.callTool("list_peers")), "Name: rec-a"), `${step}: one rec-a`).toBe(1);

      // protocol declared by rec-a before the first outage is still served
      let lp = "";
      expect(
        await until(async () => {
          lp = textOf(await b.callTool("list_peers", { protocol: "rec-proto" }));
          return lp.includes("Name: rec-a") && lp.includes("Protocol: rec-proto@1.0.0");
        }, 15000),
        `${step}: protocol in list_peers: ${lp}`
      ).toBe(true);
      const gp = await b.callTool("get_protocol", { name: "rec-proto" });
      expect(textOf(gp), `${step}: get_protocol`).toContain("rec-proto@1.0.0");

      // push a -> b: shown in b's conversation, once
      const pushText = `push-${step}-a2b`;
      const sp = await a.callTool("send_message", { to: "rec-b", message: pushText, delivery: "push" });
      expect(sp.isError, `${step}: push send: ${textOf(sp)}`).not.toBe(true);
      expect(await until(() => noticesWith(b, pushText) >= 1, 10000), `${step}: push notice`).toBe(true);

      // pull b -> a: an unread notice, the text with check_messages, once
      const pullBA = `pull-${step}-b2a`;
      const unreadA = noticesOfKind(a, "unread");
      const s1 = await b.callTool("send_message", { to: "rec-a", message: pullBA, delivery: "pull" });
      expect(s1.isError, `${step}: pull send b2a: ${textOf(s1)}`).not.toBe(true);
      expect(await until(() => noticesOfKind(a, "unread") > unreadA, 10000), `${step}: unread notice at rec-a`).toBe(true);
      expect(noticesWith(a, pullBA), `${step}: pull text is not pushed`).toBe(0);
      expect(occurrences(await check(a), pullBA), `${step}: check at rec-a`).toBe(1);

      // pull a -> b
      const pullAB = `pull-${step}-a2b`;
      const unreadB = noticesOfKind(b, "unread");
      const s2 = await a.callTool("send_message", { to: "rec-b", message: pullAB, delivery: "pull" });
      expect(s2.isError, `${step}: pull send a2b: ${textOf(s2)}`).not.toBe(true);
      // every message of this round is in the broker's store from here on: only a state file written later counts below
      const queuedAt = Date.now();
      expect(await until(() => noticesOfKind(b, "unread") > unreadB, 10000), `${step}: unread notice at rec-b`).toBe(true);
      expect(occurrences(await check(b), pullAB), `${step}: check at rec-b`).toBe(1);

      // nothing is delivered twice
      await sleep(700);
      expect(noticesWith(b, pushText), `${step}: push notice count`).toBe(1);
      const againA = await check(a);
      const againB = await check(b);
      for (const t of [pushText, pullBA, pullAB]) {
        expect(againA.includes(t), `${step}: ${t} again at rec-a`).toBe(false);
        expect(againB.includes(t), `${step}: ${t} again at rec-b`).toBe(false);
      }
      // nothing went to the wrong host: a sender never got its own text, by check_messages or as a notice
      expect(checksA.join("\n").includes(pullAB), `${step}: ${pullAB} shown to its sender`).toBe(false);
      expect(checksA.join("\n").includes(pushText), `${step}: ${pushText} read by its sender`).toBe(false);
      expect(checksB.join("\n").includes(pullBA), `${step}: ${pullBA} shown to its sender`).toBe(false);
      expect(noticesWith(a, pushText) + noticesWith(a, pullAB), `${step}: rec-a's own texts in its notices`).toBe(0);
      expect(noticesWith(b, pullBA), `${step}: rec-b's own text in its notices`).toBe(0);
      // every message of this round was acknowledged on the live registration: the broker holds nothing unacknowledged
      // (the state file is written 200 ms after a change: a snapshot older than this round's last send is not taken as proof)
      let left: string[] | null = null;
      let writtenAt = 0;
      expect(
        await until(() => {
          try {
            writtenAt = statSync(stateOf[step]).mtimeMs;
          } catch {
            writtenAt = 0;
          }
          left = unacked(stateOf[step]);
          return writtenAt >= queuedAt && left !== null && left.length === 0;
        }, 5000),
        `${step}: unacknowledged left at the broker: ${JSON.stringify(left)} (state file written ${Math.round(writtenAt - queuedAt)} ms after the last send)`
      ).toBe(true);
      steps[step] = { ...(steps[step] as object | undefined), listMs, roundMs: Date.now() - t0, unackedAtBroker: 0, sendTexts: { push: textOf(sp).slice(0, 160), pull: textOf(s1).slice(0, 160) } };
    };

    try {
      // --- step 0: both hosts on the standing broker
      expect(a.stderrText()).toMatch(onBroker(ORIGINAL));
      expect(b.stderrText()).toMatch(onBroker(ORIGINAL));
      const set = await a.callTool("set_protocol", { repo: s.proto });
      expect(textOf(set)).toMatch(/^Protocol set: rec-proto@1\.0\.0 /);
      await round("s0-up");

      // --- step 1: a flap shorter than the grace period: same broker, no re-resolution, no local broker
      let t = Date.now();
      await stop(original);
      expect(await until(() => /unreachable/.test(a.stderrText()), 5000)).toBe(true);
      await sendLost("s1-flap");
      original = (await startBrokerPort(s.originalEnv)).proc;
      cleanups.push(() => stop(original));
      expect(await until(() => /reachable again/.test(a.stderrText()), 10000)).toBe(true);
      steps["s1-flap"] = { downToReachableMs: Date.now() - t };
      await round("s1-flap");
      for (const c of [a, b]) expect(c.stderrText()).not.toMatch(/Starting local broker daemon|Re-resolving/);
      expect(await alive(LOCAL)).toBeNull();

      // --- step 2: the standing broker stays down, the alternate is alive: both move there after the grace period
      t = Date.now();
      const s2orig = original;
      await stop(s2orig);
      await sendLost("s2-long");
      expect(await until(() => onBroker(ALT).test(a.stderrText()) && onBroker(ALT).test(b.stderrText()), GRACE_MS + 20000)).toBe(true);
      const movedMs = Date.now() - t;
      expect(movedMs).toBeGreaterThanOrEqual(GRACE_MS);
      steps["s2-long"] = { downToAlternateMs: movedMs };
      for (const c of [a, b]) expect(c.stderrText()).not.toMatch(/Starting local broker daemon/);
      expect(await alive(LOCAL)).toBeNull();
      await round("s2-long");
      expect(await alive(ALT)).toMatchObject({ peers: 2 });

      // --- step 3: the alternate stops too: one local fallback broker, both hosts on it
      t = Date.now();
      await stop(s.alt);
      await sendLost("s3-all-down");
      expect(await until(async () => (await alive(LOCAL))?.fallback === true, GRACE_MS + 30000)).toBe(true);
      expect(await until(() => onBroker(LOCAL).test(a.stderrText()) && onBroker(LOCAL).test(b.stderrText()), 20000)).toBe(true);
      const fallbackMs = Date.now() - t;
      expect(fallbackMs).toBeGreaterThanOrEqual(GRACE_MS);
      await round("s3-all-down");
      // the fallback does not multiply: at most one start per host, and one process is left of however many were spawned
      expect(s.fallbackPids().length, "fallback starts in step 3").toBeLessThanOrEqual(2);
      expect(await until(() => s.fallbackPids().filter((p) => !pidGone(p)).length === 1, 5000)).toBe(true);
      steps["s3-all-down"] = {
        ...(steps["s3-all-down"] as object),
        downToFallbackMs: fallbackMs,
        fallbackSpawned: s.fallbackPids().length,
        startLogLines: { a: count(a.stderrText(), /Starting local broker daemon/), b: count(b.stderrText(), /Starting local broker daemon/) },
      };
      // a message accepted by the fallback and not read yet: measured after the hand-over
      const held = "held-s3-a2b";
      const sh = await a.callTool("send_message", { to: "rec-b", message: held, delivery: "pull" });
      expect(sh.isError, textOf(sh)).not.toBe(true);

      // --- step 4: the standing broker is back: the fallback hands over and exits, both hosts return
      t = Date.now();
      original = (await startBrokerPort(s.originalEnv)).proc;
      cleanups.push(() => stop(original));
      expect(await until(async () => (await alive(LOCAL)) === null, 20000)).toBe(true);
      const back = new RegExp(`broker=http://127\\.0\\.0\\.1:${ORIGINAL} .*was http://127\\.0\\.0\\.1:${LOCAL}`);
      expect(await until(() => back.test(a.stderrText()) && back.test(b.stderrText()), 30000)).toBe(true);
      const backMs = Date.now() - t;
      expect(await until(() => s.fallbackPids().every(pidGone), 5000)).toBe(true);
      // what the exited fallback left in its state file (the next fallback loads it)
      try {
        const st = JSON.parse(readFileSync(s.clientEnv("x").AGENT_MESSENGER_STATE, "utf8")) as { messages?: Record<string, unknown>[]; held?: { name?: string; message?: Record<string, unknown> }[]; peers?: unknown[] };
        report.fallbackStateAfterS4 = {
          peers: Array.isArray(st.peers) ? st.peers.length : st.peers === undefined ? 0 : Object.keys(st.peers as object).length,
          messages: (st.messages ?? []).map((m) => JSON.stringify(m).slice(0, 300)),
          held: (st.held ?? []).map((h) => ({ name: h.name, message: JSON.stringify(h.message).slice(0, 300) })),
        };
      } catch (e) {
        report.fallbackStateAfterS4 = `unreadable: ${(e as Error).message}`;
      }
      const heldCheck = await check(b);
      expect(occurrences(heldCheck, held)).toBeLessThanOrEqual(1);
      steps["s4-back"] = { upToBackMs: backMs, heldRecovered: occurrences(heldCheck, held) };
      await round("s4-back");
      expect(await alive(ORIGINAL)).toMatchObject({ peers: 2 });

      // --- step 5: down again (the alternate is still down): a second fallback, both hosts on it
      t = Date.now();
      const spawnedBefore = s.fallbackPids().length;
      await stop(original);
      await sendLost("s5-down-again");
      expect(await until(async () => (await alive(LOCAL))?.fallback === true, GRACE_MS + 30000)).toBe(true);
      expect(await until(() => count(a.stderrText(), onBroker(LOCAL)) >= 2 && count(b.stderrText(), onBroker(LOCAL)) >= 2, 20000)).toBe(true);
      const fallback2Ms = Date.now() - t;
      // what the second fallback holds before anything is read on it (the state file is written 200 ms after a change)
      await sleep(600);
      try {
        const st = JSON.parse(readFileSync(s.clientEnv("x").AGENT_MESSENGER_STATE, "utf8")) as { messages?: Record<string, unknown>[]; held?: { name?: string; message?: Record<string, unknown> }[]; peers?: { id?: string; name?: string; pid?: number; registered_at?: string }[] };
        report.fallbackStateInS5 = {
          hostPids: { a: pidA, b: pidB },
          peers: (Array.isArray(st.peers) ? st.peers : []).map((p) => ({ id: p.id, name: p.name, pid: p.pid, registered_at: p.registered_at })),
          messages: (st.messages ?? []).map((m) => JSON.stringify(m).slice(0, 300)),
          held: (st.held ?? []).map((h) => ({ name: h.name, message: JSON.stringify(h.message).slice(0, 300) })),
        };
      } catch (e) {
        report.fallbackStateInS5 = `unreadable: ${(e as Error).message}`;
      }
      await round("s5-down-again");
      expect(await until(() => s.fallbackPids().filter((p) => !pidGone(p)).length === 1, 5000)).toBe(true);
      expect(s.fallbackPids().length - spawnedBefore, "fallback starts in step 5").toBeLessThanOrEqual(2);
      steps["s5-down-again"] = { ...(steps["s5-down-again"] as object), downToFallbackMs: fallback2Ms, fallbackSpawned: s.fallbackPids().length - spawnedBefore };

      // --- the whole run: the two hosts are the processes started at the top
      expect(a.proc.exitCode).toBeNull();
      expect(b.proc.exitCode).toBeNull();
      expect(a.proc.pid).toBe(pidA);
      expect(b.proc.pid).toBe(pidB);
      // no send that failed during an outage arrived later (no resend behind the caller's back)
      await sleep(1000);
      const lateA = await check(a);
      const lateB = await check(b);
      const everything = [...checksA, ...checksB, lateA, lateB, JSON.stringify(a.notifications), JSON.stringify(b.notifications)].join("\n");
      for (const l of lost) expect(everything.includes(l.text), `${l.text} was delivered`).toBe(false);
      // held message: read at most once over the whole run
      report.heldSeen = {
        checksB: [...checksB, lateB].map((t, i) => (t.includes(held) ? i : -1)).filter((i) => i >= 0),
        checksBTotal: checksB.length + 1,
        checksA: [...checksA, lateA].filter((t) => t.includes(held)).length,
        noticesB: occurrences(JSON.stringify(b.notifications), held),
        texts: [...checksB, lateB].filter((t) => t.includes(held)).map((t) => t.slice(0, 500)),
      };
      expect(occurrences(everything, held)).toBeLessThanOrEqual(1);
      // the message the fallback accepted before the hand-over was recovered: read by rec-b once, never shown to rec-a
      expect(occurrences([...checksB, lateB].join("\n"), held), "held message read by rec-b").toBe(1);
      expect([...checksA, lateA].join("\n").includes(held), "held message shown to rec-a").toBe(false);
      report.lost = lost;
      report.registrations = { a: count(a.stderrText(), /Registered as peer/), b: count(b.stderrText(), /Registered as peer/) };
      report.reResolutions = { a: count(a.stderrText(), /Re-resolving broker/), b: count(b.stderrText(), /Re-resolving broker/) };
      report.fallbackStartLogLines = { a: count(a.stderrText(), /Starting local broker daemon/), b: count(b.stderrText(), /Starting local broker daemon/) };
      report.fallbackSpawnedTotal = s.fallbackPids().length;
      report.result = "passed";
    } catch (e) {
      report.result = "failed";
      console.log(`RECOVERY_E2E_STDERR_A ${a.stderrText().slice(-2500)}`);
      console.log(`RECOVERY_E2E_STDERR_B ${b.stderrText().slice(-2500)}`);
      console.log(`RECOVERY_E2E_LAST_NOTICES_B ${JSON.stringify(b.notifications.slice(-4)).slice(0, 1500)}`);
      throw e;
    } finally {
      report.finishedAt = new Date().toISOString();
      report.stepStartsMs = Object.fromEntries(Object.entries(stepStarts).map(([k, v]) => [k, v - t00]));
      report.timeline = timeline.slice(0, 400).map((e) => `${e.t - t00} ${e.host} ${e.line}`);
      console.log(`RECOVERY_E2E_REPORT ${JSON.stringify(report)}`);
    }
  }, 300_000);
});
