#!/usr/bin/env node
/**
 * Checks the npm tarball of @unagents/messenger-core before publishing (design core-module form 102 (4)):
 *
 *   npm ci && npm run build -w packages/protocol && npm run build -w packages/core
 *   node scripts/core-release-check.mjs
 *
 * Steps (each prints PASS / FAIL):
 *   1. `npm pack` packages/core; the js and d.ts in the tarball import only `node:*` and their own files
 *      (no @unagents/* package, no workspace path), and package.json has no runtime dependencies.
 *   2. An empty project installs the tarball: node imports it (ESM), tsc (strict, NodeNext) type-checks a user file
 *      (with attach(new Server(...)) of the SDK, no cast) and emits a user file's declarations without TS2742.
 *   3. bun (npm-installed into the work dir, or $CORE_CHECK_BUN) imports it and `bun build --compile` takes it in.
 *   4. The published broker @unagents/messenger-broker@0.13.1 (from npm): two AgentMessenger of the tarball
 *      connect, register by name, see each other and send / receive a message.
 *      Also one process with two AgentMessenger (instanceId 1 and 2; design form 120 (1)): both stay in list_peers
 *      and each receives the other's message by name (node and the bun binary).
 *   5. The published broker 0.12.4: AgentMessenger.connect fails with BROKER_TOO_OLD (design 8.3).
 *   6. Discovery past an old broker (design form 120 (3)): the published brokers 0.10.0 and 0.13.1 both answer
 *      discovery on their own UDP port; the app's explicit discovery targets (AGENT_MESSENGER_DISCOVERY_TARGETS) are
 *      0.10.0 then 0.13.1, and AgentMessenger of the tarball (node and the bun binary) connects to 0.13.1. Naming
 *      0.10.0 (AGENT_MESSENGER_HOST + PORT) still fails with BROKER_TOO_OLD.
 *
 * Everything lives in .core-release-check/ (HOME, TMPDIR, npm cache unless $npm_config_cache, tarball, projects, bun,
 * brokers) and is removed at the end unless CORE_CHECK_KEEP=1. Port: CORE_CHECK_PORT (default 29911; far from 79xx).
 * Step 6 also uses PORT+1 (http of 0.10.0), PORT+2 / PORT+3 (udp discovery of 0.10.0 / 0.13.1) and PORT+4 (the
 * app's AGENT_MESSENGER_PORT, which nothing listens on; no 79xx and no 7902 is touched).
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const WORK = join(ROOT, ".core-release-check");
const HOME_DIR = join(WORK, "home");
const TMP = join(WORK, "tmp");
const CACHE = process.env.npm_config_cache || join(WORK, "npmcache");
const PORT = Number(process.env.CORE_CHECK_PORT ?? 29911);
const CORE_DIR = join(ROOT, "packages", "core");

/** Children spawned here (apps, brokers); killed on SIGINT / SIGTERM. */
const children = new Set();
let interrupted = false;
const track = (p) => {
  children.add(p);
  p.on("exit", () => children.delete(p));
  return p;
};
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, () => {
    interrupted = true;
    for (const p of children) p.kill("SIGKILL");
    try {
      if (!process.env.CORE_CHECK_KEEP) rmSync(WORK, { recursive: true, force: true });
    } catch (e) {
      console.log(`cleanup: ${e?.message ?? e}`);
    }
    console.log(`\nCORE RELEASE CHECK INTERRUPTED (${sig}): ${passed} passed, ${failed} failed`);
    process.exit(sig === "SIGINT" ? 130 : 143);
  });
}

let passed = 0;
let failed = 0;
const check = (name, ok, detail = "") => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  return ok;
};

function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("AGENT_MESSENGER_") || k.startsWith("CLAUDE_CODE_MESSAGING_")) delete env[k];
  return { ...env, HOME: HOME_DIR, TMPDIR: TMP, NO_COLOR: "1", npm_config_cache: CACHE, npm_config_update_notifier: "false", ...extra };
}

