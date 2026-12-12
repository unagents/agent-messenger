#!/usr/bin/env node
/**
 * Runs scripts/e2e-mcp.mjs once per row of the 0.14.0 test matrix (design core-module 6.5 / 8.3 / 8.5 step 9):
 * mixed versions (published 0.13.1 ↔ this tree), bun as the runtime, native. Prints passed / failed / skipped per row.
 *
 *   node scripts/e2e-matrix.mjs [--rows a,b,...] [--list]
 *
 * Everything lives in <repo>/.e2e-matrix/ (git-ignored by .e2e-matrix/.gitignore, created here):
 *   old-<v>/  npm install of @unagents/messenger{,-broker,-client,-protocol}@<v> for each v of $E2E_OLD_VERSION
 *             (comma list, default "0.13.1,0.12")
 *   home/ HOME of those npm installs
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
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const WORK = join(ROOT, ".e2e-matrix");
// Comma list; each version gets its own set of mixed rows (master-cap decision 1: 0.13.1 and 0.12.x).
const OLD_VERSIONS = (process.env.E2E_OLD_VERSION ?? "0.13.1,0.12").split(",").filter(Boolean);
const HOME_DIR = join(WORK, "home");
const TMP = join(WORK, "tmp");
const NPM_CACHE = join(WORK, "npmcache");
const PORT_BASE = Number(process.env.E2E_MATRIX_PORT_BASE ?? 27901);
const TARGET = `${process.platform}-${process.arch}`;

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const oldDir = (v) => join(WORK, `old-${v}`);
const oldPaths = (v) => {
  const o = join(oldDir(v), "node_modules", "@unagents");
  return {
    broker: join(o, "messenger-broker", "dist", "main.mjs"),
    brokerDir: join(o, "messenger-broker"),
    clientDir: join(o, "messenger-client"),
    protocolDir: join(o, "messenger-protocol"),
    cli: join(o, "messenger", "dist", "main.mjs"),
  };
};
const is012 = (v) => /^0\.12(\.|$)/.test(v);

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
  ...OLD_VERSIONS.flatMap(oldRows),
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

/**
 * Expectations per row (design 8.3). `expect` classifies FAIL lines of a row:
 *   spec:    failure the design asks for (counted as "spec", not failed)
 *   pending: expectation of a core stage not on this branch yet (counted as "pending", not failed)
 * `pendingRow`: the whole row is expected to fail at a stage not implemented yet (every FAIL is pending).
 * `specRow` [re, why]: the whole row fails as the design says (every FAIL is spec) when some FAIL matches re.
 * Stage names follow design 8.5.
 */
