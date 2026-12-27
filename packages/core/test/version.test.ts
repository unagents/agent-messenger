import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";

describe("core version", () => {
  it("VERSION matches core package.json, and core is publishable", () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { version: string; private?: boolean };
    expect(VERSION).toBe(pkg.version);
    expect(pkg.private).toBeUndefined();
  });
});
