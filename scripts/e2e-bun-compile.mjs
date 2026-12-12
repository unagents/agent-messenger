#!/usr/bin/env node
/**
 * Takes in the core (@unagents/messenger-core, packages/core/dist) with `bun build --compile` the way an embedding
 * program (bantou center) would, then runs the single binary against a broker of this tree on loopback
 * (design core-module 6.5 / 8.5 step 9, master-cap decision 4 of the 0.14.0 e2e work).
 *
 *   node scripts/e2e-bun-compile.mjs
 *
 * Checks: the binary builds; two clients in it register, see each other, and one gets the other's message by name.
 * Run `npm ci && npm run build` first. bun: $E2E_BUN, else `bun` on PATH, else .e2e-matrix/bun (npm install of bun,
 * the same place scripts/e2e-matrix.mjs uses). Everything else lives in .e2e-matrix/bun-compile/ (HOME, TMPDIR,
 * broker state, the binary); remove .e2e-matrix/ afterwards.
 * Port: E2E_PORT (default 29901), far from the resident brokers (7900 range).
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const MATRIX = join(ROOT, ".e2e-matrix");
const WORK = join(MATRIX, "bun-compile");
const HOME_DIR = join(WORK, "home");
const TMP = join(WORK, "tmp");
const PORT = Number(process.env.E2E_PORT ?? 29901);
const CORE = join(ROOT, "packages", "core", "dist", "index.mjs");
const BROKER_MAIN = join(ROOT, "packages", "broker", "dist", "main.mjs");

let passed = 0;
let failed = 0;
const check = (name, ok, detail = "") => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  return ok;
};

function bunBin() {
  if (process.env.E2E_BUN) return process.env.E2E_BUN;
  try {
    return execFileSync("sh", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
  } catch {
    const local = join(MATRIX, "bun", "node_modules", ".bin", "bun");
    if (!existsSync(local)) {
      const dir = join(MATRIX, "bun");
      mkdirSync(dir, { recursive: true });
      if (!existsSync(join(dir, "package.json"))) writeFileSync(join(dir, "package.json"), '{"private":true}\n');
      const cache = join(MATRIX, "npmcache");
      execFileSync("npm", ["install", "--no-audit", "--no-fund", "--cache", cache, "bun"], {
        cwd: dir,
        stdio: "inherit",
        env: { ...process.env, HOME: join(MATRIX, "home"), TMPDIR: TMP, npm_config_cache: cache, npm_config_update_notifier: "false" },
      });
    }
    return existsSync(local) ? local : "";
  }
}

// The embedding program: imports the core by path (bun bundles it into the binary). One client per process
// (the broker replaces a registration of the same pid+hostname): `app-bin recv` waits for a message as bun-b,
// `app-bin send` sends one to bun-b by name as bun-a.
const APP = `
import { createMessengerClient } from ${JSON.stringify(CORE)};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mode = process.argv[2];
const me = createMessengerClient({ name: mode === "recv" ? "bun-b" : "bun-a", log: (m) => console.error("[" + mode + "] " + m) });
let code = 0;
try {
  await me.connect();
  if (mode === "recv") {
    console.log("READY");
    let got = [];
    for (let i = 0; i < 100 && got.length === 0; i++) {
      got = await me.checkMessages();
      if (got.length === 0) await sleep(200);
    }
    console.log("GOT " + JSON.stringify(got.map((m) => m.text)));
  } else {
    console.log("PEERS " + (await me.listPeers("all")).map((p) => p.name).join(","));
    await me.send("bun-b", "hello from a compiled binary");
    console.log("SENT");
  }
} catch (e) {
  console.log("ERROR " + (e && e.stack ? e.stack : String(e)));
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

function baseEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("AGENT_MESSENGER_") || k.startsWith("CLAUDE_CODE_MESSAGING_")) delete env[k];
  return { ...env, HOME: HOME_DIR, TMPDIR: TMP, NO_COLOR: "1", ...extra };
}

async function main() {
  mkdirSync(HOME_DIR, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  if (existsSync(MATRIX)) writeFileSync(join(MATRIX, ".gitignore"), "*\n");
  if (!existsSync(CORE) || !existsSync(BROKER_MAIN)) {
    console.log(`SKIPPED: ${CORE} or ${BROKER_MAIN} missing (npm run build)`);
    return;
  }
  const bun = bunBin();
  if (!bun) {
    console.log("SKIPPED: bun not available");
    return;
  }
  const entry = join(WORK, "app.mjs");
  const bin = join(WORK, "app-bin");
  writeFileSync(entry, APP);
  let built = false;
  try {
    execFileSync(bun, ["build", "--compile", entry, "--outfile", bin], { cwd: WORK, stdio: "pipe", env: baseEnv({}) });
    built = existsSync(bin);
  } catch (e) {
    console.log(String(e.stderr ?? e.message).trim().split("\n").slice(-10).join("\n"));
  }
  const bunVersion = execFileSync(bun, ["--version"], { encoding: "utf8" }).trim();
  if (!check(`bun ${bunVersion} build --compile of an app importing packages/core`, built, bin)) return;

  const env = baseEnv({ AGENT_MESSENGER_PORT: String(PORT), AGENT_MESSENGER_BIND: "127.0.0.1", AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_STATE: join(WORK, "broker.json") });
  const broker = spawn(process.execPath, [BROKER_MAIN], { env, stdio: ["ignore", "ignore", "pipe"] });
  let berr = "";
  broker.stderr.setEncoding("utf8").on("data", (d) => (berr += d));
  const bexit = new Promise((r) => broker.on("exit", (c, s) => r(c ?? s)));
  try {
    const h = await waitHealth(`http://127.0.0.1:${PORT}`);
    if (!check("broker of this tree is up", h?.status === "ok", h ? `v${h.version}` : berr.trim().split("\n").slice(-3).join(" | "))) return;
    const env2 = baseEnv({ AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: String(PORT), AGENT_MESSENGER_DISCOVERY: "off" });
    const runBin = (mode, onOut) =>
      new Promise((done) => {
        const p = spawn(bin, [mode], { env: env2, stdio: ["ignore", "pipe", "pipe"] });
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
    let ready;
    const isReady = new Promise((r) => (ready = r));
    const recv = runBin("recv", (out) => /^READY/m.test(out) && ready());
    await Promise.race([isReady, recv]);
    const send = await runBin("send");
    const got = await recv;
    const tail = (r) => (r.out + r.err).trim().split("\n").slice(-5).join(" | ");
    check("binary send: exits 0", send.code === 0, `exit=${send.code} ${send.code === 0 ? "" : tail(send)}`);
    check("binary recv: exits 0", got.code === 0, `exit=${got.code} ${got.code === 0 ? "" : tail(got)}`);
    check("binary send: list_peers shows bun-b", /^PEERS (.*,)?bun-b(,|$)/m.test(send.out), send.out.match(/^PEERS .*/m)?.[0] ?? tail(send));
    check("binary recv: bun-b got bun-a's message by name", /^GOT .*hello from a compiled binary/m.test(got.out), got.out.match(/^GOT .*/m)?.[0] ?? tail(got));
  } finally {
    broker.kill("SIGTERM");
    const c = await bexit;
    check("broker: SIGTERM → exit 0", c === 0, `exit=${c}`);
  }
}

main()
  .catch((e) => check("driver", false, e instanceof Error ? e.stack ?? e.message : String(e)))
  .finally(() => {
    if (!process.env.E2E_KEEP) rmSync(WORK, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? "E2E OK" : "E2E FAILED"}: ${passed} passed, ${failed} failed (bun compile of the core)`);
    process.exitCode = failed === 0 ? 0 : 1;
  });
