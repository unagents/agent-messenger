import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBroker, type BrokerHandle } from "../src/index.js";

const TOKEN = "test-token";
const dirs: string[] = [];
const brokers: BrokerHandle[] = [];
afterEach(async () => {
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function boot() {
  const d = mkdtempSync(join(tmpdir(), "messenger-sender-host-"));
  dirs.push(d);
  const b = await startBroker({ port: 0, bind: "127.0.0.1", token: TOKEN, id: "t", stateFile: join(d, "broker.json"), discovery: false });
  brokers.push(b);
  return async (path: string, body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${b.port}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
    });
    return (await res.json()) as any;
  };
}

// 0.14.3 (B, b): the sender may unregister before the receiver looks it up; the message keeps the sender's host
describe("the message keeps the sender's host", () => {
  test("a registered sender's host is in the message and stays after it unregistered", async () => {
    const post = await boot();
    const snd = await post("/register", { pid: 1, hostname: "mini10", cwd: "/", name: "sender" });
    const rcv = await post("/register", { pid: 2, hostname: "rhost", cwd: "/", name: "rcv" });
    expect((await post("/send-message", { from_id: snd.id, from_name: "sender", to: "rcv", text: "hi" })).ok).toBe(true);
    await post("/unregister", { id: snd.id });
    const got = (await post("/poll-messages", { id: rcv.id })).messages;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ from_id: snd.id, from_name: "sender", from_hostname: "mini10" });
  });

  test("the cli sender has no from_hostname", async () => {
    const post = await boot();
    const rcv = await post("/register", { pid: 2, hostname: "rhost", cwd: "/", name: "rcv" });
    await post("/send-message", { from_id: "cli", to: "rcv", text: "hi" });
    expect((await post("/poll-messages", { id: rcv.id })).messages[0].from_hostname).toBeUndefined();
  });
});
