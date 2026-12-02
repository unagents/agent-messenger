#!/usr/bin/env node
/**
 * Checks the npm tarball of @unagents/messenger-nuxt before publishing (design core-module form 121, form 122 (7);
 * decisions UC3 / UC4), the way a user installs it from npm:
 *
 *   npm ci && npm run build
 *   node scripts/nuxt-release-check.mjs
 *
 * Steps (each prints PASS / FAIL):
 *   1. `npm pack` packages/core and packages/nuxt (both 0.14.0).
 *   2. An empty Nuxt 4 app installs both tarballs with npm (the core tarball resolves the nuxt module's
 *      @unagents/messenger-core dependency, which is not on npm yet). npm first; if npm refuses (reason as INFO), bun
 *      install with `overrides` pointing at the core tarball (not needed by users once core 0.14.0 is on npm).
 *      Every bare import of the nuxt tarball must be declared in its package.json (the work dir is inside the
 *      monorepo, whose node_modules would otherwise hide an undeclared dependency).
 *   3. The app is written like a user's: nuxt.config `messenger: { name, brokers: [<check broker>], protocols:
 *      [{ protocol: "./protocol" }] }`, a server plugin `useMessenger().on('message', (e, next) => …)`, a route
 *      `await useMessenger().send_message({ to, message })`.
 *   4. `nuxi typecheck` (strict) passes on the app; a second run with three wrong lines (useMessenger, the nuxt.config
 *      messenger key, the on() handler) fails with TS2322 at the exact line and column of each wrong line.
 *   5. `nuxi build` (preset node-server); the output runs on node and on bun (npm-installed into the work dir, or
 *      $NUXT_CHECK_BUN). Against the published broker @unagents/messenger-broker@0.13.1: a peer of the core tarball
 *      (AgentMessenger) receives what the route sent, the server's m.on receives what the peer sent, the protocol
 *      declared in protocols is in list_peers({ protocol }), and after SIGTERM the server is gone from list_peers.
 *   6. With only an unreachable broker URL (NUXT_MESSENGER_BROKERS), the server exits 1 with BROKER_UNREACHABLE.
 *
 * Everything lives in .nuxt-release-check/ (HOME, TMPDIR, npm cache unless $npm_config_cache, tarballs, app, bun,
 * broker) and is removed at the end unless NUXT_CHECK_KEEP=1. Ports: NUXT_CHECK_PORT (default 29931) for the broker,
 * PORT+1 for the Nuxt server, PORT+5 as the unreachable broker. No 79xx is touched; discovery is off everywhere.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const WORK = join(ROOT, ".nuxt-release-check");
const HOME_DIR = join(WORK, "home");
const TMP = join(WORK, "tmp");
const CACHE = process.env.npm_config_cache || join(WORK, "npmcache");
const PORT = Number(process.env.NUXT_CHECK_PORT ?? 29931);
const HTTP_PORT = PORT + 1;
const DEAD_PORT = PORT + 5;
const BROKER_URL = `http://127.0.0.1:${PORT}`;
const SERVER = "nuxt-check-srv";
const PROTO = "nuxt-check-proto";
const NUXT_VERSION = JSON.parse(readFileSync(join(ROOT, "packages", "nuxt", "package.json"), "utf8")).devDependencies.nuxt;

/** Children spawned here (servers, peers, broker); killed on SIGINT / SIGTERM. */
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
      if (!process.env.NUXT_CHECK_KEEP) rmSync(WORK, { recursive: true, force: true });
    } catch (e) {
      console.log(`cleanup: ${e?.message ?? e}`);
    }
    console.log(`\nNUXT RELEASE CHECK INTERRUPTED (${sig}): ${passed} passed, ${failed} failed`);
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
  for (const k of Object.keys(env)) if (k.startsWith("AGENT_MESSENGER_") || k.startsWith("CLAUDE_CODE_MESSAGING_") || k.startsWith("NUXT_") || k.startsWith("NITRO_")) delete env[k];
  return { ...env, HOME: HOME_DIR, TMPDIR: TMP, NO_COLOR: "1", npm_config_cache: CACHE, npm_config_update_notifier: "false", NUXT_TELEMETRY_DISABLED: "1", AGENT_MESSENGER_DISCOVERY: "off", ...extra };
}

