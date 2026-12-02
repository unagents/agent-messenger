#!/usr/bin/env node
/**
 * Runs scripts/e2e-mcp.mjs once per row of the 0.14.0 test matrix (design core-module 6.5 / 8.3 / 8.5 step 9):
 * mixed versions (published 0.13.1 ↔ this tree), bun as the runtime, native. Prints passed / failed / skipped per row.
 *
 *   node scripts/e2e-matrix.mjs [--rows a,b,...] [--list]
 *
 * Everything lives in <repo>/.e2e-matrix/ (git-ignored by .e2e-matrix/.gitignore, created here):
 *   old/  npm install of @unagents/messenger{,-broker,-client,-protocol}@$E2E_OLD_VERSION (default 0.13.1)
 *   bun/  npm install of bun (only when `bun` is not on PATH and E2E_BUN is not set)
 *   tmp/  TMPDIR of every run (the e2e temp dirs, npm caches, broker state)
 *   npmcache/  npm cache of the installs above
 * Run `npm ci && npm run build` first (and `node scripts/build-native.mjs` for the native row).
 * Remove the whole .e2e-matrix/ dir afterwards (node_modules of the repo can stay).
 *
 * Ports: row i uses E2E_PORT = 27901 + 100*i and E2E_DISCOVERY_PORT = E2E_PORT + 1 (mesh: +20..+25),
 * far from the resident brokers (7900 range). Override the base with E2E_MATRIX_PORT_BASE.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const WORK = join(ROOT, ".e2e-matrix");
const OLD_VERSION = process.env.E2E_OLD_VERSION ?? "0.13.1";
const OLD = join(WORK, "old", "node_modules", "@unagents");
const TMP = join(WORK, "tmp");
const NPM_CACHE = join(WORK, "npmcache");
const PORT_BASE = Number(process.env.E2E_MATRIX_PORT_BASE ?? 27901);
const TARGET = `${process.platform}-${process.arch}`;

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const old = {
  broker: join(OLD, "messenger-broker", "dist", "main.mjs"),
  clientDir: join(OLD, "messenger-client"),
  cli: join(OLD, "messenger", "dist", "main.mjs"),
};

/**
 * Rows. `needs` names what must exist; a row whose needs are missing is reported as skipped (not failed).
 * `env` / `flags` are passed to scripts/e2e-mcp.mjs.
 */
const ROWS = [
  {
    id: "base",
    what: "new cli + new client (node, native if built) + new broker (reference)",
    needs: [],
    env: {},
    get flags() {
      return existsSync(join(ROOT, "packages", `client-${TARGET}`, "bin", "messenger-client")) ? [] : ["--no-native"];
    },
  },
  {
    id: "new-client-old-broker",
    what: `new client (node) ↔ broker ${OLD_VERSION} (direct and both mesh brokers)`,
    needs: ["old"],
    env: () => ({ E2E_BROKER_MAIN: old.broker }),
    flags: ["--no-native"],
  },
  {
    id: "old-client-new-broker",
    what: `client package ${OLD_VERSION} (node) ↔ new broker, driven by the new cli`,
    needs: ["old"],
    env: () => ({ E2E_CLIENT_PKG_DIR: old.clientDir }),
    flags: ["--no-native"],
  },
  {
    id: "old-cli-new-client",
    what: `cli ${OLD_VERSION} driving the new client package (node) ↔ new broker`,
    needs: ["old"],
    env: () => ({ E2E_CLI: old.cli }),
    flags: ["--no-native"],
  },
  {
    id: "mesh-old-new",
    what: `mesh: broker A new, brokers B/C ${OLD_VERSION}; the rest new`,
    needs: ["old"],
    env: () => ({ E2E_MESH_BROKER_MAIN_B: old.broker }),
    flags: ["--no-native"],
  },
  {
    id: "bun",
    what: "cli, client (node mode) and brokers started by bun",
    needs: ["bun"],
    env: () => ({ E2E_RUNTIME_BIN: bunBin() }),
    flags: ["--no-native"],
  },
  {
    id: `native-${TARGET}`,
    what: `native client (${TARGET}, Perry build in packages/client-${TARGET}/bin) only`,
    needs: ["native"],
    env: {},
    flags: ["--no-node"],
  },
  // darwin-arm64: run this script on the darwin host; the native row id becomes native-darwin-arm64 there.
];