const run = (cmd, args, cwd, extra) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: baseEnv(extra) });
const npmInstall = (dir, specs) => {
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "package.json"))) writeFileSync(join(dir, "package.json"), '{"private":true,"type":"module"}\n');
  run("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund", ...specs], dir);
};
const errText = (e) => String(e?.stderr || e?.stdout || e?.message || e).trim().split("\n").slice(-8).join(" | ");

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Module specifiers of import / export ... from / import() in a js or d.ts file. */
function specifiers(src) {
  const out = new Set();
  for (const m of src.matchAll(/(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/g)) out.add(m[1]);
  for (const m of src.matchAll(/(?:^|[\s;])import\s*['"]([^'"]+)['"]/g)) out.add(m[1]);
  for (const m of src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) out.add(m[1]);
  for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) out.add(m[1]);
  for (const m of src.matchAll(/\/\/\/\s*<reference\s+(?:types|path)\s*=\s*['"]([^'"]+)['"]/g)) out.add(m[1].startsWith(".") ? m[1] : `reference:${m[1]}`);
  for (const m of src.matchAll(/declare\s+module\s+['"]([^'"]+)['"]/g)) out.add(`declare-module:${m[1]}`);
  return [...out];
}

// --- the user's code (the same in node, tsc and bun) ---
const USER_TS = `
import { AgentMessenger, BROKER_TOO_OLD, VERSION, type InboundMessage, type LinkStateEvent } from "@unagents/messenger-core";
import { TOOLS } from "@unagents/messenger-core/tools";
const m: AgentMessenger = new AgentMessenger({ name: "typed", autoStartBroker: false });
const s: LinkStateEvent = m.state();
const code: string = BROKER_TOO_OLD;
const names: string[] = TOOLS.map((t) => t.name);
const f = (x: InboundMessage): string => x.text;
console.log(VERSION, s.state, code, names.length, typeof f);
void m.close();
`;

// tsc only: the SDK's Server goes to attach() with no cast (M2 decision 1)
const USER_SDK_TS = `
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { AgentMessenger } from "@unagents/messenger-core";
const m = new AgentMessenger({ name: "sdk", autoStartBroker: false });
void m.attach(new Server({ name: "u", version: "0" }, { capabilities: {}, instructions: m.instructions() }));
`;

// tsc with declaration emit: the user's exported values whose types are inferred from the package name every type
// through a public entry (no TS2742; form 114 (8))
const USER_DECL_TS = `
import { AgentMessenger, CHANNEL_UNCONFIRMED, createMessengerClient, loadProtocol } from "@unagents/messenger-core";
import type { MessengerClientOptions } from "@unagents/messenger-core";
export const messenger = new AgentMessenger({ name: "decl", autoStartBroker: false, protocols: [{ protocol: "./defs" }] });
export const client = createMessengerClient({});
export const watch = () => client.watchPeer("x");
export const unwatch = () => client.unwatchPeer("x");
export const watchPeer = () => messenger.watch_peer({ to: "x" });
export const unwatchPeer = () => messenger.unwatch_peer({ to: "x" });
export const tools = messenger.tools;
export const state = () => messenger.state();
export const loaded = () => messenger.protocols();
export const load = () => loadProtocol({ protocol: "." });
export const setProtocol = () => messenger.set_protocol({ protocol: "./defs" });
// form 119 (3): Notifier and ToolRegistry (referenced by the public d.ts) are reachable from "."
export const registry = messenger.registry;
export const clientRegistry = () => client.registry;
export const notifierOf = (o: MessengerClientOptions) => o.notifier;
export const unconfirmed: typeof CHANNEL_UNCONFIRMED = CHANNEL_UNCONFIRMED;
`;

