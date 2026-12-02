/**
 * The import boundary of core's src (design 6.5, settled form 110 (1)), a static check. core is published alone with zero
 * runtime dependencies, so packages/core/src may import only:
 *  - node built-ins (`node:*`),
 *  - relative paths that stay inside packages/core/src,
 *  - exactly `@unagents/messenger-protocol` (form 104 (1): the build aliases it to ../protocol/src/index.ts and inlines it,
 *    build.config.ts `alias` / `inlineDependencies`; the dist check below makes sure nothing of it is left as an import).
 * Not allowed: any other package (client, broker, nuxt, cli and their @unagents names, protocol's subpaths, third parties)
 * and any path into another workspace package's src or dist.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(here, "..");
const srcRoot = join(coreRoot, "src");
const distRoot = join(coreRoot, "dist");

function files(d: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) out.push(...files(p, ext));
    else if (ext.test(n)) out.push(p);
  }
  return out;
}

/** every module specifier: static import / export … from, side-effect import, dynamic import(), require() */
function specifiers(code: string): string[] {
  const out: string[] = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;
  for (let m = re.exec(code); m; m = re.exec(code)) out.push(m[1]);
  return out;
}

const PROTOCOL = "@unagents/messenger-protocol";

function violation(file: string, spec: string): string | null {
  if (spec.startsWith("node:")) return null;
  if (spec === PROTOCOL) return null;
  if (spec.startsWith(".")) {
    const target = resolve(dirname(file), spec);
    return target === srcRoot || target.startsWith(srcRoot + sep) ? null : `${spec} (leaves packages/core/src)`;
  }
  return `${spec} (a package core does not ship with)`;
}

describe("core src import boundary (form 110 (1))", () => {
  const srcFiles = files(srcRoot, /\.ts$/);

  it("finds the source files and their imports (the check is not empty)", () => {
    expect(srcFiles.length).toBeGreaterThan(10);
    const all = srcFiles.flatMap((f) => specifiers(readFileSync(f, "utf8")));
    expect(all).toContain(PROTOCOL);
    expect(all.some((s) => s.startsWith("node:"))).toBe(true);
    expect(all.some((s) => s.startsWith("./"))).toBe(true);
  });

  it("packages/core/src imports only node:*, its own files and @unagents/messenger-protocol", () => {
    const bad: string[] = [];
    for (const f of srcFiles) {
      for (const s of specifiers(readFileSync(f, "utf8"))) {
        const v = violation(f, s);
        if (v) bad.push(`${relative(coreRoot, f)}: ${v}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("the checker refuses the imports it must refuse", () => {
    const f = join(srcRoot, "messenger.ts");
    for (const s of [
      "@unagents/messenger",
      "@unagents/messenger-client",
      "@unagents/messenger-broker",
      "@unagents/messenger-nuxt",
      "@unagents/messenger-cli",
      "@unagents/messenger-protocol/src/index.js",
      "../../protocol/src/index.js",
      "../../protocol/dist/index.mjs",
      "../../client/src/client.js",
      "../../broker/src/index.js",
      "../../nuxt/src/module.js",
      "../../cli/src/index.js",
      "../dist/index.mjs",
      "zod",
      "fs",
    ]) {
      expect(violation(f, s), s).not.toBeNull();
    }
    expect(specifiers(`import type { A } from "x1";\nexport * from 'x2';\nimport "x3";\nawait import("x4");\nrequire("x5");`)).toEqual(["x1", "x2", "x3", "x4", "x5"]);
  });

  it("the built dist (.mjs and .d.ts / .d.mts) keeps no import of @unagents/messenger-protocol (inlined, form 104 (1)); needs `npm run build` first", () => {
    expect(existsSync(distRoot), "packages/core/dist is missing: run npm run build before the tests").toBe(true);
    const js = files(distRoot, /\.(mjs|d\.m?ts)$/);
    expect(js.length).toBeGreaterThan(0);
    const bad: string[] = [];
    for (const f of js) {
      for (const s of specifiers(readFileSync(f, "utf8"))) if (!s.startsWith("node:") && !s.startsWith(".")) bad.push(`${relative(coreRoot, f)}: ${s}`);
    }
    expect(bad).toEqual([]);
  });
});
