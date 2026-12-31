// Protocol notice (#52): a message whose envelope is an event with tools is announced on /events with `protocol`
// (the protocol and its subject). The broker carries nothing else: no tool ids, no definitions in the notice.
import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { createEventDecoder, FEATURE_PROTOCOL_NOTICE, INVALID_ENVELOPE, type StreamEvent } from "@unagents/messenger-protocol";
import { startBroker, type BrokerHandle } from "../src/index.js";
import { checkEnvelope } from "../src/protocol.js";

const TOKEN = "notice-token";
const dirs: string[] = [];
const brokers: BrokerHandle[] = [];
const closers: (() => void)[] = [];

afterEach(async () => {
  while (closers.length) closers.pop()!();
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function boot() {
  const d = mkdtempSync(join(tmpdir(), "messenger-notice-"));
  dirs.push(d);
  const b = await startBroker({ port: 0, bind: "127.0.0.1", token: TOKEN, id: "notice-broker", stateFile: join(d, "broker.json"), discovery: false });
  brokers.push(b);
  const url = `http://127.0.0.1:${b.port}`;
  const post = async (path: string, body: unknown): Promise<any> => {
    const res = await fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) });
    return res.json();
  };
  const join_ = async (name: string, pid: number): Promise<string> => (await post("/register", { pid, hostname: "h", cwd: "/w", name })).id;
  return { b, url, post, join: join_ };
}

/** Open /events of a peer; `next` resolves with the first event (from where the last one ended) that matches. */
function open(port: number, id: string): Promise<{ next(pred: (e: StreamEvent) => boolean, ms?: number): Promise<StreamEvent> }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: `/events?id=${encodeURIComponent(id)}`, headers: { Authorization: `Bearer ${TOKEN}` } }, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`/events answered ${res.statusCode}`));
      const dec = createEventDecoder();
      const events: StreamEvent[] = [];
      let cursor = 0;
      res.on("data", (c: Buffer) => {
        for (const l of dec.push(new Uint8Array(c))) if (l.ok) events.push(l.event);
      });
      closers.push(() => req.destroy());
      resolve({
        async next(pred, ms = 3000) {
          const deadline = Date.now() + ms;
          for (;;) {
            while (cursor < events.length) {
              const e = events[cursor++]!;
              if (pred(e)) return e;
            }
            if (Date.now() > deadline) throw new Error(`no event in ${ms} ms (got ${JSON.stringify(events)})`);
            await new Promise((r) => setTimeout(r, 20));
          }
        },
      });
    });
    req.on("error", reject);
    req.end();
  });
}

const event = { v: 1, kind: "event", id: "e1", protocol: "demo", version: "1.2.0", tools: ["status", "confirm"] };

describe("checkEnvelope: tools (#52)", () => {
  test("an event keeps its tools", () => {
    expect(checkEnvelope({ ...event, extra: 1 })).toEqual({ ok: true, envelope: event });
  });

  test.each([
    ["tools on a call", { v: 1, kind: "call", id: "c1", protocol: "demo", tool: "status", tools: ["status"] }],
    ["tools on a list", { v: 1, kind: "list", id: "l1", protocol: "demo", tools: ["status"] }],
    ["not an array", { ...event, tools: "status" }],
    ["empty", { ...event, tools: [] }],
    ["bad id", { ...event, tools: ["a b"] }],
    ["not a string", { ...event, tools: [1] }],
    ["duplicate", { ...event, tools: ["status", "status"] }],
  ])("refuses: %s", (_why, env) => {
    const r = checkEnvelope(env);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.startsWith(INVALID_ENVELOPE)).toBe(true);
  });
});

describe("protocol notice on /events (#52)", () => {
  test("/health lists the feature", async () => {
    const { url } = await boot();
    const h = (await fetch(`${url}/health`).then((r) => r.json())) as { features: string[] };
    expect(h.features).toContain(FEATURE_PROTOCOL_NOTICE);
  });

  test("an event with tools: the notice names the protocol and the subject (the sender), and nothing of the tools", async () => {
    const { b, post, join } = await boot();
    const subject = await join("subject", 1);
    const receiver = await join("receiver", 2);
    const s = await open(b.port, receiver);
    const sent = await post("/send-message", { from_id: subject, from_name: "subject", to: "receiver", text: "task t1 is ready", mode: "pull", envelope: event });
    expect(sent.ok).toBe(true);
    const e = await s.next((x) => x.type === "message");
    expect(e).toEqual({
      type: "message",
      message_id: sent.message_id,
      mode: "pull",
      from_id: subject,
      from_name: "subject",
      protocol: { name: "demo", version: "1.2.0", subject_id: subject, subject_name: "subject" },
    });
    expect(JSON.stringify(e)).not.toContain("status");
  });

  test("the message itself still carries the tool ids in its envelope", async () => {
    const { post, join } = await boot();
    const subject = await join("subject", 1);
    const receiver = await join("receiver", 2);
    await post("/send-message", { from_id: subject, from_name: "subject", to: "receiver", text: "x", mode: "pull", envelope: event });
    // no stream is open, so the message is undelivered: /poll-messages hands it out
    const got = await post("/poll-messages", { id: receiver });
    expect(JSON.stringify(got)).toContain('"tools":["status","confirm"]');
  });

  test("ordinary notices have no protocol: a plain message, an event without tools, a list", async () => {
    const { b, post, join } = await boot();
    const subject = await join("subject", 1);
    const receiver = await join("receiver", 2);
    const s = await open(b.port, receiver);
    const bodies = [
      { text: "plain" },
      { text: "event", envelope: { v: 1, kind: "event", id: "e2", protocol: "demo" } },
      { text: "{}", envelope: { v: 1, kind: "list", id: "l1", protocol: "demo" } },
    ];
    for (const body of bodies) {
      const sent = await post("/send-message", { from_id: subject, from_name: "subject", to: "receiver", mode: "pull", ...body });
      expect(sent.ok).toBe(true);
      const e = await s.next((x) => x.type === "message");
      expect(e).toEqual({ type: "message", message_id: sent.message_id, mode: "pull", from_id: subject, from_name: "subject" });
    }
  });

  test("an event without a version: the notice has no version", async () => {
    const { b, post, join } = await boot();
    const subject = await join("subject", 1);
    const receiver = await join("receiver", 2);
    const s = await open(b.port, receiver);
    await post("/send-message", { from_id: subject, from_name: "subject", to: "receiver", text: "x", mode: "pull", envelope: { v: 1, kind: "event", id: "e3", protocol: "demo", tools: ["status"] } });
    const e = await s.next((x) => x.type === "message");
    expect((e as { protocol?: unknown }).protocol).toEqual({ name: "demo", subject_id: subject, subject_name: "subject" });
  });

  test("the broker asks the subject for nothing: no message for the subject after its offer was delivered", async () => {
    const { b, post, join } = await boot();
    const subject = await join("subject", 1);
    const receiver = await join("receiver", 2);
    const s = await open(b.port, receiver);
    await post("/send-message", { from_id: subject, from_name: "subject", to: "receiver", text: "x", mode: "pull", envelope: event });
    await s.next((x) => x.type === "message");
    const got = JSON.stringify(await post("/poll-messages", { id: subject }));
    expect(got).not.toContain("envelope");
    expect(got).not.toContain("demo");
  });
});
