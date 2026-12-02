import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PUSH_BODY_MAX_CHARS, PUSH_BODY_TOO_LONG, pushBodyError } from "@unagents/messenger-protocol";
import { startBroker, type BrokerHandle, type BrokerStateFile } from "../src/index.js";

const TOKEN = "test-token";
const dirs: string[] = [];
const brokers: BrokerHandle[] = [];

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), "messenger-push-limit-"));
  dirs.push(dir);
  const stateFile = join(dir, "broker.json");
  const b = await startBroker({ port: 0, bind: "127.0.0.1", token: TOKEN, id: "test-broker", stateFile, discovery: false });
  brokers.push(b);
  const url = `http://127.0.0.1:${b.port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  const a = (await post("/register", { pid: 1, hostname: "h", cwd: "/a", name: "alpha" })).json;
  const poll = async () => (await post("/poll-messages", { id: a.id })).json.messages as { mode: string; text: string }[];
  return { b, post, poll, stateFile };
}

afterEach(async () => {
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("push body limit (0.13.1)", () => {
  test("limit is 500 code points", () => {
    expect(PUSH_BODY_MAX_CHARS).toBe(500);
    expect(PUSH_BODY_TOO_LONG).toBe("PUSH_BODY_TOO_LONG");
  });

  test("a 500-character push is delivered", async () => {
    const { post, poll } = await boot();
    const r = await post("/send-message", { from_id: "cli", to: "alpha", text: "a".repeat(500), mode: "push" });
    expect(r.json.ok).toBe(true);
    const got = await poll();
    expect(got.map((m) => [m.mode, m.text.length])).toEqual([["push", 500]]);
  });

  test("a 501-character push is refused and nothing is stored", async () => {
    const { b, post, poll, stateFile } = await boot();
    const r = await post("/send-message", { from_id: "cli", to: "alpha", text: "a".repeat(501), mode: "push" });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: false, code: "PUSH_BODY_TOO_LONG", error: pushBodyError("push", "a".repeat(501)) });
    expect(r.json.error).toContain("501");
    expect(r.json.error).toContain("500");
    expect(r.json.error).toContain('"pull"');
    expect(await poll()).toEqual([]);
    expect((await post("/get-buffered-messages", { id: (await post("/list-peers", { scope: "all" })).json[0].id })).json.messages).toEqual([]);
    await b.close();
    brokers.length = 0;
    const state = JSON.parse(readFileSync(stateFile, "utf8")) as BrokerStateFile;
    expect(state.messages).toEqual([]);
  });

  test("pull has no limit (10000 characters)", async () => {
    const { post, poll } = await boot();
    const r = await post("/send-message", { from_id: "cli", to: "alpha", text: "a".repeat(10000), mode: "pull" });
    expect(r.json.ok).toBe(true);
    const r2 = await post("/send-message", { from_id: "cli", to: "alpha", text: "b".repeat(10000) });
    expect(r2.json.ok).toBe(true);
    expect((await poll()).map((m) => [m.mode, m.text.length])).toEqual([["pull", 10000], ["pull", 10000]]);
  });

  test("500 Japanese characters are delivered, 501 refused", async () => {
    const { post, poll } = await boot();
    expect((await post("/send-message", { from_id: "cli", to: "alpha", text: "あ".repeat(500), mode: "push" })).json.ok).toBe(true);
    const r = await post("/send-message", { from_id: "cli", to: "alpha", text: "あ".repeat(501), mode: "push" });
    expect(r.json.code).toBe("PUSH_BODY_TOO_LONG");
    expect((await poll()).map((m) => m.text)).toEqual(["あ".repeat(500)]);
  });

  test("a surrogate-pair emoji counts as 1 character", async () => {
    const { post, poll } = await boot();
    const emoji = "😀".repeat(500);
    expect(emoji.length).toBe(1000);
    expect((await post("/send-message", { from_id: "cli", to: "alpha", text: emoji, mode: "push" })).json.ok).toBe(true);
    const r = await post("/send-message", { from_id: "cli", to: "alpha", text: emoji + "😀", mode: "push" });
    expect(r.json.code).toBe("PUSH_BODY_TOO_LONG");
    expect(r.json.error).toContain("501 characters");
    expect((await poll()).map((m) => m.text)).toEqual([emoji]);
  });
});
