#!/usr/bin/env node
// Usage: node scripts/e2e-peer-watch.mjs <repo root> <scratch dir> [--native]
//   (after npm run build)
//   --native: drive packages/client-<platform>-<arch>/bin/messenger-client instead of the node client (default: node)
// Exits 0 when every check passes, 1 otherwise (same PASS / FAIL counting as scripts/e2e-mcp.mjs).
// Peer watch e2e: temp broker on a free localhost port + stdio clients (pattern of scripts/e2e-mcp.mjs).
// Each client is confirmed first (kind=confirm event -> confirm_channel); peer down arrives as a channel event
// (notifications/claude/channel, meta kind=peer_down, peer_name, peer_id, reason).
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const ARGS = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const ROOT = ARGS[0];
const TMP = ARGS[1];
mkdirSync(TMP, { recursive: true });
const BROKER = join(ROOT, "packages/broker/dist/main.mjs");
const NATIVE = process.argv.includes("--native");
const CLIENT = NATIVE ? join(ROOT, "packages", `client-${process.platform}-${process.arch}`, "bin", "messenger-client") : join(ROOT, "packages/client/dist/main.mjs");
const TOKEN = "e2etok" + process.pid;
const CHANNEL = "notifications/claude/channel";
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const baseEnv = () => { const e = { ...process.env }; for (const k of Object.keys(e)) if (k.startsWith("AGENT_MESSENGER_") || k.startsWith("CLAUDE_CODE_MESSAGING_")) delete e[k]; return e; };

class Mcp {
  constructor(label, env) {
    this.label = label; this.pending = new Map(); this.nextId = 1; this.buf = ""; this.stderr = ""; this.events = [];
    this.proc = spawn(NATIVE ? CLIENT : process.execPath, NATIVE ? [] : [CLIENT], { env, stdio: ["pipe", "pipe", "pipe"] });
    procs.push(this.proc);
    this.proc.stdout.setEncoding("utf8").on("data", (c) => {
      this.buf += c; let i;
      while ((i = this.buf.indexOf("\n")) !== -1) {
        const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        try {
          const m = JSON.parse(l);
          if (m.method === CHANNEL) { this.events.push({ ...m.params, at: Date.now() }); continue; }
          const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
        } catch {}
      }
    });
    this.proc.stderr.setEncoding("utf8").on("data", (d) => (this.stderr += d));
    this.exited = new Promise((r) => this.proc.on("exit", (c, s) => r(c ?? s)));
  }
  request(method, params, ms = 20000) {
    const id = this.nextId++;
    return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(`${this.label} ${method} timeout\n${this.stderr}`)), ms); this.pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } }); this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  }
  async init() { await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } }, 60000); this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"); }
  async tool(name, args = {}) { const r = await this.request("tools/call", { name, arguments: args }); return r.content.map((c) => c.text).join("\n"); }
  /** Wait for a channel event matching pred (checks events already received first). */
  async waitEvent(pred, ms = 10000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = this.events.find(pred); if (e) return e; await sleep(100); } return undefined; }
  async confirm() { const ev = await this.waitEvent((e) => e.meta?.kind === "confirm"); if (!ev) throw new Error(`${this.label}: no kind=confirm event\n${this.stderr}`); return this.tool("confirm_channel", { token: ev.meta.token }); }
}

