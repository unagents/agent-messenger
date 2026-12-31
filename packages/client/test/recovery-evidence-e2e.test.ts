/**
 * Issue #37 (BR-G), closing condition 2, the parts the outage story (recovery-e2e.test.ts) does not show by itself:
 * - acknowledgements: every message is acknowledged once, by the registration it was delivered to (read from the
 *   /acknowledge-messages requests themselves, not only from "nothing is left unacknowledged")
 * - channel events: every notice with a kind arrives as `notifications/claude/channel`; a watched peer that goes
 *   away gives one peer_down notice
 * - a send whose outcome is unknown (the answer is cut, or held back until the client or the relay gives up):
 *   SEND_UNCONFIRMED, one /send-message request, no resend, read once by the receiver
 * - no misdelivery: a third peer and the sender never get the texts
 *
 * Two real stdio hosts and one real broker; a TCP relay in front of the broker (the scheme of
 * host-distinct-stdio.test.ts, Issue #36) records the requests and drops or holds chosen answers.
 * Isolation: 127.0.0.1 only, OS-picked ports, temp config / state files.
 */
import type { ChildProcess } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { baseEnv, listenFree, McpTestClient, peerNames, sleep, startBrokerPort } from "./helpers.js";
import type { JsonRpcNotification, ToolResult } from "./helpers.js";

