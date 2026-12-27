/**
 * send_message delivery "pull" (default): the session receives only a kind=unread channel
 * event (no message text); the text stays at the broker until check_messages.
 * send_ping: a kind=ping channel event, never in check_messages.
 * Before confirm_channel nothing but kind=confirm goes out (design 4 章).
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseEnv, type McpTestClient, sleep, startBrokerPort, startClientProcess } from "./helpers.js";

let PORT = 0; // the OS picks it when the broker starts (beforeAll)
const TOKEN = "test-token";
const dir = mkdtempSync(join(tmpdir(), "am-client-pull-"));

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

async function post<T = any>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return res.json() as Promise<T>;
}

type Ev = { content: string; meta: Record<string, string> };
/** channel events of one kind, in arrival order */
function events(c: McpTestClient, kind: string): Ev[] {
  return c.notifications.map((n) => n.params as Ev).filter((p) => p?.meta?.kind === kind);
}

beforeAll(async () => {
  const started = await startBrokerPort(env);
  broker = started.proc;
  PORT = started.port;
  env.AGENT_MESSENGER_PORT = String(PORT);
});

afterAll(async () => {
  // wait for the broker to flush its state file before removing the directory
  await new Promise<void>((r) => {
    broker.once("exit", () => r());
    broker.kill("SIGTERM");
  });
  rmSync(dir, { recursive: true, force: true });
});

