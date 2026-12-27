/**
 * stdio host as a child process (design 4 章): unconfirmed tool calls answer CHANNEL_UNCONFIRMED,
 * re-send the confirm event each time, and the 3rd one ends the process with exit 3.
 * An older token still confirms.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseEnv, type McpTestClient, startBrokerPort, startClientProcess } from "./helpers.js";

let PORT = 0; // the OS picks it when the broker starts (beforeAll)
const TOKEN = "test-token";
const dir = mkdtempSync(join(tmpdir(), "am-client-confirm-"));

const env = {
  ...baseEnv(),
  AGENT_MESSENGER_HOST: "127.0.0.1",
  AGENT_MESSENGER_PORT: "0",
  AGENT_MESSENGER_BIND: "127.0.0.1",
  AGENT_MESSENGER_TOKEN: TOKEN,
  AGENT_MESSENGER_STATE: join(dir, "broker.json"),
  AGENT_MESSENGER_DISCOVERY: "off",
  AGENT_MESSENGER_CONFIG: join(dir, "no-config.json"),
};

let broker: ChildProcess;

const confirmTokens = (c: McpTestClient) =>
  c.notifications.map((n) => (n.params as { meta?: Record<string, string> }).meta).filter((m) => m?.kind === "confirm").map((m) => m!.token);

beforeAll(async () => {
  const started = await startBrokerPort(env);
  broker = started.proc;
  PORT = started.port;
  env.AGENT_MESSENGER_PORT = String(PORT);
});

afterAll(async () => {
  await new Promise<void>((r) => {
    broker.once("exit", () => r());
    broker.kill("SIGTERM");
  });
  rmSync(dir, { recursive: true, force: true });
});

describe("stdio host confirm gate (child process)", () => {
  it("3 unconfirmed calls: CHANNEL_UNCONFIRMED each time, confirm re-sent each time, then exit 3", async () => {
    const c = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "unconf" });
    await c.initialize();
    await c.waitFor(() => confirmTokens(c).length >= 1, 5000);
    expect(confirmTokens(c).length).toBe(1);
    for (let i = 1; i <= 3; i++) {
      const r = await c.callTool("list_peers", {});
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/^CHANNEL_UNCONFIRMED: /);
      await c.waitFor(() => confirmTokens(c).length >= 1 + i, 3000);
      expect(confirmTokens(c).length).toBe(1 + i);
    }
    const code = await Promise.race([c.exited, new Promise((r) => setTimeout(() => r("timeout"), 8000))]);
    expect(code).toBe(3);
    if (code === "timeout") c.proc.kill("SIGKILL");
  });

  it("an older token still confirms; tools work afterwards", async () => {
    const c = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "oldtok" });
    await c.initialize();
    await c.waitFor(() => confirmTokens(c).length >= 1, 5000);
    const r1 = await c.callTool("list_peers", {});
    expect(r1.isError).toBe(true);
    await c.waitFor(() => confirmTokens(c).length >= 2, 3000);
    const [first, second] = confirmTokens(c);
    expect(first).not.toBe(second);
    const ok = await c.callTool("confirm_channel", { token: first });
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse(ok.content[0].text)).toEqual({ ok: true, already: false });
    const lp = await c.callTool("list_peers", {});
    expect(lp.isError).toBeFalsy();
    expect(await c.close()).toBe(0);
  });
});
