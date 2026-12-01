#!/usr/bin/env node
// Usage: node scripts/e2e-peer-watch.mjs <repo root> <scratch dir> [--skip-timeout] [--native]
//   (after npm run build; case a waits ~90 s for the heartbeat sweep, --skip-timeout leaves it out)
//   --native: drive packages/client-<platform>-<arch>/bin/messenger-client instead of the node client (default: node)
// Exits 0 when every check passes, 1 otherwise (same PASS / FAIL counting as scripts/e2e-mcp.mjs).
// Peer watch e2e: temp broker on a free localhost port + node stdio clients (pattern of scripts/e2e-mcp.mjs).
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const ARGS = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const SKIP_TIMEOUT = process.argv.includes("--skip-timeout");
const ROOT = ARGS[0];
const TMP = ARGS[1];
mkdirSync(TMP, { recursive: true });
const BROKER = join(ROOT, "packages/broker/dist/main.mjs");
const NATIVE = process.argv.includes("--native");
const CLIENT = NATIVE ? join(ROOT, "packages", `client-${process.platform}-${process.arch}`, "bin", "messenger-client") : join(ROOT, "packages/client/dist/main.mjs");
const TOKEN = "e2etok" + process.pid;
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const baseEnv = () => { const e = { ...process.env }; for (const k of Object.keys(e)) if (k.startsWith("AGENT_MESSENGER_") || k.startsWith("CLAUDE_CODE_MESSAGING_")) delete e[k]; return e; };

class Mcp {
  constructor(label, env) {
    this.label = label; this.pending = new Map(); this.nextId = 1; this.buf = ""; this.stderr = "";
    this.proc = spawn(NATIVE ? CLIENT : process.execPath, NATIVE ? [] : [CLIENT], { env, stdio: ["pipe", "pipe", "pipe"] });
    procs.push(this.proc);
    this.proc.stdout.setEncoding("utf8").on("data", (c) => { this.buf += c; let i; while ((i = this.buf.indexOf("\n")) !== -1) { const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); try { const m = JSON.parse(l); const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } } catch {} } });
    this.proc.stderr.setEncoding("utf8").on("data", (d) => (this.stderr += d));
    this.exited = new Promise((r) => this.proc.on("exit", (c, s) => r(c ?? s)));
  }
  request(method, params, ms = 20000) {
    const id = this.nextId++;
    return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(`${this.label} ${method} timeout\n${this.stderr}`)), ms); this.pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } }); this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  }
  async init() { await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } }, 60000); this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"); }
  async tool(name, args = {}) { const r = await this.request("tools/call", { name, arguments: args }); return r.content.map((c) => c.text).join("\n"); }
}

const port = await freePort();
const benv = { ...baseEnv(), AGENT_MESSENGER_PORT: String(port), AGENT_MESSENGER_BIND: "127.0.0.1", AGENT_MESSENGER_TOKEN: TOKEN, AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_STATE: join(TMP, "broker.json"), AGENT_MESSENGER_BROKER_ID: "e2e-pw" };
const broker = spawn(process.execPath, [BROKER], { env: benv, stdio: ["ignore", "ignore", "pipe"] });
procs.push(broker);
await sleep(1500);
let n = 0;
async function client(name) {
  n++;
  const env = { ...baseEnv(), AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(port), AGENT_MESSENGER_TOKEN: TOKEN, AGENT_MESSENGER_CONFIG: join(TMP, "no-config.json"), AGENT_MESSENGER_CLIENT_STATE: join(TMP, `cs-${n}.json`), AGENT_MESSENGER_DISCOVERY: "off" };
  const c = new Mcp(name, env); await c.init(); await sleep(800); console.log(name, "set_name:", (await c.tool("set_name", { name })).split("\n")[0]); return c;
}
const results = [];
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) results.push({ name, ok: true });
  else { failed++; results.push({ name, ok: false }); }
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
const result = {};
const pdLines = (t) => t.split("\n").filter((l) => l.includes("peer down"));
try {
  const A = await client("pwA");
  // a: watch then SIGKILL (timeout)
  const B1 = await client("pwB1");
  console.log("a watch:", await A.tool("watch_peer", { to: "pwB1" }));
  if (SKIP_TIMEOUT) { B1.proc.stdin.end(); await B1.exited; await sleep(2000); await A.tool("check_messages"); }
  else B1.proc.kill("SIGKILL");
  const tKill = Date.now();
  // b: watch then normal exit (unregistered)
  const B2 = await client("pwB2");
  console.log("b watch:", await A.tool("watch_peer", { to: "pwB2" }));
  B2.proc.stdin.end(); await B2.exited; await sleep(2000);
  let t = await A.tool("check_messages"); result.b = pdLines(t); console.log("b check:", t);
  check("b: normal exit gives one peer down (unregistered)", result.b.length === 1 && result.b[0].includes("pwB2") && result.b[0].includes("unregistered"), JSON.stringify(result.b));
  // c: await_reply, reply, then kill
  const B3 = await client("pwB3");
  console.log("c send:", await A.tool("send_message", { to: "pwB3", message: "q", await_reply: true }));
  console.log("c reply:", await B3.tool("send_message", { to: "pwA", message: "answer" }));
  await sleep(1000); B3.proc.stdin.end(); await B3.exited;
  // d: watch, unwatch, then exit
  const B4 = await client("pwB4");
  console.log("d watch:", await A.tool("watch_peer", { to: "pwB4" }));
  console.log("d unwatch:", await A.tool("unwatch_peer", { to: "pwB4" }));
  B4.proc.stdin.end(); await B4.exited; await sleep(2000);
  t = await A.tool("check_messages"); result.cd = pdLines(t); console.log("c+d check:", t);
  check("c: a replied await_reply gives no peer down", !result.cd.some((l) => l.includes("pwB3")), JSON.stringify(result.cd));
  check("d: unwatch gives no peer down", !result.cd.some((l) => l.includes("pwB4")), JSON.stringify(result.cd));
  // a: wait for the sweep (real time)
  if (SKIP_TIMEOUT) console.log("SKIP a: --skip-timeout");
  else {
    result.a = [];
    while (Date.now() - tKill < 150000) { await sleep(5000); t = await A.tool("check_messages"); const l = pdLines(t); if (l.length) { result.a = l; console.log("a check after", Math.round((Date.now() - tKill) / 1000), "s:", t); break; } }
    check("a: SIGKILL gives one peer down (timeout)", result.a.length === 1 && result.a[0].includes("pwB1") && result.a[0].includes("timeout"), JSON.stringify(result.a));
  }
  console.log("RESULT", JSON.stringify(result));
} catch (e) { failed++; console.log("FAIL ERROR", e.message); }
finally { for (const p of procs) { try { p.kill("SIGKILL"); } catch {} } }
const passed = results.filter((r) => r.ok).length;
console.log(`\n${failed === 0 ? "E2E OK" : "E2E FAILED"}: ${passed} passed, ${failed} failed${SKIP_TIMEOUT ? " (a skipped)" : ""}`);
process.exit(failed === 0 ? 0 : 1);