const port = await freePort();
const benv = { ...baseEnv(), HOME: TMP, AGENT_MESSENGER_PORT: String(port), AGENT_MESSENGER_BIND: "127.0.0.1", AGENT_MESSENGER_TOKEN: TOKEN, AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_STATE: join(TMP, "broker.json"), AGENT_MESSENGER_BROKER_ID: "e2e-pw" };
const broker = spawn(process.execPath, [BROKER], { env: benv, stdio: ["ignore", "ignore", "pipe"] });
procs.push(broker);
// wait until the broker answers /health (a slow start must not send the client to a fallback broker)
for (let i = 0; ; i++) {
  try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {}
  if (i >= 300) throw new Error(`broker did not answer /health on ${port}`);
  await sleep(100);
}
let n = 0;
async function client(name) {
  n++;
  // HOME → TMP: the client's state dir (~/.agent-messenger) stays inside TMP; BROKER_CMD "false": never start a fallback broker
  const env = { ...baseEnv(), HOME: TMP, AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(port), AGENT_MESSENGER_TOKEN: TOKEN, AGENT_MESSENGER_CONFIG: join(TMP, "no-config.json"), AGENT_MESSENGER_CLIENT_STATE: join(TMP, `cs-${n}.json`), AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_BROKER_CMD: "false" };
  const c = new Mcp(name, env); await c.init();
  console.log(name, "confirm_channel:", await c.confirm());
  await sleep(800);
  console.log(name, "set_name:", (await c.tool("set_name", { name })).split("\n")[0]);
  return c;
}
const results = [];
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) results.push({ name, ok: true });
  else { failed++; results.push({ name, ok: false }); }
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const result = {};
const downs = (c, peer) => c.events.filter((e) => e.meta?.kind === "peer_down" && e.meta.peer_name === peer);
const isDown = (peer) => (e) => e.meta?.kind === "peer_down" && e.meta.peer_name === peer;
try {
  const A = await client("pwA");
  // a: watch then SIGKILL -> the /events socket closes -> peer down (disconnected) right away
  const B1 = await client("pwB1");
  console.log("a watch:", await A.tool("watch_peer", { to: "pwB1" }));
  B1.proc.kill("SIGKILL");
  const tKill = Date.now();
  const ea = await A.waitEvent(isDown("pwB1"), 10000);
  result.aSeconds = ea ? (ea.at - tKill) / 1000 : null;
  await sleep(1000);
  result.a = downs(A, "pwB1");
  console.log("a events:", JSON.stringify(result.a), "seconds:", result.aSeconds);
  check("a: SIGKILL gives one peer down (disconnected) within 5 s", result.a.length === 1 && result.a[0].meta.reason === "disconnected" && result.aSeconds !== null && result.aSeconds < 5, JSON.stringify({ a: result.a, s: result.aSeconds }));
  check("a: peer_down content and meta keys", !!ea && ea.content === "pwB1 が落ちた（待っていた返答は来ない）" && !!ea.meta.peer_id && Object.keys(ea.meta).every((k) => ["kind", "peer_name", "peer_id", "reason"].includes(k)), JSON.stringify(ea));
  // b: watch then normal exit (unregistered)
  const B2 = await client("pwB2");
  console.log("b watch:", await A.tool("watch_peer", { to: "pwB2" }));
  B2.proc.stdin.end(); await B2.exited;
  await A.waitEvent(isDown("pwB2"), 5000); await sleep(1000);
  result.b = downs(A, "pwB2");
  check("b: normal exit gives one peer down (unregistered)", result.b.length === 1 && result.b[0].meta.reason === "unregistered", JSON.stringify(result.b));
  // c: await_reply, reply, then exit
  const B3 = await client("pwB3");
  console.log("c send:", await A.tool("send_message", { to: "pwB3", message: "q", await_reply: true }));
  console.log("c reply:", await B3.tool("send_message", { to: "pwA", message: "answer" }));
  await sleep(1000); B3.proc.stdin.end(); await B3.exited;
  // d: watch, unwatch, then exit
  const B4 = await client("pwB4");
  console.log("d watch:", await A.tool("watch_peer", { to: "pwB4" }));
  console.log("d unwatch:", await A.tool("unwatch_peer", { to: "pwB4" }));
  B4.proc.stdin.end(); await B4.exited; await sleep(2000);
  check("c: a replied await_reply gives no peer down", downs(A, "pwB3").length === 0, JSON.stringify(downs(A, "pwB3")));
  check("d: unwatch gives no peer down", downs(A, "pwB4").length === 0, JSON.stringify(downs(A, "pwB4")));
  // e: send_message await_reply, then the receiver is SIGKILLed before replying -> peer down (disconnected) right away
  const B5 = await client("pwB5");
  console.log("e send:", await A.tool("send_message", { to: "pwB5", message: "q2", await_reply: true }));
  B5.proc.kill("SIGKILL");
  const tKill5 = Date.now();
  const ee = await A.waitEvent(isDown("pwB5"), 10000);
  result.eSeconds = ee ? (ee.at - tKill5) / 1000 : null;
  await sleep(1000);
  result.e = downs(A, "pwB5");
  check("e: connection lost while awaiting a reply gives one peer down (disconnected) within 5 s", result.e.length === 1 && result.e[0].meta.reason === "disconnected" && result.eSeconds !== null && result.eSeconds < 5, JSON.stringify({ e: result.e, s: result.eSeconds }));
  console.log("RESULT", JSON.stringify(result));
} catch (e) { failed++; console.log("FAIL ERROR", e.message); }
finally { for (const p of procs) { try { p.kill("SIGKILL"); } catch {} } }
const passed = results.filter((r) => r.ok).length;
console.log(`\n${failed === 0 ? "E2E OK" : "E2E FAILED"}: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