const run = (cmd, args, cwd, extra) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: baseEnv(extra), maxBuffer: 64 * 1024 * 1024 });
const npmInstall = (dir, specs) => {
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "package.json"))) writeFileSync(join(dir, "package.json"), '{"private":true,"type":"module"}\n');
  run("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund", ...specs], dir);
};
const errText = (e, n = 8) => String(`${e?.stdout ?? ""}\n${e?.stderr ?? ""}`.trim() || e?.message || e).trim().split("\n").slice(-n).join(" | ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const write = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

// --- the user's app (Nuxt 4) ---
const NUXT_CONFIG = (brokers = `['${BROKER_URL}']`) => `export default defineNuxtConfig({
  modules: ['@unagents/messenger-nuxt'],
  devtools: { enabled: false },
  telemetry: false,
  typescript: { strict: true },
  compatibilityDate: '2026-10-01',
  messenger: {
    name: '${SERVER}',
    brokers: ${brokers},
    protocols: [{ protocol: './protocol' }],
  },
})
`;
const ON_MESSAGE = `export const received: { from: string, text: string }[] = []

export default defineNitroPlugin(() => {
  const m = useMessenger()
  // only 'message' is handled here; the other events keep the default action
  m.on('message', async (e, next) => {
    const text: string = e.text
    received.push({ from: e.from_name, text })
    await next()
  })
})
`;
const SEND_ROUTE = `export default defineEventHandler(async (event) => {
  const { to, message } = await readBody<{ to: string, message: string }>(event)
  return await useMessenger().send_message({ to, message })
})
`;
const RECEIVED_ROUTE = `import { received } from '../plugins/on-message'

export default defineEventHandler(() => received)
`;
// wrong types, one per surface; each file must be named in the typecheck errors
const BAD = {
  "server/api/bad-use.post.ts": `export default defineEventHandler(async () => await useMessenger().send_message({ to: 1, message: 'x' }))\n`,
  "server/plugins/bad-on.ts": `export default defineNitroPlugin(() => {\n  useMessenger().on('message', (e) => { const n: number = e.text; return n })\n})\n`,
};
const BAD_CONFIG = "'not-an-array'";
// where each wrong line must be reported: [file, marker in the file] → "file(line,col): error TS2322"
const BAD_AT = [
  ["server/api/bad-use.post.ts", "to: 1"],
  ["server/plugins/bad-on.ts", "n: number"],
  ["nuxt.config.ts", "brokers: 'not-an-array'"],
];
const posOf = (text, marker) => {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => l.includes(marker));
  return `(${i + 1},${lines[i].indexOf(marker) + 1})`;
};

// a peer of the core tarball (the same AgentMessenger the user would use outside Nuxt)
const PEER = `
import { AgentMessenger } from "@unagents/messenger-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [mode, name, server, proto] = process.argv.slice(2);
const me = new AgentMessenger({ name, log: () => {} });
const names = async (filter) => (await me.list_peers(filter ?? {})).map((p) => p.name);
let code = 0;
try {
  await me.connect();
  console.log("CONNECTED " + me.peer.name);
  if (mode === "talk") {
    let seen = [];
    for (let i = 0; i < 75 && !seen.includes(server); i++) {
      seen = await names();
      if (!seen.includes(server)) await sleep(200);
    }
    console.log("PEERS " + JSON.stringify(seen));
    console.log("PROTO " + JSON.stringify(await names({ protocol: proto })));
    await me.send_message({ to: server, message: "from-peer " + name });
    console.log("SENT");
    let got = [];
    for (let i = 0; i < 100 && got.length === 0; i++) {
      got = await me.checkMessages();
      if (got.length === 0) await sleep(200);
    }
    console.log("GOT " + JSON.stringify(got.map((x) => [x.from_name, x.text])));
  } else {
    let seen = [server];
    for (let i = 0; i < 50 && seen.includes(server); i++) {
      seen = await names();
      if (seen.includes(server)) await sleep(200);
    }
    console.log("GONE " + JSON.stringify(seen));
  }
} catch (e) {
  console.log("ERROR " + (e && e.code ? e.code + " " : "") + (e && e.message ? e.message : String(e)));
  code = 1;
} finally {
  await me.close().catch(() => {});
}
process.exit(code);
`;