const APP = `
import { AgentMessenger, VERSION, loadProtocol } from "@unagents/messenger-core";
import { TOOLS } from "@unagents/messenger-core/tools";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [mode, name, peer] = process.argv.slice(2);
if (mode === "smoke") {
  console.log("SMOKE " + VERSION + " " + typeof AgentMessenger + " " + TOOLS.length);
  process.exit(0);
}
if (mode === "disco") {
  // form 120 (3): discovery (no AGENT_MESSENGER_HOST) skips an old broker; prints the broker it connected to
  const logs = [];
  const d = new AgentMessenger({ name, log: (l) => logs.push(String(l)) });
  let rc = 0;
  try {
    await d.connect();
    const b = await d.get_broker();
    console.log("DISCO " + JSON.stringify({ url: b.url, version: b.version, source: b.source, skipped: logs.filter((l) => l.includes("skipped old broker")) }));
  } catch (e) {
    console.log("ERROR " + (e && e.code ? e.code + " " : "") + (e && e.message ? e.message : String(e)));
    rc = 1;
  } finally {
    await d.close().catch(() => {});
  }
  process.exit(rc);
}
if (mode === "multi") {
  // form 120 (1): two AgentMessenger in one process (instanceId 1, 2) both stay registered and talk by name
  const a = new AgentMessenger({ name: name + "-1", instanceId: 1, log: () => {} });
  const b = new AgentMessenger({ name: name + "-2", instanceId: 2, log: () => {} });
  let rc = 0;
  try {
    await a.connect();
    await b.connect();
    const seen = async (m, other) => {
      let peers = [];
      for (let i = 0; i < 50 && !peers.some((p) => p.name === other); i++) {
        peers = await m.listPeers("all");
        if (!peers.some((p) => p.name === other)) await sleep(200);
      }
      return peers.some((p) => p.name === other);
    };
    const recv = async (m) => {
      let got = [];
      for (let i = 0; i < 50 && got.length === 0; i++) {
        got = await m.checkMessages();
        if (got.length === 0) await sleep(200);
      }
      return got.map((x) => x.text);
    };
    await a.send(name + "-2", "to 2");
    await b.send(name + "-1", "to 1");
    const got1 = await recv(a);
    const got2 = await recv(b);
    const both = (await seen(a, name + "-2")) && (await seen(b, name + "-1"));
    console.log("MULTI " + JSON.stringify({ both, got1, got2 }));
  } catch (e) {
    console.log("ERROR " + (e && e.code ? e.code + " " : "") + (e && e.message ? e.message : String(e)));
    rc = 1;
  } finally {
    await a.close().catch(() => {});
    await b.close().catch(() => {});
  }
  process.exit(rc);
}
if (mode === "load") {
  // 決25 の段 (3): read a definition through .protocol/protocol.json without a broker (a local dir of the project)
  const d = await loadProtocol({ protocol: "./" + name });
  console.log("LOADED " + JSON.stringify([d.name, d.version, d.ref, d.json.description, d.markdown]));
  process.exit(0);
}
const me = new AgentMessenger({ name, log: () => {} });
let code = 0;
try {
  await me.connect();
  console.log("CONNECTED " + me.peer.name);
  if (mode === "recv") {
    let got = [];
    for (let i = 0; i < 100 && got.length === 0; i++) {
      got = await me.checkMessages();
      if (got.length === 0) await sleep(200);
    }
    console.log("GOT " + JSON.stringify(got.map((x) => x.text)));
  } else {
    let peers = [];
    for (let i = 0; i < 50 && !peers.some((p) => p.name === peer); i++) {
      peers = await me.listPeers("all");
      if (!peers.some((p) => p.name === peer)) await sleep(200);
    }
    console.log("PEERS " + peers.map((p) => p.name).join(","));
    await me.send(peer, "hello from the core tarball");
    console.log("SENT");
  }
} catch (e) {
  console.log("ERROR " + (e && e.code ? e.code + " " : "") + (e && e.message ? e.message : String(e)));
  code = 1;
} finally {
  await me.close().catch(() => {});
}
process.exit(code);
`;

async function waitHealth(url, tries = 100) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) return await r.json();
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

function runApp(cmd, args, env, onOut) {
  return new Promise((done) => {
    const p = track(spawn(cmd, args, { cwd: join(WORK, "proj"), env, stdio: ["ignore", "pipe", "pipe"] }));
    let out = "";
    let err = "";
    p.stdout.setEncoding("utf8").on("data", (d) => {
      out += d;
      onOut?.(out);
    });
    p.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    const t = setTimeout(() => p.kill("SIGKILL"), 30_000);
    p.on("exit", (c, s) => {
      clearTimeout(t);
      done({ code: c ?? s, out, err });
    });
  });
}
const tail = (r) => (r.out + r.err).trim().split("\n").slice(-5).join(" | ");

