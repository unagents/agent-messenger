/**
 * The session socket route is gone (design: channel push only): no session.ts, no socket keys in the config,
 * no SESSION_*_ENV / DELIVERY constants.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as clientConstants from "../../core/src/constants.js";
import { loadConfig } from "../../core/src/config.js";
import * as protocol from "@unagents/messenger-protocol";

describe("no session socket", () => {
  it("src/session.ts does not exist", () => {
    expect(existsSync(fileURLToPath(new URL("../src/session.ts", import.meta.url)))).toBe(false);
  });

  it("core/src/session.ts does not exist", () => {
    expect(existsSync(fileURLToPath(new URL("../../core/src/session.ts", import.meta.url)))).toBe(false);
  });

  it("the config has no sessionSocket / sessionToken / delivery", () => {
    const cfg = loadConfig({}) as unknown as Record<string, unknown>;
    expect(cfg).not.toHaveProperty("sessionSocket");
    expect(cfg).not.toHaveProperty("sessionToken");
    expect(cfg).not.toHaveProperty("delivery");
  });

  it("no SESSION_*_ENV or DELIVERY constant", () => {
    for (const k of Object.keys(clientConstants)) expect(k).not.toMatch(/^SESSION_.*_ENV$|DELIVERY/);
    const env = (protocol as unknown as { ENV: Record<string, string> }).ENV;
    expect(env).not.toHaveProperty("DELIVERY");
    for (const v of Object.values(env)) expect(v).not.toMatch(/MESSAGING_SOCKET|MESSAGING_TOKEN|DELIVERY/);
  });
});