function bunBin() {
  if (process.env.E2E_BUN) return process.env.E2E_BUN;
  try {
    return execFileSync("sh", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
  } catch {
    const local = join(WORK, "bun", "node_modules", ".bin", "bun");
    return existsSync(local) ? local : "";
  }
}

function npmInstall(dir, specs) {
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "package.json"))) writeFileSync(join(dir, "package.json"), '{"private":true}\n');
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--cache", NPM_CACHE, ...specs], { cwd: dir, stdio: "inherit" });
}

function prepare(need) {
  if (need === "old") {
    if (!existsSync(old.broker) || !existsSync(old.cli) || !existsSync(old.clientDir)) {
      const pk = ["messenger", "messenger-broker", "messenger-client", "messenger-protocol"];
      try {
        npmInstall(join(WORK, "old"), pk.map((p) => `@unagents/${p}@${OLD_VERSION}`));
      } catch (e) {
        return `${OLD_VERSION} install failed: ${e.message}`;
      }
    }
    return existsSync(old.broker) && existsSync(old.cli) && existsSync(old.clientDir) ? "" : `${OLD_VERSION} packages not installed`;
  }
  if (need === "bun") {
    if (!bunBin()) {
      try {
        npmInstall(join(WORK, "bun"), ["bun"]);
      } catch (e) {
        return `bun install failed: ${e.message}`;
      }
    }
    return bunBin() ? "" : "bun not available";
  }
  if (need === "native") {
    return existsSync(join(ROOT, "packages", `client-${TARGET}`, "bin", "messenger-client")) ? "" : `packages/client-${TARGET}/bin/messenger-client not built (node scripts/build-native.mjs)`;
  }
  return `unknown need ${need}`;
}

function runRow(row, i) {
  return new Promise((done) => {
    const port = PORT_BASE + 100 * i;
    const env = {
      ...process.env,
      ...(typeof row.env === "function" ? row.env() : row.env),
      TMPDIR: TMP,
      E2E_PORT: String(port),
      E2E_DISCOVERY_PORT: String(port + 1),
    };
    const p = spawn(process.execPath, [join(ROOT, "scripts", "e2e-mcp.mjs"), ...row.flags], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.setEncoding("utf8").on("data", (d) => {
      out += d;
      process.stdout.write(`[${row.id}] ${d.replace(/\n(?=.)/g, `\n[${row.id}] `)}`);
    });
    p.stderr.setEncoding("utf8").on("data", (d) => (out += d));
    p.on("close", (code) => {
      const m = out.match(/E2E (?:OK|FAILED): (\d+) passed, (\d+) failed/);
      const skipped = (out.match(/skipped/g) ?? []).length;
      const fails = out.split("\n").filter((l) => /^FAIL /.test(l));
      done({ id: row.id, code, passed: m ? Number(m[1]) : 0, failed: m ? Number(m[2]) : fails.length || 1, skipped, fails, aborted: !m });
    });
  });
}

async function main() {
  if (args.includes("--list")) {
    for (const r of ROWS) console.log(`${r.id}\t${r.what}`);
    console.log(`native-darwin-arm64\t(run on the darwin host)`);
    return;
  }
  mkdirSync(TMP, { recursive: true });
  writeFileSync(join(WORK, ".gitignore"), "*\n");
  const pick = opt("--rows")?.split(",");
  const rows = pick ? ROWS.filter((r) => pick.includes(r.id)) : ROWS;
  const results = [];
  for (const [i, row] of ROWS.entries()) {
    if (!rows.includes(row)) continue;
    const why = row.needs.map(prepare).filter(Boolean).join("; ");
    if (why) {
      results.push({ id: row.id, skippedRow: why });
      continue;
    }
    results.push(await runRow(row, i));
  }
  console.log("\nrow\tpassed\tfailed\tskipped(log lines)\tnote");
  for (const r of results) {
    if (r.skippedRow) console.log(`${r.id}\t-\t-\t-\tROW SKIPPED: ${r.skippedRow}`);
    else console.log(`${r.id}\t${r.passed}\t${r.failed}\t${r.skipped}\t${r.aborted ? `aborted (exit ${r.code})` : ""}`);
  }
  for (const r of results) for (const f of r.fails ?? []) console.log(`FAIL [${r.id}] ${f.trim()}`);
  process.exitCode = results.some((r) => r.failed) ? 1 : 0;
}

main();
