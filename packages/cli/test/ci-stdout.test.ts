/**
 * Regression for Issue #11 (2.1): with CI set, consola (used by citty for --help / --version / usage)
 * switches to BasicReporter and prefixes every line with "[log] ". Contract: `--version` stdout is the
 * version only (+ "\n"), stderr empty; `--help` stdout has no reporter prefix.
 */
import { readdirSync, rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/index.js";
import type { MockRegistry } from "./helpers.js";
import { cliEnv, runCli, tmp } from "./helpers.js";

const SUBCOMMANDS = ["mcp", "web", "broker", "status", "peers", "send", "discover"];

const CASES: Array<{ label: string; ci: string | undefined }> = [
  { label: 'CI="1"', ci: "1" },
  { label: 'CI="true"', ci: "true" },
  { label: "CI unset", ci: undefined },
];

function makeEnv(pkgs: string, ci: string | undefined): Record<string, string | undefined> {
  const registry = { url: "http://127.0.0.1:1/", requests: [] } as unknown as MockRegistry;
  const env = cliEnv(registry, pkgs, ci === undefined ? {} : { CI: ci });
  if (ci === undefined) delete env.CI;
  return env;
}

describe.each(CASES)("stdout contract ($label)", ({ ci }) => {
  it("--version: exit 0, stdout is exactly VERSION + newline, stderr empty", async () => {
    const pkgs = tmp("am-cli-ci-pkgs-");
    try {
      const r = await runCli(["--version"], makeEnv(pkgs, ci));
      expect(r.status).toBe(0);
      expect(r.stdout).toBe(VERSION + "\n");
      expect(r.stderr).toBe("");
      expect(readdirSync(pkgs)).toHaveLength(0);
    } finally {
      rmSync(pkgs, { recursive: true, force: true });
    }
  });

  it("--help: exit 0, no reporter prefix on any stdout line, lists USAGE and all sub-commands", async () => {
    const pkgs = tmp("am-cli-ci-pkgs-");
    try {
      const r = await runCli(["--help"], makeEnv(pkgs, ci));
      expect(r.status).toBe(0);
      for (const line of r.stdout.split("\n")) {
        expect(line).not.toMatch(/^\[log\]/);
        expect(line).not.toMatch(/^\[/);
      }
      expect(r.stdout).toMatch(/USAGE/);
      for (const c of SUBCOMMANDS) expect(r.stdout).toMatch(new RegExp(`\\b${c}\\b`));
      expect(readdirSync(pkgs)).toHaveLength(0);
    } finally {
      rmSync(pkgs, { recursive: true, force: true });
    }
  });

  it("nosuchcommand: exit 1, cache dir stays empty", async () => {
    const pkgs = tmp("am-cli-ci-pkgs-");
    try {
      const r = await runCli(["nosuchcommand"], makeEnv(pkgs, ci));
      expect(r.status).toBe(1);
      expect(readdirSync(pkgs)).toHaveLength(0);
    } finally {
      rmSync(pkgs, { recursive: true, force: true });
    }
  });
});