/**
 * Starts the published broker `version` from npm on `port` (default PORT); returns { stop } or null. With `udp`, its
 * discovery responder answers on 127.0.0.1:`udp` (else discovery is off).
 */
async function startBroker(version, port = PORT, udp = 0) {
  const dir = join(WORK, `broker-${version}`);
  try {
    npmInstall(dir, [`@unagents/messenger-broker@${version}`]);
  } catch (e) {
    check(`broker ${version}: npm install`, false, errText(e));
    return null;
  }
  const main = join(dir, "node_modules", "@unagents", "messenger-broker", "dist", "main.mjs");
  if (!check(`broker ${version}: port ${port} is free before start`, (await waitHealth(`http://127.0.0.1:${port}`, 1)) === null)) return null;
  if (!check(`broker ${version}: installed`, existsSync(main), main)) return null;
  const disco = udp ? { AGENT_MESSENGER_DISCOVERY_PORT: String(udp), AGENT_MESSENGER_DISCOVERY_ADDR: "127.0.0.1", AGENT_MESSENGER_BROKER_ID: `check-${version}` } : { AGENT_MESSENGER_DISCOVERY: "off" };
  const env = baseEnv({ AGENT_MESSENGER_PORT: String(port), AGENT_MESSENGER_BIND: "127.0.0.1", AGENT_MESSENGER_STATE: join(dir, "broker.json"), ...disco });
  const p = track(spawn(process.execPath, [main], { env, stdio: ["ignore", "ignore", "pipe"] }));
  let berr = "";
  p.stderr.setEncoding("utf8").on("data", (d) => (berr += d));
  const exited = new Promise((r) => p.on("exit", (c, s) => r(c ?? s)));
  const h = await waitHealth(`http://127.0.0.1:${port}`);
  const stop = async () => {
    p.kill("SIGTERM");
    const t = setTimeout(() => p.kill("SIGKILL"), 5000);
    const c = await exited;
    clearTimeout(t);
    return c;
  };
  if (!check(`broker ${version}: up on 127.0.0.1:${port}${udp ? ` (discovery udp 127.0.0.1:${udp})` : ""}`, h?.version === version, h ? `v${h.version}` : berr.trim().split("\n").slice(-3).join(" | "))) {
    await stop();
    return null;
  }
  return { stop };
}

