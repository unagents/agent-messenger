/**
 * msg-hold (tasks 4.1): the core against a fake broker that holds the unread messages of a peer it forgot, and a fake
 * clock. The heartbeat gets `unknown peer`, the core registers again under the same name, and what was left comes back
 * with its id, its sender's id, its sent_at and its text unchanged; a core without a name gets nothing of it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentMessenger, loadConfig } from "../src/index.js";
import { cfgEnv, eventsServer, fakeBroker, noLog, until } from "./helpers/fake-broker.js";
import type { LogEntry } from "./helpers/fake-broker.js";

type Msg = { id: number; from_id: string; from_name: string; text: string; sent_at: string; mode: "pull" };

/** Just enough of the broker: peers by id, the unread messages of a name, `forget` = the broker drops a peer and holds its unread. */
function heldBroker() {
  const peers = new Map<string, { name: string }>();
  const inbox = new Map<string, Msg[]>(); // by peer id
  const held = new Map<string, Msg[]>(); // by name
  let n = 0;
  return {
    peers,
    held,
    deposit(to: string, m: Msg) {
      inbox.set(to, [...(inbox.get(to) ?? []), m]);
    },
    forget(id: string) {
      const p = peers.get(id)!;
      peers.delete(id);
      const rest = inbox.get(id) ?? [];
      inbox.delete(id);
      if (p.name) held.set(p.name, [...(held.get(p.name) ?? []), ...rest]);
    },
    answers: {
      "/register": (body: { name?: string }) => {
        const id = `p${++n}`;
        const name = body.name ?? "";
        peers.set(id, { name });
        if (name && held.has(name)) {
          inbox.set(id, held.get(name)!);
          held.delete(name);
        }
        return { id };
      },
      "/heartbeat": (body: { id: string }) => (peers.has(body.id) ? { ok: true } : { ok: false, error: "unknown peer (re-register)" }),
      "/poll-messages": (body: { id: string }) => ({ messages: inbox.get(body.id) ?? [] }),
    },
  };
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const c of cleanups.splice(0)) await c();
});

async function connected(hb: ReturnType<typeof heldBroker>, name: string | undefined) {
  const log: LogEntry[] = [];
  const srv = await eventsServer(log);
  const b = fakeBroker(srv.url, log, hb.answers);
  const config = { ...loadConfig(cfgEnv), heartbeatIntervalMs: 1000 };
  const m = new AgentMessenger({ env: cfgEnv, log: noLog, name, config, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 600_000 } });
  cleanups.push(async () => {
    await m.close();
    await srv.close();
  });
  await m.connect();
  return { m, b };
}

describe("msg-hold 4.1: a core the broker forgot registers again and gets its unread back", () => {
  it("heartbeat -> unknown peer -> register under the same name: the held message comes back with id, from_id, sent_at, text", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const hb = heldBroker();
    const { m, b } = await connected(hb, "alice");
    const first = m.peer.id as string;
    const sent: Msg = { id: 41, from_id: "s9", from_name: "sender", text: "hello again", sent_at: "2026-12-01T01:02:03.000Z", mode: "pull" };
    hb.deposit(first, sent);
    hb.forget(first); // the broker lets go of the peer (stale or unregistered): the unread is held for the name "alice"
    expect(hb.held.get("alice")).toEqual([sent]);
    await vi.advanceTimersByTimeAsync(1000); // a heartbeat tick
    await until(() => m.peer.id !== first);
    expect(b.routes().filter((r) => r === "/register")).toHaveLength(2);
    expect(hb.held.get("alice")).toBeUndefined();
    const got = await m.checkMessages();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: 41, from_id: "s9", from_name: "sender", text: "hello again", sent_at: "2026-12-01T01:02:03.000Z" });
  });

  it("a core without a name does not get what is held for a name", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const hb = heldBroker();
    const a = await connected(hb, "alice");
    const aliceId = a.m.peer.id as string;
    hb.deposit(aliceId, { id: 7, from_id: "s9", from_name: "sender", text: "for alice", sent_at: "2026-12-01T01:02:03.000Z", mode: "pull" });
    hb.forget(aliceId);
    const anon = await connected(hb, undefined);
    expect(hb.held.get("alice")).toHaveLength(1);
    expect(await anon.m.checkMessages()).toEqual([]);
    expect(hb.held.get("alice")).toHaveLength(1);
  });
});