async function waitHttp(url, tries = 100) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {
      // not yet
    }
    await sleep(200);
  }
  return null;
}

/** Spawns a long-running child; returns { p, out(), exited }. */
function start(cmd, args, cwd, env) {
  const p = track(spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }));
  let out = "";
  p.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  p.stderr.setEncoding("utf8").on("data", (d) => (out += d));
  const exited = new Promise((r) => p.on("exit", (c, s) => r(c ?? s)));
  return { p, out: () => out, exited };
}
async function stopChild(c, sig = "SIGTERM") {
  c.p.kill(sig);
  const t = setTimeout(() => c.p.kill("SIGKILL"), 10_000);
  const code = await c.exited;
  clearTimeout(t);
  return code;
}
const tail = (s, n = 5) => s.trim().split("\n").slice(-n).join(" | ");

async function runPeer(app, args, env, onOut) {
  const c = start(process.execPath, ["peer.mjs", ...args], app, env);
  const iv = onOut ? setInterval(() => onOut(c.out()), 100) : null;
  const t = setTimeout(() => c.p.kill("SIGKILL"), 60_000);
  const code = await c.exited;
  clearTimeout(t);
  if (iv) clearInterval(iv);
  return { code, out: c.out() };
}

/** The published broker 0.13.1 from npm on PORT (discovery off); returns { stop } or null. */
async function startBroker(version) {
  const dir = join(WORK, `broker-${version}`);
  try {
    npmInstall(dir, [`@unagents/messenger-broker@${version}`]);
  } catch (e) {
    check(`broker ${version}: npm install`, false, errText(e));
    return null;
  }
  const main = join(dir, "node_modules", "@unagents", "messenger-broker", "dist", "main.mjs");
  if (!check(`broker ${version}: port ${PORT} is free before start`, (await waitHttp(`${BROKER_URL}/health`, 1)) === null)) return null;
  const env = baseEnv({ AGENT_MESSENGER_PORT: String(PORT), AGENT_MESSENGER_BIND: "127.0.0.1", AGENT_MESSENGER_STATE: join(dir, "broker.json") });
  const c = start(process.execPath, [main], dir, env);
  const h = await waitHttp(`${BROKER_URL}/health`);
  if (!check(`broker ${version}: up on 127.0.0.1:${PORT}`, h?.version === version, h ? `v${h.version}` : tail(c.out(), 3))) {
    await stopChild(c);
    return null;
  }
  return { stop: () => stopChild(c) };
}

