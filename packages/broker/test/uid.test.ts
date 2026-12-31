/**
 * Issue #45: the broker makes a `uid` for every message it stores, persists it, and keeps it while the message is held
 * for a name. No sender (client or another broker) can name it.
 */
import { afterEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BrokerHandlers } from "../src/handlers.js";
import { BrokerState } from "../src/state.js";

const ROOT = fileURLToPath(new URL("../.test-tmp/", import.meta.url));
const dirs: string[] = [];
const UID = /^[0-9a-f]{32}$/;

function make(dir?: string) {
  mkdirSync(ROOT, { recursive: true });
  const d = dir ?? mkdtempSync(join(ROOT, "uid-"));
  if (!dir) dirs.push(d);
  const state = new BrokerState(join(d, "broker.json"));
  return { h: new BrokerHandlers(state, { id: "me" }), state, dir: d };
}
const reg = (h: BrokerHandlers, pid: number, name?: string) => (h.register({ pid, hostname: "h", cwd: "/", ...(name ? { name } : {}) }) as any).id as string;
const send = (h: BrokerHandlers, to: string, text: string, extra: Record<string, unknown> = {}) =>
  h.sendMessage({ from_id: "snd", from_name: "sender", to, text, ...extra } as any) as any;

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("message uid (#45)", () => {
  test("every stored message gets its own uid; /poll-messages returns it", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "one");
    send(h, "alice", "one");
    expect(state.messages).toHaveLength(2);
    const [u1, u2] = state.messages.map((m) => m.uid);
    expect(u1).toMatch(UID);
    expect(u2).toMatch(UID);
    expect(u1).not.toBe(u2);
    const polled = (h.pollMessages({ id: a }) as any).messages as { uid?: string }[];
    expect(polled.map((m) => m.uid)).toEqual([u1, u2]);
  });

  test("a uid given with /send-message is not taken", () => {
    const { h, state } = make();
    reg(h, 1, "alice");
    const wanted = "a".repeat(32);
    send(h, "alice", "x", { uid: wanted });
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]!.uid).toMatch(UID);
    expect(state.messages[0]!.uid).not.toBe(wanted);
  });

  test("held for the name and given to the next registration: the uid is unchanged", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    send(h, "alice", "hello");
    const uid = state.messages[0]!.uid;
    h.unregister({ id: a });
    expect(state.held).toHaveLength(1);
    expect(state.held[0]!.message.uid).toBe(uid);
    const b = reg(h, 2, "alice");
    const got = (h.pollMessages({ id: b }) as any).messages as { uid?: string; text: string }[];
    expect(got).toHaveLength(1);
    expect(got[0]!.text).toBe("hello");
    expect(got[0]!.uid).toBe(uid);
  });

  test("broker restart: the uid of a queued and of a held message is unchanged", () => {
    const first = make();
    reg(first.h, 1, "alice");
    const b = reg(first.h, 2, "bob");
    send(first.h, "alice", "queued");
    send(first.h, "bob", "held");
    first.h.unregister({ id: b });
    const queuedUid = first.state.messages[0]!.uid;
    const heldUid = first.state.held[0]!.message.uid;
    expect(queuedUid).toMatch(UID);
    expect(heldUid).toMatch(UID);
    first.state.saveNow();
    const second = make(first.dir);
    second.state.load();
    expect(second.state.messages.map((m) => m.uid)).toEqual([queuedUid]);
    expect(second.state.held.map((x) => x.message.uid)).toEqual([heldUid]);
  });

  test("a state file written before uid existed: load gives every message one, once, and saves it", () => {
    mkdirSync(ROOT, { recursive: true });
    const d = mkdtempSync(join(ROOT, "uid-"));
    dirs.push(d);
    const file = join(d, "broker.json");
    const m = (id: number, extra: Record<string, unknown> = {}) => ({ id, from_id: "s", from_name: "s", to_id: "p", text: `t${id}`, sent_at: "2026-12-01T00:00:00Z", delivered: 0, acknowledged: 0, ...extra });
    const kept = "c".repeat(32);
    writeFileSync(
      file,
      JSON.stringify({
        peers: [],
        messages: [m(1), m(2, { uid: "not-a-uid" }), m(3, { uid: kept })],
        nextMsgId: 5,
        held: [{ name: "alice", held_at: new Date().toISOString(), message: m(4) }],
      })
    );
    const state = new BrokerState(file);
    state.load();
    const uids = [...state.messages.map((x) => x.uid), state.held[0]!.message.uid];
    for (const u of uids) expect(u).toMatch(UID);
    expect(uids[2]).toBe(kept);
    expect(new Set(uids).size).toBe(4);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect([...saved.messages.map((x: any) => x.uid), saved.held[0].message.uid]).toEqual(uids);
    // a second load makes no new ones
    const again = new BrokerState(file);
    again.load();
    expect([...again.messages.map((x) => x.uid), again.held[0]!.message.uid]).toEqual(uids);
  });

  test("a message taken over from another broker (mesh) gets this broker's own uid", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    const theirs = "b".repeat(32);
    const accepted = h.meshAccept("other", [
      { id: 9, from_id: "x", from_name: "x", to_id: a, text: "m", sent_at: "2026-12-01T00:00:00Z", delivered: 0, acknowledged: 0, uid: theirs } as any,
    ]);
    expect(accepted).toEqual([9]);
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]!.uid).toMatch(UID);
    expect(state.messages[0]!.uid).not.toBe(theirs);
  });

  test("a message relayed by a fallback broker to a registered peer gets this broker's own uid", () => {
    const { h, state } = make();
    const a = reg(h, 1, "alice");
    const theirs = "d".repeat(32);
    const res = h.relayMessages({
      messages: [{ from_id: "x", from_name: "x", to_name: "alice", text: "r", sent_at: "2026-12-01T00:00:00Z", mesh_key: "k1", uid: theirs }],
    } as any) as any;
    expect(res.delivered).toBe(1);
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]!.uid).toMatch(UID);
    expect(state.messages[0]!.uid).not.toBe(theirs);
    const polled = (h.pollMessages({ id: a }) as any).messages as { uid?: string }[];
    expect(polled.map((m) => m.uid)).toEqual([state.messages[0]!.uid]);
  });

  test("a relayed message that waits for its name gets this broker's own uid when the name registers", () => {
    const { h, state } = make();
    const theirs = "e".repeat(32);
    const res = h.relayMessages({
      messages: [{ from_id: "x", from_name: "x", to_name: "alice", text: "later", sent_at: "2026-12-01T00:00:00Z", mesh_key: "k2", uid: theirs }],
    } as any) as any;
    expect(res.queued).toBe(1);
    expect(state.messages).toHaveLength(0);
    const a = reg(h, 1, "alice");
    const got = (h.pollMessages({ id: a }) as any).messages as { uid?: string; text: string }[];
    expect(got).toHaveLength(1);
    expect(got[0]!.text).toBe("later");
    expect(got[0]!.uid).toMatch(UID);
    expect(got[0]!.uid).not.toBe(theirs);
  });
});