function oldRows(v) {
  const o = oldPaths(v);
  const need = [`old:${v}`];
  return [
    {
      id: `new-client-old-broker@${v}`,
      what: `new client (node) ↔ broker ${v} (direct, both mesh brokers, agent-messenger broker)`,
      needs: need,
      // decision 6: the direct broker, both mesh brokers and the broker `agent-messenger broker` installs (scene 6) are all old
      // the old broker pins its protocol package to its own version, so the mock registry serves that one too
      // (the new client has no protocol dependency; only the installed broker uses it)
      env: () => ({ E2E_BROKER_MAIN: o.broker, E2E_BROKER_PKG_DIR: o.brokerDir, E2E_PROTOCOL_PKG_DIR: o.protocolDir }),
      flags: ["--no-native"],
      // 8.3: 0.14 × 0.13 = outside the protocol works, protocol tools BROKER_UNSUPPORTED (core stage 2+), no name refusal.
      //      0.14 × 0.12 = does not start (BROKER_TOO_OLD). This tree already answers BROKER_TOO_OLD (no /events on 0.12),
      //      so (master-cap decision, round 4) every FAIL of the row is spec, as long as BROKER_TOO_OLD shows up at all.
      expect: is012(v)
        ? { specRow: [/BROKER_TOO_OLD/, "8.3: 0.14 client refuses a 0.12 broker (BROKER_TOO_OLD)"] }
        : { pending: [[/BROKER_UNSUPPORTED/, "core stage 3 (design 8.5 step 6): protocol tools answer BROKER_UNSUPPORTED"]] },
    },
    {
      id: `old-client-new-broker@${v}`,
      what: `client package ${v} (node) ↔ new broker, driven by the new cli`,
      needs: need,
      env: () => ({ E2E_CLIENT_PKG_DIR: o.clientDir }),
      // 0.12 clients predate confirm_channel, which the full scenes need: connect, send and receive only (decision, round 4)
      flags: is012(v) ? ["--no-native", "--basic"] : ["--no-native"],
      expect: {}, // 8.3: works as today
    },
    // No old-protocol row: the served protocol package is only the broker's dependency (pinned to the broker's own
    // version), so "new broker + old protocol" does not happen in a release; with this tree still numbered 0.13.1
    // it made the --broker cli / scene 6 broker load the published 0.13.1 protocol and fail (round 3).
    ...(is012(v)
      ? []
      : [
          {
            id: `old-cli-new-client@${v}`,
            what: `cli ${v} driving the new client package (node) ↔ new broker`,
            needs: need,
            env: () => ({ E2E_CLI: o.cli }),
            flags: ["--no-native"],
            expect: {}, // 8.3: cli 0.13 × client package 0.14 works (6.3)
          },
        ]),
    {
      id: `fallback-old-new@${v}`,
      what: `fallback scenario: fallback F2 ${v}; fallback F1 and the resident mesh broker new (the other scenes all new)`,
      needs: need,
      env: () => ({ E2E_FALLBACK_BROKER_MAIN_B: o.broker }),
      flags: ["--no-native"],
      // 8.3: a fallback of 0.13 or older does not join the mesh (no announce, no `mesh` in the discovery reply);
      //      it still hands over and exits when a resident broker is found (fallback 3 = works).
      expect: { spec: [[/^FAIL fallback (1: F2 |2: )/, "8.3: a 0.13-or-older fallback does not join the mesh"]] },
    },
    {
      id: `mesh-old-new@${v}`,
      what: `mesh: broker A new, brokers B/C ${v}; the rest new`,
      needs: need,
      env: () => ({ E2E_MESH_BROKER_MAIN_B: o.broker }),
      flags: ["--no-native"],
      expect: {},
    },
  ];
}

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
  mkdirSync(HOME_DIR, { recursive: true });
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--cache", NPM_CACHE, ...specs], {
    cwd: dir,
    stdio: "inherit",
    env: { ...process.env, HOME: HOME_DIR, TMPDIR: TMP, npm_config_cache: NPM_CACHE, npm_config_update_notifier: "false" },
  });
}