describe("delivery=pull (default) and send_ping", () => {
  it("one kind=unread event per new message set; check_messages returns the text and stops the events", async () => {
    const cap = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "cap-pull" });
    await cap.initialize();
    await cap.confirm();
    const master = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "master-pull" });
    await master.initialize();
    await master.confirm();

    // 1st message → exactly one unread event, no text
    await master.callTool("send_message", { to: "cap-pull", message: "secret body one" });
    await cap.waitFor(() => events(cap, "unread").length >= 1, 5000);
    const u = () => events(cap, "unread");
    expect(u()[0].content).toMatch(/^未読 1 件（最新 #\d+・.+・通知 \d+）。check_messages で読む$/);
    expect(u()[0].meta).toMatchObject({ kind: "unread", count: "1", from_name: "master-pull" });
    expect(JSON.stringify(u()[0])).not.toMatch(/secret body/);
    expect(events(cap, "message").length, "no message event").toBe(0);

    // the same message does not produce another event
    await sleep(2500);
    expect(u().length).toBe(1);

    // 2nd message → the event is renewed with the unread total
    await master.callTool("send_message", { to: "cap-pull", message: "secret body two", delivery: "pull" });
    await cap.waitFor(() => u().length >= 2, 5000);
    expect(u()[1].content).toMatch(/^未読 2 件（最新 #\d+・.+・通知 \d+）。check_messages で読む$/);
    expect(u()[1].content).not.toBe(u()[0].content);
    expect(u()[1].meta.count).toBe("2");
    expect(JSON.stringify(u()[1])).not.toMatch(/secret body/);

    // check_messages returns both texts (not acknowledged before this call)
    const cm = await cap.callTool("check_messages", {});
    expect(cm.content[0].text).toMatch(/^2 message\(s\):\n\n/);
    expect(cm.content[0].text).toMatch(/From master-pull \(\w+\)@\S+ at .*:\nsecret body one\n\n---\n\nFrom master-pull \(\w+\)@\S+ at .*:\nsecret body two$/s);

    // afterwards it stays quiet and nothing is left
    await sleep(2500);
    expect(u().length).toBe(2);
    const again = await cap.callTool("check_messages", {});
    expect(again.content[0].text).toMatch(/No new messages/);

    await cap.close();
    await master.close();
  });

  it("before confirm: pull, ping and peer_down are not shown; after confirm_channel they arrive (unread, ping, peer_down)", async () => {
    const cap = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "cap-pre" });
    await cap.initialize();
    const master = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "master-pre" });
    await master.initialize();
    await master.confirm();
    const doomed = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "doomed-pre" });
    await doomed.initialize();

    const peers = await post<{ id: string; name: string }[]>("/list-peers", { scope: "all", cwd: "/", git_root: null });
    const capId = peers.find((p) => p.name === "cap-pre")!.id;
    // cap's own tools are gated before confirm: ask the broker directly to watch doomed-pre for cap
    const w = await post<{ ok?: boolean }>("/watch", { id: capId, target: "doomed-pre" });
    expect(w.ok).toBe(true);

    await master.callTool("send_message", { to: "cap-pre", message: "pre secret" });
    await master.callTool("send_ping", { to: "cap-pre", subject: "pre-ping" });
    await doomed.close();

    await sleep(2500);
    const kinds = () => cap.notifications.map((n) => (n.params as Ev).meta?.kind);
    expect(kinds().every((k) => k === "confirm"), `only confirm before confirm_channel: ${kinds().join(",")}`).toBe(true);

    const r = await cap.confirm();
    expect(r.isError).toBeFalsy();
    await cap.waitFor(() => events(cap, "unread").length > 0 && events(cap, "ping").length > 0 && events(cap, "peer_down").length > 0, 5000);
    expect(events(cap, "unread")[0].meta).toMatchObject({ count: "1", from_name: "master-pre" });
    expect(JSON.stringify(events(cap, "unread")[0])).not.toMatch(/pre secret/);
    expect(events(cap, "ping")[0].meta.from_name).toBe("master-pre");
    expect(events(cap, "peer_down")[0].meta.peer_name).toBe("doomed-pre");
    expect(events(cap, "message").length).toBe(0);

    const cm = await cap.callTool("check_messages", {});
    // the peer_down went out on the channel: like ping, it is not kept for check_messages (as in peer-watch.test.ts)
    expect(cm.content[0].text).toMatch(/^1 message\(s\):\n\nFrom master-pre .*:\npre secret/s);
    expect(cm.content[0].text).not.toMatch(/peer down/);
    await cap.close();
    await master.close();
  });

  it("send_ping: one kind=ping event with the sender, acknowledged, not in check_messages", async () => {
    const cap = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "cap-ping" });
    await cap.initialize();
    await cap.confirm();
    const worker = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "worker-ping" });
    await worker.initialize();
    await worker.confirm();

    const r = await worker.callTool("send_ping", { to: "cap-ping" });
    expect(r.content[0].text).toMatch(/^Ping sent to cap-ping/);
    const pings = () => events(cap, "ping");
    await cap.waitFor(() => pings().length >= 1, 5000);
    expect(pings().length).toBe(1);
    expect(pings()[0].meta.from_name).toBe("worker-ping");

    // no unread event follows and nothing is left to read
    await sleep(2500);
    expect(pings().length).toBe(1);
    expect(events(cap, "unread").length).toBe(0);
    const cm = await cap.callTool("check_messages", {});
    expect(cm.content[0].text).toMatch(/No new messages/);

    // a second ping with a subject carries it as the content
    await worker.callTool("send_ping", { to: "cap-ping", subject: "task-42 crawl" });
    await cap.waitFor(() => pings().length >= 2, 5000);
    expect(pings()[1].content).toBe("task-42 crawl");
    const cm2 = await cap.callTool("check_messages", {});
    expect(cm2.content[0].text).toMatch(/No new messages/);

    const bad = await worker.callTool("send_ping", { to: "nobody" });
    expect(bad.isError).toBe(true);

    await cap.close();
    await worker.close();
  });

  it("send_message rejects an unknown delivery", async () => {
    const a = await startClientProcess({ ...env, AGENT_MESSENGER_NAME: "deliv-a" });
    await a.initialize();
    await a.confirm();
    const r = await a.callTool("send_message", { to: "deliv-a", message: "x", delivery: "loud" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Invalid delivery: loud/);
    await a.close();
  });
});
