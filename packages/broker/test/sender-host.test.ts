import { afterEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrokerHandlers } from "../src/handlers.js";
import { BrokerState } from "../src/state.js";

const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];
function make() {
  mkdirSync(ROOT, { recursive: true });
  const d = mkdtempSync(join(ROOT, "sender-host-"));
  dirs.push(d);
  const state = new BrokerState(join(d, "broker.json"));
  return { h: new BrokerHandlers(state, { id: "me" }), state };
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

// 0.14.3 (A, b): the sender may unregister before the receiver looks it up; the message keeps the sender's host
describe("the message keeps the sender's host (known issue: no @host after the sender unregistered)", () => {
  test("a message sent by a registered peer carries from_hostname; it stays after the sender unregistered", () => {
    const { h, state } = make();
    const snd = (h.register({ pid: 1, hostname: "mini10", cwd: "/", name: "sender" }) as any).id as string;
    const rcv = (h.register({ pid: 2, hostname: "rhost", cwd: "/", name: "rcv" }) as any).id as string;
    (h.sendMessage({ from_id: snd, from_name: "sender", to: "rcv", text: "hi" }) as any);
    h.unregister({ id: snd });
    const got = (h.pollMessages({ id: rcv }) as any).messages;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ from_id: snd, from_name: "sender", from_hostname: "mini10" });
    expect(state.messages[0]).toMatchObject({ from_hostname: "mini10" });
  });

  test("a sender that is not a registered peer (cli) has no from_hostname", () => {
    const { h } = make();
    const rcv = (h.register({ pid: 2, hostname: "rhost", cwd: "/", name: "rcv" }) as any).id as string;
    (h.sendMessage({ from_id: "cli", to: "rcv", text: "hi" }) as any);
    const got = (h.pollMessages({ id: rcv }) as any).messages;
    expect(got[0].from_hostname).toBeUndefined();
  });
});