/** written here on purpose (not imported from src): the method a Claude Code channel listens on */
const CHANNEL_METHOD = "notifications/claude/channel";
/** how long the relay keeps a held answer before it cuts the connection */
const HOLD_MS = 15_000;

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
 * that: a cleanup never waits for ever, and a process that could not be stopped is said so. Only this pid is signalled.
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

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no result within ${ms} ms`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const textOf = (r: ToolResult) => r.content.map((c) => c.text).join("\n");
const occurrences = (s: string, part: string) => s.split(part).length - 1;
const poster = (port: number) => (path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);

interface SeenRequest {
  path: string;
  body: string;
  at: number;
}
type AnswerRule = "drop" | "hold";

/**
 * A TCP relay to `target` that records every HTTP request (path and body). `onSend(part, rule)`: the answer to a
 * /send-message request whose body contains `part` never reaches the client ("drop": the connection is cut when the
 * answer comes; "hold": nothing is said for HOLD_MS, then the connection is cut). The request itself always reaches
 * the broker.
 */
async function relay(target: number) {
  const requests: SeenRequest[] = [];
  const rules = new Map<string, AnswerRule>();
  const held: { part: string; heldMs: number; closedBy: "client" | "relay" }[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const socks = new Set<Socket>();
  let dropped = 0;
  const handler = (c: Socket) => {
    const u = connect(target, "127.0.0.1");
    socks.add(c);
    socks.add(u);
    let pending = ""; // latin1: one char per byte, so Content-Length counts chars
    let swallow: { part: string; rule: AnswerRule } | null = null;
    let holding: { since: number; timer: ReturnType<typeof setTimeout>; part: string } | null = null;
    const note = (path: string, raw: string) => {
      const body = Buffer.from(raw, "latin1").toString("utf8");
      requests.push({ path, body, at: Date.now() });
      if (path !== "/send-message") return;
      for (const [part, rule] of rules) if (body.includes(part)) swallow = { part, rule };
    };
    const parse = () => {
      for (;;) {
        const end = pending.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = pending.slice(0, end);
        const path = /^[A-Z]+ (\S+)/.exec(head)?.[1] ?? "";
        const len = /^content-length: *(\d+)/im.exec(head);
        if (!len) {
          // no length (chunked): what has come so far is taken as the body
          note(path, pending.slice(end + 4));
          pending = "";
          return;
        }
        const n = Number(len[1]);
        if (pending.length < end + 4 + n) return;
        note(path, pending.slice(end + 4, end + 4 + n));
        pending = pending.slice(end + 4 + n);
      }
    };
    c.on("error", () => {});
    u.on("error", () => {});
    c.on("data", (d) => {
      pending += d.toString("latin1");
      parse();
      u.write(d);
    });
    u.on("data", (d) => {
      if (!swallow) {
        c.write(d);
        return;
      }
      if (swallow.rule === "drop") {
        dropped++;
        c.destroy();
        u.destroy();
        return;
      }
      if (holding) return;
      const part = swallow.part;
      const since = Date.now();
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (!holding) return;
        holding = null;
        held.push({ part, heldMs: Date.now() - since, closedBy: "relay" });
        c.destroy();
        u.destroy();
      }, HOLD_MS);
      timers.add(timer);
      holding = { since, timer, part };
    });
    c.on("close", () => {
      socks.delete(c);
      if (holding) {
        clearTimeout(holding.timer);
        timers.delete(holding.timer);
        held.push({ part: holding.part, heldMs: Date.now() - holding.since, closedBy: "client" });
        holding = null;
      }
      u.destroy();
    });
    u.on("close", () => {
      socks.delete(u);
      // a held answer: the broker closing its side must not end the client's wait (the client or the hold timer does)
      if (!holding) c.destroy();
    });
  };
  const srv: Server = createServer(handler);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        for (const t of timers) clearTimeout(t);
        for (const x of socks) x.destroy();
        srv.close(() => r());
      })
  );
  return {
    port,
    requests: () => requests,
    onSend: (part: string, rule: AnswerRule) => void rules.set(part, rule),
    dropped: () => dropped,
    held: () => held,
  };
}

const metaOf = (n: JsonRpcNotification) => (n.params as { meta?: Record<string, unknown> } | undefined)?.meta;
const kindOf = (n: JsonRpcNotification) => metaOf(n)?.kind as string | undefined;
const ofKind = (c: McpTestClient, kind: string) => c.notifications.filter((n) => kindOf(n) === kind);

describe("acknowledgements, channel events and unknown-outcome sends at two stdio hosts (#37, closing condition 2)", () => {
  it("each message is acknowledged once by its receiver; notices use the channel method; a lost or held answer is SEND_UNCONFIRMED and never resent; peer_down arrives once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "am-recovery-evidence-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const common = {
      ...baseEnv(),
      HOME: dir,
      // the client state file is inside the test's own directory too: nothing of this test is written outside it
      AGENT_MESSENGER_CLIENT_STATE: join(dir, "client-state.json"),
      AGENT_MESSENGER_BIND: "127.0.0.1",
      AGENT_MESSENGER_DISCOVERY_PORT: String(await freeUdpPort()),
      AGENT_MESSENGER_DISCOVERY_ADDR: "127.0.0.1",
    };
    const stateFile = join(dir, "original.json");
    const broker = await startBrokerPort({ ...common, AGENT_MESSENGER_CONFIG: join(dir, "broker-config.json"), AGENT_MESSENGER_PORT: "0", AGENT_MESSENGER_STATE: stateFile, AGENT_MESSENGER_BROKER_ID: "original" }, (p) => cleanups.push(() => stop(p)));
    const r = await relay(broker.port);
    const post = poster(broker.port); // the test's own calls go straight to the broker: they are not in the relay's record
    const config = join(dir, "config.json");
    writeFileSync(config, JSON.stringify({ brokers: [`http://127.0.0.1:${r.port}`] }));
    const start = async (name: string) => {
      const c = new McpTestClient({
        ...common,
        AGENT_MESSENGER_CONFIG: config,
        AGENT_MESSENGER_STATE: join(dir, "local.json"),
        AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS: "300",
        AGENT_MESSENGER_GRACE_MS: "60000",
        AGENT_MESSENGER_NAME: name,
        AGENT_MESSENGER_PORT: String(await freeTcpPort()),
      });
      cleanups.push(() => c.close().then(() => undefined));
      expect(await c.waitFor(() => /Registered as peer/.test(c.stderrText()), 15000), `${name} registered`).toBe(true);
      await c.initialize();
      await c.confirm();
      return c;
    };
    const a = await start("ev-a");
    const b = await start("ev-b");
    // a third peer that nothing is sent to
    const ghost = (await post("/register", { pid: 99999, hostname: "ghost-host", cwd: "/", name: "ev-ghost" })).id as string;
    const hb = setInterval(() => void post("/heartbeat", { id: ghost }).catch(() => {}), 500);
    cleanups.push(() => clearInterval(hb));

    const report: Record<string, unknown> = { holdMs: HOLD_MS };
    try {
      const sees = (c: McpTestClient, name: string) => async () => {
        const l = await c.callTool("list_peers");
        return l.isError !== true && peerNames(textOf(l)).includes(name);
      };
      expect(await until(sees(a, "ev-b"), 15000), "ev-a lists ev-b").toBe(true);
      expect(await until(sees(b, "ev-a"), 15000), "ev-b lists ev-a").toBe(true);
      const listed = (await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string; id: string }[];
      const idOf = (name: string) => {
        const hit = listed.filter((p) => p.name === name);
        expect(hit.length, `one registration named ${name}`).toBe(1);
        return hit[0]!.id;
      };
      const idA = idOf("ev-a");
      const idB = idOf("ev-b");
      report.peerIds = { a: idA, b: idB, ghost };

      const sendsOf = (part: string) => r.requests().filter((q) => q.path === "/send-message" && q.body.includes(part));
      const acksOf = (messageId: string) =>
        r
          .requests()
          .filter((q) => q.path === "/acknowledge-messages")
          .map((q) => JSON.parse(q.body) as { id: string; message_ids?: unknown[] })
          .filter((q) => (q.message_ids ?? []).map(String).includes(messageId));
      const ackSummary: Record<string, unknown> = {};
      /** the message was acknowledged once, by the registration it was delivered to */
      const expectOneAck = async (what: string, messageId: string, receiverId: string) => {
        expect(await until(() => acksOf(messageId).length >= 1, 10000), `${what}: acknowledgement of #${messageId}`).toBe(true);
        await sleep(700);
        const acks = acksOf(messageId);
        ackSummary[what] = { messageId, acks: acks.length, by: acks.map((q) => q.id) };
        expect(acks.length, `${what}: acknowledgements of #${messageId}`).toBe(1);
        expect(acks[0]!.id, `${what}: acknowledged by the receiver's registration`).toBe(receiverId);
      };
      /** send pull a -> b under an answer rule (or none), then read it at b: returns the send result */
      const pullToB = async (text: string, rule?: AnswerRule) => {
        const unreadBefore = ofKind(b, "unread").length;
        if (rule) r.onSend(text, rule);
        const t0 = Date.now();
        const res = await within(a.callTool("send_message", { to: "ev-b", message: text, delivery: "pull" }), HOLD_MS + 45_000, `send ${text}`);
        const sendMs = Date.now() - t0;
        // the broker took the request whatever the caller was told: ev-b gets the unread notice
        expect(await until(() => ofKind(b, "unread").length > unreadBefore, 10000), `${text}: unread notice at ev-b`).toBe(true);
        const notice = ofKind(b, "unread").at(-1)!;
        expect(notice.method, `${text}: method of the unread notice`).toBe(CHANNEL_METHOD);
        const messageId = String(metaOf(notice)!.latest_id);
        expect(JSON.stringify(b.notifications).includes(text), `${text}: a pull text is not pushed`).toBe(false);
        const read = await b.callTool("check_messages");
        expect(read.isError, textOf(read)).not.toBe(true);
        expect(occurrences(textOf(read), text), `${text}: read once at ev-b`).toBe(1);
        await expectOneAck(text, messageId, idB);
        const again = await b.callTool("check_messages");
        expect(textOf(again).includes(text), `${text}: read again at ev-b`).toBe(false);
        return { res, sendMs, messageId };
      };

      // --- 1. an accepted pull: one request, one acknowledgement by ev-b
      const TEXT_OK = "ev-pull-accepted";
      const ok = await pullToB(TEXT_OK);
      expect(ok.res.isError, textOf(ok.res)).not.toBe(true);
      expect(sendsOf(TEXT_OK).length).toBe(1);

      // --- 2. a push b -> a: a kind=message notice on the channel method, acknowledged once by ev-a
      const TEXT_PUSH = "ev-push-b2a";
      const pushRes = await b.callTool("send_message", { to: "ev-a", message: TEXT_PUSH, delivery: "push" });
      expect(pushRes.isError, textOf(pushRes)).not.toBe(true);
      const pushedAtA = () => ofKind(a, "message").filter((n) => (n.params as { content?: string }).content === TEXT_PUSH);
      expect(await until(() => pushedAtA().length >= 1, 10000), "push notice at ev-a").toBe(true);
      expect(pushedAtA()[0]!.method).toBe(CHANNEL_METHOD);
      await expectOneAck(TEXT_PUSH, String(metaOf(pushedAtA()[0]!)!.message_id), idA);
      expect(pushedAtA().length, "push notice count at ev-a").toBe(1);

      // --- 3. the answer is cut: unknown outcome, said as such, not resent, delivered once
      const TEXT_DROP = "ev-lost-answer-cut";
      const cut = await pullToB(TEXT_DROP, "drop");
      expect(cut.res.isError, textOf(cut.res)).toBe(true);
      expect(textOf(cut.res)).toMatch(/^Failed to send: SEND_UNCONFIRMED: /);
      expect(textOf(cut.res)).toContain("it was not resent");
      expect(r.dropped()).toBe(1);

      // --- 4. the answer is held back (the client's own time limit, or the relay after HOLD_MS, ends the wait)
      const TEXT_HOLD = "ev-lost-answer-held";
      const heldSend = await pullToB(TEXT_HOLD, "hold");
      expect(heldSend.res.isError, textOf(heldSend.res)).toBe(true);
      expect(textOf(heldSend.res)).toMatch(/^Failed to send: SEND_UNCONFIRMED: /);
      expect(textOf(heldSend.res)).toContain("it was not resent");
      expect(await until(() => r.held().length === 1, HOLD_MS + 5000), "the held answer was given up").toBe(true);
      // really a wait that ran out, not a cut connection: the caller waited, and the relay kept the answer that long
      expect(heldSend.sendMs, `held send returned after ${heldSend.sendMs} ms: ${textOf(heldSend.res)}`).toBeGreaterThanOrEqual(4000);
      expect(r.held()[0]!.heldMs, `the relay held the answer: ${JSON.stringify(r.held()[0])}`).toBeGreaterThanOrEqual(4000);
      // the client's own time limit ended the wait: the client closed the connection, before the relay's HOLD_MS cut
      expect(r.held()[0]!.closedBy, `who ended the held answer: ${JSON.stringify(r.held()[0])}`).toBe("client");
      expect(r.held()[0]!.heldMs, "the held answer ended before the relay's own cut").toBeLessThan(HOLD_MS);
      expect(heldSend.sendMs, "the held send returned before the relay's own cut").toBeLessThan(HOLD_MS);
      expect(cut.sendMs, "the cut answer fails at once").toBeLessThan(4000);
      report.unknownOutcome = {
        cut: { sendMs: cut.sendMs, text: textOf(cut.res).slice(0, 240) },
        held: { sendMs: heldSend.sendMs, text: textOf(heldSend.res).slice(0, 240), relay: r.held()[0] },
      };

      // --- 5. the same session still sends, and nothing was sent behind the caller's back
      const TEXT_AFTER = "ev-pull-after";
      const after = await pullToB(TEXT_AFTER);
      expect(after.res.isError, textOf(after.res)).not.toBe(true);
      await sleep(2000);
      const sendCounts = Object.fromEntries([TEXT_OK, TEXT_PUSH, TEXT_DROP, TEXT_HOLD, TEXT_AFTER].map((t) => [t, sendsOf(t).length]));
      report.sendRequests = sendCounts;
      for (const [t, n] of Object.entries(sendCounts)) expect(n, `/send-message requests for ${t}`).toBe(1);
      const lateB = textOf(await b.callTool("check_messages"));
      for (const t of [TEXT_OK, TEXT_DROP, TEXT_HOLD, TEXT_AFTER]) expect(lateB.includes(t), `${t} delivered again to ev-b`).toBe(false);

      // --- 6. no misdelivery: the sender and the third peer got none of the pull texts; the push text reached ev-a only
      const atA = textOf(await a.callTool("check_messages")) + JSON.stringify(a.notifications);
      for (const t of [TEXT_OK, TEXT_DROP, TEXT_HOLD, TEXT_AFTER]) expect(atA.includes(t), `${t} shown to the sender`).toBe(false);
      expect(JSON.stringify(b.notifications).includes(TEXT_PUSH), "push text shown to its sender").toBe(false);
      // the third peer is a live registration at this moment (ev-a lists it): its empty inbox is not that of a peer the broker dropped
      expect(peerNames(textOf(await a.callTool("list_peers"))).includes("ev-ghost"), "the third peer is registered when its inbox is read").toBe(true);
      // and that live registration is the id whose inbox is read below, not another peer of the same name
      const liveNow = (await post("/list-peers", { scope: "all", cwd: "/", hostname: "ghost-host" })) as { name: string; id: string }[];
      expect(liveNow.filter((p) => p.name === "ev-ghost").map((p) => p.id), "the live registration named ev-ghost").toEqual([ghost]);
      const ghostInbox = (await post("/poll-messages", { id: ghost })).messages as { text: string }[];
      expect(ghostInbox.map((m) => m.text), "messages at the third peer").toEqual([]);
      // the poll shows undelivered messages only: what was delivered to that id and not acknowledged is asked for as well
      const ghostBuffered = (await post("/get-buffered-messages", { id: ghost })).messages as { text: string }[];
      expect(ghostBuffered.map((m) => m.text), "delivered but unacknowledged at the third peer").toEqual([]);
      // and the broker holds none of them any more (a state file written before the last send is not taken as proof)
      const lastSendAt = Math.max(...r.requests().filter((q) => q.path === "/send-message").map((q) => q.at));
      let leftInState: string[] | null = null;
      expect(
        await until(() => {
          try {
            if (statSync(stateFile).mtimeMs < lastSendAt) return false;
            const st = JSON.parse(readFileSync(stateFile, "utf8")) as { messages?: { text?: string }[]; held?: { message?: { text?: string } }[] };
            // a message kept for a name (`held`) is still at the broker: it counts as left too
            leftInState = [...(st.messages ?? []), ...(st.held ?? []).map((h) => h.message ?? {})].map((m) => String(m.text)).filter((t) => t.startsWith("ev-"));
            return leftInState.length === 0;
          } catch {
            return false;
          }
        }, 5000),
        `messages left at the broker: ${JSON.stringify(leftInState)}`
      ).toBe(true);
      for (const id of [idA, idB]) {
        const buffered = (await post("/get-buffered-messages", { id })).messages as unknown[];
        expect(buffered, `delivered but unacknowledged for ${id}`).toEqual([]);
      }
      report.acks = ackSummary;

      // --- 6b. control: the third peer does receive what is sent to it, by the same read that showed nothing above
      const TEXT_GHOST = "ev-control-to-third-peer";
      const toGhost = await a.callTool("send_message", { to: "ev-ghost", message: TEXT_GHOST, delivery: "pull" });
      expect(toGhost.isError, textOf(toGhost)).not.toBe(true);
      // a poll hands a message out once: what the polls return is collected until something arrived (at most 5 s)
      const ghostControl: string[] = [];
      await until(async () => {
        ghostControl.push(...((await post("/poll-messages", { id: ghost })).messages as { text: string }[]).map((m) => m.text));
        return ghostControl.length > 0;
      }, 5000);
      expect(ghostControl, "control message at the third peer").toEqual([TEXT_GHOST]);
      report.thirdPeerControl = { listed: true, emptyBefore: true, received: ghostControl.length };

      // --- 7. the watched peer goes away: one peer_down notice on the channel method
      const w = await a.callTool("watch_peer", { to: "ev-b" });
      expect(w.isError, textOf(w)).not.toBe(true);
      expect(ofKind(a, "peer_down").length).toBe(0);
      expect(await b.close()).toBe(0);
      expect(await until(() => ofKind(a, "peer_down").length >= 1, 15000), "peer_down notice at ev-a").toBe(true);
      await sleep(1500);
      const downs = ofKind(a, "peer_down");
      expect(downs.length, "peer_down notices").toBe(1);
      expect(downs[0]!.method).toBe(CHANNEL_METHOD);
      expect(metaOf(downs[0]!)).toMatchObject({ kind: "peer_down", peer_name: "ev-b", reason: "unregistered" });
      report.peerDown = downs[0];
      expect(a.proc.exitCode, "ev-a is still running").toBeNull();

      // --- 8. every notice with a kind came on the channel method, at both hosts
      const kinds: Record<string, Record<string, number>> = { a: {}, b: {} };
      const methods = new Set<string>();
      for (const [host, c] of [["a", a], ["b", b]] as const) {
        for (const n of c.notifications) {
          methods.add(n.method);
          const k = kindOf(n);
          if (k === undefined) continue;
          kinds[host]![k] = (kinds[host]![k] ?? 0) + 1;
          expect(n.method, `${host}: method of a kind=${k} notice`).toBe(CHANNEL_METHOD);
        }
      }
      // every acknowledgement counted again at the end of the run: none came after the 700 ms look above
      for (const [what, s] of Object.entries(ackSummary) as [string, { messageId: string }][]) {
        expect(acksOf(s.messageId).length, `${what}: acknowledgements of #${s.messageId} at the end`).toBe(1);
      }
      report.noticeKinds = kinds;
      report.noticeMethods = [...methods];
      expect(kinds.a!.message).toBe(1);
      expect(kinds.b!.unread).toBeGreaterThanOrEqual(4);
      report.result = "passed";
    } catch (e) {
      report.result = "failed";
      console.log(`RECOVERY_EVIDENCE_STDERR_A ${a.stderrText().slice(-2000)}`);
      console.log(`RECOVERY_EVIDENCE_STDERR_B ${b.stderrText().slice(-2000)}`);
      console.log(`RECOVERY_EVIDENCE_REQUESTS ${JSON.stringify(r.requests().filter((q) => q.path === "/send-message" || q.path === "/acknowledge-messages").slice(-20)).slice(0, 3000)}`);
      throw e;
    } finally {
      console.log(`RECOVERY_EVIDENCE_REPORT ${JSON.stringify(report)}`);
    }
  }, 180_000);
});