function prepare(need) {
  if (need.startsWith("old:")) {
    const v = need.slice(4);
    const old = oldPaths(v);
    const have = () => existsSync(old.broker) && existsSync(old.cli) && existsSync(old.clientDir) && existsSync(old.protocolDir);
    if (!have()) {
      const pk = ["messenger", "messenger-broker", "messenger-client", "messenger-protocol"];
      try {
        npmInstall(oldDir(v), pk.map((p) => `@unagents/${p}@${v}`));
      } catch (e) {
        return `${v} install failed: ${e.message}`;
      }
    }
    return have() ? "" : `${v} packages not installed`;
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
    let err = "";
    p.stderr.setEncoding("utf8").on("data", (d) => {
      out += d;
      err += d;
    });
    p.on("close", (code) => {
      const m = out.match(/E2E (?:OK|FAILED): (\d+) passed, (\d+) failed/);
      // skipped scenes: only e2e-mcp.mjs log lines ("[e2e] <scene> skipped: ..."), not PASS/FAIL details or stderr that quote the word
      const skipped = out.split("\n").filter((l) => /^\[e2e\] .*\bskipped\b/.test(l)).length;
      const fails = out.split("\n").filter((l) => /^FAIL /.test(l));
      const ex = row.expect ?? {};
      const spec = [];
      const pending = [];
      const real = [];
      // specRow [re, why]: the whole row fails as the design says, provided some FAIL matches re (else all are real)
      const specRow = ex.specRow && fails.some((f) => ex.specRow[0].test(f)) ? ex.specRow[1] : null;
      for (const f of fails) {
        if (specRow) spec.push(`${f} [${specRow}]`);
        else if (ex.pendingRow) pending.push(`${f} [${ex.pendingRow}]`);
        else {
          const s = (ex.spec ?? []).find(([re]) => re.test(f));
          const pd = (ex.pending ?? []).find(([re]) => re.test(f));
          if (s) spec.push(`${f} [${s[1]}]`);
          else if (pd) pending.push(`${f} [${pd[1]}]`);
          else real.push(f);
        }
      }
      const aborted = !m;
      if (aborted && specRow) spec.push(`FAIL driver aborted (exit ${code}) [${specRow}]`);
      else if (aborted && (ex.pendingRow ? !fails.length : true)) (ex.pendingRow ? pending : real).push(`FAIL driver aborted (exit ${code})${ex.pendingRow ? ` [${ex.pendingRow}]` : ""}`);
      done({ id: row.id, code, passed: m ? Number(m[1]) : 0, failed: real.length, spec, pending, skipped, fails: real, aborted, stderrTail: aborted ? err.trim().split("\n").slice(-15).join("\n") : "", note: row.note });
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
  if (args.includes("--rows") && (!opt("--rows") || opt("--rows").startsWith("--"))) {
    console.error("--rows needs a value: --rows a,b,... (see --list)");
    process.exitCode = 2;
    return;
  }
  // dirs left by earlier layouts or other $E2E_OLD_VERSION values are not used by this run; say so (removal is the caller's)
  const stale = readdirSync(WORK).filter((d) => d === "old" || (d.startsWith("old-") && !OLD_VERSIONS.includes(d.slice(4))));
  if (stale.length) console.warn(`note: unused dirs in ${WORK}: ${stale.join(", ")} (remove them with the rest of .e2e-matrix/)`);
  const pick = opt("--rows")?.split(",");
  const unknown = (pick ?? []).filter((id) => !ROWS.some((r) => r.id === id));
  if (unknown.length) {
    console.error(`unknown row(s): ${unknown.join(", ")} (see --list)`);
    process.exitCode = 2;
    return;
  }
  const rows = pick ? ROWS.filter((r) => pick.includes(r.id)) : ROWS;
  // row i uses PORT_BASE + 100*i .. +45; keep below scripts/e2e-bun-compile.mjs (29901) and inside the port range
  const lastPort = PORT_BASE + 100 * (ROWS.length - 1) + 99;
  if (!Number.isInteger(PORT_BASE) || PORT_BASE < 1024 || (PORT_BASE <= 29901 && lastPort >= 29901) || lastPort > 65535) {
    console.error(`ports ${PORT_BASE}..${lastPort} (${ROWS.length} rows) overlap 29901 (e2e-bun-compile) or leave 1024..65535; set E2E_MATRIX_PORT_BASE or fewer E2E_OLD_VERSION`);
    process.exitCode = 2;
    return;
  }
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
  console.log("\nrow\tpassed\tfailed\tspec\tpending\tskipped(scenes)\tnote");
  for (const r of results) {
    if (r.skippedRow) console.log(`${r.id}\t-\t-\t-\t-\tROW\tROW SKIPPED: ${r.skippedRow}`);
    else console.log(`${r.id}\t${r.passed}\t${r.failed}\t${r.spec.length}\t${r.pending.length}\t${r.skipped}\t${[r.aborted ? `aborted (exit ${r.code})` : "", r.note ?? ""].filter(Boolean).join("; ")}`);
  }
  for (const r of results) for (const f of r.fails ?? []) console.log(`FAIL [${r.id}] ${f.trim()}`);
  for (const r of results) for (const f of r.spec ?? []) console.log(`SPEC [${r.id}] ${f.trim()}`);
  for (const r of results) for (const f of r.pending ?? []) console.log(`PENDING [${r.id}] ${f.trim()}`);
  for (const r of results) if (r.stderrTail) console.log(`STDERR [${r.id}] (aborted, last lines)\n${r.stderrTail}`);
  process.exitCode = results.some((r) => r.failed) ? 1 : 0;
}

main();