/** Starts the built server with `runtime`, drives it with a core peer, stops it with SIGTERM. */
async function serverRound(label, runtime, app) {
  const peer = `nuxt-check-peer-${label}`;
  const peerEnv = baseEnv({ AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(PORT) });
  const srv = start(runtime, [join(app, ".output", "server", "index.mjs")], app, baseEnv({ NITRO_PORT: String(HTTP_PORT), NITRO_HOST: "127.0.0.1" }));
  const base = `http://127.0.0.1:${HTTP_PORT}`;
  try {
    const up = await waitHttp(`${base}/api/received`);
    if (!check(`${label}: server up (${base})`, Array.isArray(up), tail(srv.out()))) return;
    let sent = null;
    let sendErr = "";
    const talk = await runPeer(app, ["talk", peer, SERVER, PROTO], peerEnv, (out) => {
      if (sent === null && /^CONNECTED/m.test(out)) {
        sent = fetch(`${base}/api/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: peer, message: `from-route ${label}` }) })
          .then(async (r) => ({ status: r.status, body: await r.text() }))
          .catch((e) => {
            sendErr = String(e);
            return null;
          });
      }
    });
    const res = await sent;
    const peers = JSON.parse(talk.out.match(/^PEERS (.*)$/m)?.[1] ?? "[]");
    check(`${label}: the core peer sees ${SERVER} in list_peers (registered on the broker)`, peers.includes(SERVER), talk.out.match(/^PEERS .*/m)?.[0] ?? tail(talk.out));
    const proto = JSON.parse(talk.out.match(/^PROTO (.*)$/m)?.[1] ?? "[]");
    check(`${label}: list_peers({ protocol: '${PROTO}' }) has ${SERVER} (protocols of nuxt.config)`, proto.includes(SERVER) && !proto.includes(peer), talk.out.match(/^PROTO .*/m)?.[0] ?? tail(talk.out));
    check(`${label}: route send_message → 200`, res?.status === 200, res ? `${res.status} ${res.body.slice(0, 200)}` : sendErr || "not sent");
    const got = JSON.parse(talk.out.match(/^GOT (.*)$/m)?.[1] ?? "[]");
    check(`${label}: the core peer receives the route's message via the broker`, got.some(([f, t]) => f === SERVER && t === `from-route ${label}`), talk.out.match(/^GOT .*/m)?.[0] ?? tail(talk.out));
    let rec = [];
    for (let i = 0; i < 50 && !rec.some((x) => x.text === `from-peer ${peer}`); i++) {
      rec = (await waitHttp(`${base}/api/received`, 1)) ?? [];
      if (!rec.some((x) => x.text === `from-peer ${peer}`)) await sleep(200);
    }
    check(`${label}: server m.on('message') receives the peer's message`, rec.some((x) => x.from === peer && x.text === `from-peer ${peer}`), JSON.stringify(rec));
  } finally {
    const code = await stopChild(srv);
    console.log(`INFO ${label}: server exit after SIGTERM = ${code}`);
    const gone = await runPeer(app, ["gone", `${peer}-w`, SERVER], peerEnv);
    const left = JSON.parse(gone.out.match(/^GONE (.*)$/m)?.[1] ?? `["${SERVER}"]`);
    check(`${label}: after SIGTERM ${SERVER} is gone from the broker`, gone.code === 0 && !left.includes(SERVER), gone.out.match(/^GONE .*/m)?.[0] ?? tail(gone.out));
  }
}

async function main() {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(HOME_DIR, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  writeFileSync(join(WORK, ".gitignore"), "*\n");
  for (const p of ["core", "nuxt"]) {
    if (!existsSync(join(ROOT, "packages", p, "dist"))) {
      check(`packages/${p}/dist exists (npm run build)`, false);
      return;
    }
  }

  // 1. pack
  const packDir = join(WORK, "pack");
  mkdirSync(packDir, { recursive: true });
  const tgz = {};
  for (const p of ["core", "nuxt"]) {
    const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", packDir], join(ROOT, "packages", p)));
    tgz[p] = join(packDir, packed[0].filename);
    check(`npm pack packages/${p}`, existsSync(tgz[p]) && packed[0].version === "0.14.0", `${packed[0].filename} ${packed[0].size} B, ${packed[0].entryCount} files`);
  }

  // 2. empty Nuxt 4 app, both tarballs
  const app = join(WORK, "app");
  write(join(app, "package.json"), JSON.stringify({ private: true, type: "module" }, null, 2) + "\n");
  write(join(app, "app", "app.vue"), "<template><div>nuxt release check</div></template>\n");
  write(join(app, "nuxt.config.ts"), NUXT_CONFIG());
  write(join(app, "server", "plugins", "on-message.ts"), ON_MESSAGE);
  write(join(app, "server", "api", "send.post.ts"), SEND_ROUTE);
  write(join(app, "server", "api", "received.get.ts"), RECEIVED_ROUTE);
  write(join(app, "protocol", "protocol.json"), JSON.stringify({ name: PROTO, version: "1.0.0", description: "nuxt release check" }) + "\n");
  write(join(app, "protocol", "PROTOCOL.md"), "nuxt release check protocol\n");
  write(join(app, "peer.mjs"), PEER);
  write(
    join(app, "tsconfig.json"),
    JSON.stringify({ files: [], references: ["app", "server", "shared", "node"].map((k) => ({ path: `./.nuxt/tsconfig.${k}.json` })) }, null, 2) + "\n"
  );
  const deps = { "@unagents/messenger-core": `file:${tgz.core}`, "@unagents/messenger-nuxt": `file:${tgz.nuxt}`, nuxt: NUXT_VERSION, vue: "^3", "vue-router": "^4 || ^5" };
  const devDeps = { typescript: "^5", "vue-tsc": "^3" };
  const writePkg = (extra = {}) => writeFileSync(join(app, "package.json"), JSON.stringify({ private: true, type: "module", dependencies: deps, devDependencies: devDeps, ...extra }, null, 2) + "\n");
  writePkg();
  let installed = "";
  let bun = process.env.NUXT_CHECK_BUN ?? "";
  try {
    run("npm", ["install", "--prefer-offline", "--no-audit", "--no-fund"], app);
    installed = `npm ${run("npm", ["-v"], app).trim()} (no overrides)`;
  } catch (e) {
    console.log(`INFO npm install failed: ${errText(e, 3)}`);
    rmSync(join(app, "node_modules"), { recursive: true, force: true });
    rmSync(join(app, "package-lock.json"), { force: true });
    try {
      if (!bun) {
        npmInstall(join(WORK, "bun"), ["bun"]);
        bun = join(WORK, "bun", "node_modules", ".bin", "bun");
      }
      // bun resolves the nuxt module's @unagents/messenger-core from the registry (404 before publish) unless
      // overridden; once core 0.14.0 is on npm the user needs no overrides
      writePkg({ overrides: { "@unagents/messenger-core": `file:${tgz.core}` } });
      run(bun, ["install"], app);
      installed = `bun ${run(bun, ["--version"], app).trim()} install with overrides (npm failed; see INFO)`;
    } catch (e2) {
      console.log(`INFO bun install failed: ${errText(e2, 3)}`);
    }
  }
  check("Nuxt 4 app: install of the core + nuxt tarballs", installed !== "", installed);
  if (!installed) return;
  const coreIn = JSON.parse(readFileSync(join(app, "node_modules", "@unagents", "messenger-core", "package.json"), "utf8")).version;
  const nested = existsSync(join(app, "node_modules", "@unagents", "messenger-nuxt", "node_modules", "@unagents", "messenger-core"));
  check("the nuxt module uses the one core of the tarball (0.14.0, no nested copy)", coreIn === "0.14.0" && !nested, `core ${coreIn}, nested ${nested}`);
  // every bare import of the nuxt tarball is declared (dependencies / peerDependencies) or comes with the host nuxt;
  // needed because the work dir is inside the monorepo, whose node_modules could resolve an undeclared one
  const modDir = join(app, "node_modules", "@unagents", "messenger-nuxt");
  const modPkg = JSON.parse(readFileSync(join(modDir, "package.json"), "utf8"));
  const declared = new Set([...Object.keys(modPkg.dependencies ?? {}), ...Object.keys(modPkg.peerDependencies ?? {})]);
  const HOST = new Set(["nitropack", "@nuxt/schema", "nuxt"]);
  const undeclared = new Set();
  const fromHost = new Set();
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  for (const f of walk(join(modDir, "dist")).filter((x) => /\.(m?js|d\.m?ts)$/.test(x))) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/(?:from\s*|import\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)) {
      const spec = m[1];
      if (spec.startsWith(".") || spec.startsWith("node:") || spec.startsWith("#")) continue;
      const base = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
      if (declared.has(base)) continue;
      (HOST.has(base) ? fromHost : undeclared).add(base);
    }
  }
  console.log(`INFO bare imports provided by the host nuxt: ${[...fromHost].join(", ") || "none"}`);
  check("nuxt tarball: every bare import is declared (dependencies / peerDependencies)", undeclared.size === 0, [...undeclared].join(", "));
  const nuxi = join(app, "node_modules", ".bin", "nuxi");

  // 4. types
  try {
    run(nuxi, ["typecheck"], app);
    check("nuxi typecheck (strict): the app passes", true);
  } catch (e) {
    check("nuxi typecheck (strict): the app passes", false, errText(e, 12));
  }
  for (const [f, t] of Object.entries(BAD)) write(join(app, f), t);
  write(join(app, "nuxt.config.ts"), NUXT_CONFIG(BAD_CONFIG));
  let badOut = "";
  let badFailed = false;
  try {
    badOut = run(nuxi, ["typecheck"], app);
  } catch (e) {
    badFailed = true;
    badOut = `${e?.stdout ?? ""}\n${e?.stderr ?? ""}`;
  }
  check("nuxi typecheck with wrong lines: fails", badFailed, badFailed ? "" : tail(badOut));
  for (const [f, marker] of BAD_AT) {
    const want = `${f}${posOf(readFileSync(join(app, f), "utf8"), marker)}: error TS2322`;
    const hit = badOut.split("\n").find((l) => l.includes(want));
    check(`nuxi typecheck catches the wrong line in ${f} (${want})`, !!hit, hit?.trim() ?? (badOut.split("\n").filter((l) => l.includes(f)).slice(0, 2).join(" | ") || "no error for this file"));
  }
  for (const f of Object.keys(BAD)) rmSync(join(app, f));
  write(join(app, "nuxt.config.ts"), NUXT_CONFIG());

  // 5. build (node-server) and run on node and bun
  try {
    run(nuxi, ["build"], app, { NITRO_PRESET: "node-server" });
    check("nuxi build (preset node-server)", existsSync(join(app, ".output", "server", "index.mjs")));
  } catch (e) {
    check("nuxi build (preset node-server)", false, errText(e, 12));
    return;
  }
  if (!bun) {
    try {
      npmInstall(join(WORK, "bun"), ["bun"]);
      bun = join(WORK, "bun", "node_modules", ".bin", "bun");
    } catch (e) {
      check("bun: npm install", false, errText(e));
    }
  }
  const b13 = await startBroker("0.13.1");
  if (b13) {
    try {
      await serverRound(`node ${process.version}`, process.execPath, app);
      if (bun && existsSync(bun)) {
        const bv = run(bun, ["--version"], app).trim();
        await serverRound(`bun ${bv}`, bun, app);
      } else {
        check("bun: found", false, bun ? `not found: ${bun}` : "no bun");
      }
    } finally {
      const c = await b13.stop();
      check("broker 0.13.1: SIGTERM → exit 0", c === 0, `exit=${c}`);
    }
  }

  // 6. only an unreachable broker: exit 1 with BROKER_UNREACHABLE
  for (const [label, runtime] of [["node", process.execPath], ...(bun && existsSync(bun) ? [["bun", bun]] : [])]) {
    const dead = `http://127.0.0.1:${DEAD_PORT}`;
    const srv = start(runtime, [join(app, ".output", "server", "index.mjs")], app, baseEnv({ NITRO_PORT: String(HTTP_PORT), NITRO_HOST: "127.0.0.1", NUXT_MESSENGER_BROKERS: JSON.stringify([dead]) }));
    const t = setTimeout(() => srv.p.kill("SIGKILL"), 60_000);
    const code = await srv.exited;
    clearTimeout(t);
    const out = srv.out();
    check(`${label}: brokers [${dead}] only → exit 1 with BROKER_UNREACHABLE`, code === 1 && out.includes("BROKER_UNREACHABLE") && out.includes(dead), `exit=${code} ${tail(out, 3)}`);
  }
}

main()
  .catch((e) => check("driver", false, e instanceof Error ? (e.stack ?? e.message) : String(e)))
  .finally(() => {
    if (interrupted) return;
    for (const p of children) p.kill("SIGKILL");
    if (!process.env.NUXT_CHECK_KEEP) rmSync(WORK, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? "NUXT RELEASE CHECK OK" : "NUXT RELEASE CHECK FAILED"}: ${passed} passed, ${failed} failed`);
    process.exitCode = failed === 0 ? 0 : 1;
  });