async function main() {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(HOME_DIR, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  writeFileSync(join(WORK, ".gitignore"), "*\n");
  if (!existsSync(join(CORE_DIR, "dist", "index.mjs"))) {
    check("packages/core/dist exists (npm run build -w packages/protocol && npm run build -w packages/core)", false);
    return;
  }

  // 1. pack and look inside
  const packDir = join(WORK, "pack");
  mkdirSync(packDir, { recursive: true });
  const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", packDir], CORE_DIR));
  const tgz = join(packDir, packed[0].filename);
  check("npm pack packages/core", existsSync(tgz), `${packed[0].filename} ${packed[0].size} B, ${packed[0].entryCount} files`);
  const unpacked = join(packDir, "x");
  mkdirSync(unpacked);
  run("tar", ["xzf", tgz, "-C", unpacked], packDir);
  const pkg = JSON.parse(readFileSync(join(unpacked, "package", "package.json"), "utf8"));
  check("package.json: no dependencies / peerDependencies", Object.keys(pkg.dependencies ?? {}).length === 0 && Object.keys(pkg.peerDependencies ?? {}).length === 0, JSON.stringify({ dependencies: pkg.dependencies, peerDependencies: pkg.peerDependencies }));
  const bad = [];
  for (const f of walk(join(unpacked, "package")).filter((p) => /\.(m?js|d\.m?ts|cjs)$/.test(p))) {
    for (const s of specifiers(readFileSync(f, "utf8"))) if (!s.startsWith("node:") && !s.startsWith("./") && !s.startsWith("../")) bad.push(`${f.slice(unpacked.length + 9)}: ${s}`);
  }
  check("tarball js / d.ts import only node:* and their own files", bad.length === 0, bad.join(", "));
  const outside = [];
  for (const f of walk(join(unpacked, "package")).filter((p) => /\.d\.m?ts$/.test(p))) if (/packages\/|\/src\/|messenger-protocol['"]/.test(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""))) outside.push(f.slice(unpacked.length + 9));
  check("d.ts refer to no workspace path / protocol package (outside comments)", outside.length === 0, outside.join(", "));

  // 2. node + tsc in an empty project
  const proj = join(WORK, "proj");
  try {
    npmInstall(proj, [tgz]);
    // the SDK at the workspace's version (the core's devDependency), for the attach(new Server(...)) check
    const sdkVersion = JSON.parse(readFileSync(join(ROOT, "node_modules", "@modelcontextprotocol", "sdk", "package.json"), "utf8")).version;
    run("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund", "-D", "typescript@5", "@types/node@24", `@modelcontextprotocol/sdk@${sdkVersion}`], proj);
  } catch (e) {
    check("empty project: npm install of the tarball", false, errText(e));
    return;
  }
  writeFileSync(join(proj, "app.mjs"), APP);
  try {
    check("node (ESM) imports the tarball", /^SMOKE /m.test(run(process.execPath, ["app.mjs", "smoke"], proj)));
  } catch (e) {
    check("node (ESM) imports the tarball", false, errText(e));
  }
  // a local definition under a monorepo-like dir, found through the index (決25)
  mkdirSync(join(proj, "defs", ".protocol"), { recursive: true });
  mkdirSync(join(proj, "defs", "packages", "srv", "protocol"), { recursive: true });
  writeFileSync(join(proj, "defs", ".protocol", "protocol.json"), JSON.stringify({ protocols: [{ name: "check", path: "packages/srv/protocol" }] }));
  writeFileSync(join(proj, "defs", "packages", "srv", "protocol", "protocol.json"), JSON.stringify({ name: "check", version: "0.1.0", description: "core check" }));
  writeFileSync(join(proj, "defs", "packages", "srv", "protocol", "PROTOCOL.md"), "doc");
  const LOADED = 'LOADED ["check","0.1.0","local","core check","doc"]';
  try {
    check("node: loadProtocol reads a local definition via the index", run(process.execPath, ["app.mjs", "load", "defs"], proj).includes(LOADED));
  } catch (e) {
    check("node: loadProtocol reads a local definition via the index", false, errText(e));
  }
  try {
    run(process.execPath, ["-e", "require('@unagents/messenger-core')"], proj);
    check("node require() (CJS) — not offered (exports has import only)", false, "require worked");
  } catch (e) {
    console.log(`INFO node require(): ${/ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_REQUIRE/.test(errText(e)) ? "not offered (ESM only)" : errText(e)}`);
  }
  writeFileSync(join(proj, "user.ts"), USER_TS);
  writeFileSync(join(proj, "user-sdk.ts"), USER_SDK_TS);
  writeFileSync(
    join(proj, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, module: "NodeNext", moduleResolution: "NodeNext", target: "ES2022", noEmit: true, skipLibCheck: false, types: ["node"] }, files: ["user.ts", "user-sdk.ts"] })
  );
  try {
    run(process.execPath, [join(proj, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], proj);
    check("tsc --strict (NodeNext, skipLibCheck false) on a user file", true, run(process.execPath, [join(proj, "node_modules", "typescript", "bin", "tsc"), "-v"], proj).trim());
  } catch (e) {
    check("tsc --strict (NodeNext, skipLibCheck false) on a user file", false, errText(e));
  }
  writeFileSync(join(proj, "user-decl.ts"), USER_DECL_TS);
  writeFileSync(
    join(proj, "tsconfig.decl.json"),
    JSON.stringify({ compilerOptions: { strict: true, module: "NodeNext", moduleResolution: "NodeNext", target: "ES2022", declaration: true, emitDeclarationOnly: true, outDir: "decl-out", skipLibCheck: false, types: ["node"] }, files: ["user-decl.ts"] })
  );
  try {
    run(process.execPath, [join(proj, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.decl.json"], proj);
    check("tsc --strict --declaration on a user file: no TS2742 (every inferred type is public)", true);
  } catch (e) {
    check("tsc --strict --declaration on a user file: no TS2742 (every inferred type is public)", false, errText(e));
  }

  // 3. bun
  let bun = process.env.CORE_CHECK_BUN ?? "";
  if (!bun) {
    try {
      npmInstall(join(WORK, "bun"), ["bun"]);
      bun = join(WORK, "bun", "node_modules", ".bin", "bun");
    } catch (e) {
      check("bun: npm install", false, errText(e));
    }
  }
  let bin = "";
  if (bun && existsSync(bun)) {
    let bv = "?";
    try {
      bv = run(bun, ["--version"], proj).trim();
      check(`bun ${bv} imports the tarball`, /^SMOKE /m.test(run(bun, ["app.mjs", "smoke"], proj)));
    } catch (e) {
      check(`bun ${bv} imports the tarball`, false, errText(e));
    }
    try {
      check(`bun ${bv}: loadProtocol reads a local definition via the index`, run(bun, ["app.mjs", "load", "defs"], proj).includes('LOADED ["check","0.1.0","local","core check","doc"]'));
    } catch (e) {
      check(`bun ${bv}: loadProtocol reads a local definition via the index`, false, errText(e));
    }
    try {
      run(bun, ["build", "--compile", "app.mjs", "--outfile", "app-bin"], proj);
      bin = join(proj, "app-bin");
      check(`bun ${bv} build --compile takes the tarball in`, existsSync(bin) && /^SMOKE /m.test(run(bin, ["smoke"], proj)));
    } catch (e) {
      check(`bun ${bv} build --compile takes the tarball in`, false, errText(e));
      bin = "";
    }
  } else {
    // no bun is a FAIL, not a silent skip (form 108 (4)): the release check must not get thinner unnoticed
    check("bun: found", false, bun ? `not found: ${bun}` : "no bun (npm install failed and $CORE_CHECK_BUN is not set)");
  }

  // 4. published broker 0.13.1: node app and (if built) the bun binary
  const appEnv = baseEnv({ AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(PORT), AGENT_MESSENGER_DISCOVERY: "off" });
  const b13 = await startBroker("0.13.1");
  if (b13) {
    try {
      const runners = [["node", process.execPath, ["app.mjs"]]];
      if (bin) runners.push(["bun binary", bin, []]);
      for (const [label, cmd, pre] of runners) {
        const rn = `${label === "node" ? "n" : "b"}-recv`;
        const sn = `${label === "node" ? "n" : "b"}-send`;
        let ready;
        const isReady = new Promise((r) => (ready = r));
        const recv = runApp(cmd, [...pre, "recv", rn], appEnv, (out) => /^CONNECTED/m.test(out) && ready());
        await Promise.race([isReady, recv]);
        const send = await runApp(cmd, [...pre, "send", sn, rn], appEnv);
        const got = await recv;
        check(`0.13.1 / ${label}: connect + register (${rn}, ${sn})`, /^CONNECTED /m.test(got.out) && /^CONNECTED /m.test(send.out), `${tail(got)} / ${tail(send)}`);
        check(`0.13.1 / ${label}: list_peers shows ${rn}`, new RegExp(`^PEERS (.*,)?${rn}(,|$)`, "m").test(send.out), send.out.match(/^PEERS .*/m)?.[0] ?? tail(send));
        check(`0.13.1 / ${label}: send by name and receive`, send.code === 0 && got.code === 0 && /^GOT .*hello from the core tarball/m.test(got.out), got.out.match(/^GOT .*/m)?.[0] ?? tail(got));
        const mn = `${label === "node" ? "n" : "b"}-multi`;
        const multi = await runApp(cmd, [...pre, "multi", mn], appEnv);
        const mr = /^MULTI (.*)$/m.exec(multi.out);
        const mj = mr ? JSON.parse(mr[1]) : null;
        check(
          `0.13.1 / ${label}: one process, two AgentMessenger (instanceId 1, 2): both in list_peers, send / receive by name`,
          multi.code === 0 && mj?.both === true && JSON.stringify(mj.got1) === '["to 1"]' && JSON.stringify(mj.got2) === '["to 2"]',
          mr ? mr[0] : tail(multi),
        );
      }
    } finally {
      const c = await b13.stop();
      check("broker 0.13.1: SIGTERM → exit 0", c === 0, `exit=${c}`);
    }
  }

  // 5. published broker 0.12.4: BROKER_TOO_OLD
  const b12 = await startBroker("0.12.4");
  if (b12) {
    try {
      const r = await runApp(process.execPath, ["app.mjs", "recv", "old"], appEnv);
      check("0.12.4: connect fails with BROKER_TOO_OLD", r.code === 1 && /^ERROR BROKER_TOO_OLD/m.test(r.out), tail(r));
    } finally {
      const c = await b12.stop();
      check("broker 0.12.4: SIGTERM → exit 0", c === 0, `exit=${c}`);
    }
  }

  // 6. discovery past an old broker: targets 0.10.0 then 0.13.1 (form 120 (3))
  const oldHttp = PORT + 1;
  const oldUdp = PORT + 2;
  const newUdp = PORT + 3;
  const b10 = await startBroker("0.10.0", oldHttp, oldUdp);
  const b13d = b10 ? await startBroker("0.13.1", PORT, newUdp) : null;
  try {
    if (b10 && b13d) {
      const discoEnv = baseEnv({ AGENT_MESSENGER_DISCOVERY_TARGETS: `127.0.0.1:${oldUdp},127.0.0.1:${newUdp}`, AGENT_MESSENGER_PORT: String(PORT + 4) });
      const runners = [["node", process.execPath, ["app.mjs"]]];
      if (bin) runners.push(["bun binary", bin, []]);
      for (const [label, cmd, pre] of runners) {
        const r = await runApp(cmd, [...pre, "disco", `${label === "node" ? "n" : "b"}-disco`], discoEnv);
        const line = r.out.match(/^DISCO (.*)$/m);
        const d = line ? JSON.parse(line[1]) : null;
        check(
          `discovery 0.10.0 → 0.13.1 / ${label}: connects to 0.13.1 (source discovery)`,
          r.code === 0 && d?.url === `http://127.0.0.1:${PORT}` && d?.version === "0.13.1" && d?.source === "discovery",
          line?.[0] ?? tail(r)
        );
        // the order of arrival is up to the OS; the skip log shows 0.10.0 was met first and skipped
        console.log(`INFO discovery / ${label}: ${d?.skipped?.length ? `skipped ${d.skipped.join(" ; ")}` : "0.10.0 was not met first (no skip log)"}`);
      }
      const named = await runApp(process.execPath, ["app.mjs", "recv", "named-old"], baseEnv({ AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(oldHttp), AGENT_MESSENGER_DISCOVERY_TARGETS: `127.0.0.1:${newUdp}` }));
      check("0.10.0 named (AGENT_MESSENGER_HOST + PORT): connect fails with BROKER_TOO_OLD", named.code === 1 && /^ERROR BROKER_TOO_OLD/m.test(named.out), tail(named));
    }
  } finally {
    for (const [v, b] of [["0.13.1", b13d], ["0.10.0", b10]]) {
      if (!b) continue;
      const c = await b.stop();
      check(`broker ${v} (discovery): SIGTERM → exit 0`, c === 0, `exit=${c}`);
    }
  }
}

main()
  .catch((e) => check("driver", false, e instanceof Error ? (e.stack ?? e.message) : String(e)))
  .finally(() => {
    if (interrupted) return;
    if (!process.env.CORE_CHECK_KEEP) rmSync(WORK, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? "CORE RELEASE CHECK OK" : "CORE RELEASE CHECK FAILED"}: ${passed} passed, ${failed} failed`);
    process.exitCode = failed === 0 ? 0 : 1;
  });
