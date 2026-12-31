/**
 * Peer watch (client side) with a fake broker: request shapes of /watch and /unwatch, send_message
 * await_reply, an older broker without the routes, and the peer_down message (notice + check_messages).
 */
import { describe, expect, it } from "vitest";
import { createInbox, type InboundMessage, type Notifier } from "../../core/src/inbox.js";
import { createPeerState } from "../../core/src/peer.js";
import { peerDownNotice } from "../../core/src/peer-watch.js";
import { createToolRegistry } from "../../core/src/tools/registry.js";

type Handler = (body: Record<string, unknown>) => unknown;

function fakeBroker(routes: Record<string, Handler>) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const broker = {
    async post(path: string, body: Record<string, unknown>) {
      calls.push({ path, body });
      const h = routes[path];
      // same text as BrokerClient.post for a non-2xx answer of a broker without the route
      if (!h) throw new Error(`Broker error (${path}): 404 {"error":"not found"}`);
      return h(body);
    },
  };
  return { broker: broker as never, calls };
}

function setup(routes: Record<string, Handler>, notifier?: Notifier) {
  const { broker, calls } = fakeBroker(routes);
  const peer = createPeerState({ name: "me", hostname: "h", cwd: "/w" });
  peer.id = "me-id";
  const inbox = createInbox({ broker, peer, log: () => {}, notifier });
  const registry = createToolRegistry({ broker, peer, inbox });
  return { registry, calls, inbox };
}

const SEND = () => ({ ok: true, to_id: "b-id", to_name: "bob", message_id: 1 });
const WATCH = () => ({ ok: true, target_id: "b-id", target_name: "bob" });

describe("watch_peer / unwatch_peer", () => {
  it("watch_peer posts {id, target} to /watch", async () => {
    const { registry, calls } = setup({ "/watch": WATCH });
    const r = await registry.call("watch_peer", { to: "bob" });
    expect(calls).toEqual([{ path: "/watch", body: { id: "me-id", target: "bob" } }]);
    expect(r.isError).toBeUndefined();
    expect(r.content[0].text).toContain("bob (b-id)");
    expect(r.content[0].text).toContain("peer down");
  });

  it("watch_peer answers the broker error for an unknown peer", async () => {
    const { registry } = setup({ "/watch": () => ({ ok: false, error: 'Peer "x" not found (no id or name matches)' }) });
    const r = await registry.call("watch_peer", { to: "x" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe('Failed to watch: Peer "x" not found (no id or name matches)');
  });

  it("unwatch_peer posts {id, target} to /unwatch and shows the count", async () => {
    const { registry, calls } = setup({ "/unwatch": () => ({ ok: true, removed: 1 }) });
    const r = await registry.call("unwatch_peer", { to: "bob" });
    expect(calls).toEqual([{ path: "/unwatch", body: { id: "me-id", target: "bob" } }]);
    expect(r.content[0].text).toBe("Unwatched bob (removed: 1).");
  });

  it("an older broker (no /watch, /unwatch) gives a clear error, no throw", async () => {
    const { registry } = setup({});
    const w = await registry.call("watch_peer", { to: "bob" });
    expect(w.isError).toBe(true);
    expect(w.content[0].text).toContain("does not support /watch");
    const u = await registry.call("unwatch_peer", { to: "bob" });
    expect(u.isError).toBe(true);
    expect(u.content[0].text).toContain("does not support /unwatch");
  });
});

describe("send_message await_reply", () => {
  it("default false: no /watch", async () => {
    const { registry, calls } = setup({ "/send-message": SEND, "/watch": WATCH });
    await registry.call("send_message", { to: "bob", message: "hi" });
    expect(calls.map((c) => c.path)).toEqual(["/send-message"]);
  });

  it("true: /watch after a successful send, with the resolved receiver id", async () => {
    const { registry, calls } = setup({ "/send-message": SEND, "/watch": WATCH });
    const r = await registry.call("send_message", { to: "bob", message: "hi", await_reply: true });
    expect(calls.map((c) => c.path)).toEqual(["/send-message", "/watch"]);
    expect(calls[1].body).toEqual({ id: "me-id", target: "b-id" });
    expect(r.isError).toBeUndefined();
    expect(r.content[0].text).toContain("Message sent to bob (b-id)");
    expect(r.content[0].text).toContain("Watching bob (b-id)");
  });

  it("send failed: no /watch", async () => {
    const { registry, calls } = setup({ "/send-message": () => ({ ok: false, error: "nope" }), "/watch": WATCH });
    const r = await registry.call("send_message", { to: "bob", message: "hi", await_reply: true });
    expect(calls.map((c) => c.path)).toEqual(["/send-message"]);
    expect(r.isError).toBe(true);
  });

  it("watch failed (older broker): says both that it was sent and that the watch failed", async () => {
    const { registry } = setup({ "/send-message": SEND });
    const r = await registry.call("send_message", { to: "bob", message: "hi", await_reply: true });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Message sent to bob (b-id)");
    expect(r.content[0].text).toContain("await_reply failed (the message was sent)");
    expect(r.content[0].text).toContain("does not support /watch");
  });

  it("rejects a non-boolean await_reply", async () => {
    const { registry, calls } = setup({ "/send-message": SEND });
    const r = await registry.call("send_message", { to: "bob", message: "hi", await_reply: 1 });
    expect(r.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe("peer_down message", () => {
  const body = (reason: string) => JSON.stringify({ reason, target_id: "b-id", target_name: "bob", last_seen: "2026-12-01T00:00:00Z" });

  it("notice text names the sender and the reason", () => {
    expect(peerDownNotice("bob@h2", body("timeout"))).toBe("[agent-messenger] peer down（from bob@h2）: heartbeat が途絶えた（timeout）");
    expect(peerDownNotice("bob@h2", body("unregistered"))).toBe("[agent-messenger] peer down（from bob@h2）: 相手が登録を解除した（unregistered）");
  });

  it("poll gives a one-line peer down notice (no unread notice), and check_messages does not keep it (like ping)", async () => {
    const seen: string[] = [];
    const notifier: Notifier = {
      async unread(_l: InboundMessage, n: number) {
        seen.push(`unread ${n}`);
        return true;
      },
      async ping() {
        seen.push("ping");
      },
      async push() {
        return true;
      },
      async peerDown(e: InboundMessage) {
        seen.push(peerDownNotice(e.from_name || e.from_id, e.text));
      },
    };
    const msg = { id: 7, from_id: "b-id", from_name: "bob", to_id: "me-id", text: body("timeout"), mode: "peer_down", sent_at: "t" };
    let pending: unknown[] = [];
    // poll(true) is what the stdio host runs every tick
    const s = setupInbox(notifier, () => {
      const m = pending;
      pending = [];
      return m;
    });
    pending = [msg];
    await s.inbox.poll(true);
    expect(seen).toEqual(["[agent-messenger] peer down（from bob）: heartbeat が途絶えた（timeout）"]);
    const r = await s.registry.call("check_messages", {});
    expect(r.content[0].text).not.toContain("peer down");
    expect(seen).toHaveLength(1);
  });

  it("poll(false) still gives the peer down notice, and a later unread notice does not count it", async () => {
    const seen: string[] = [];
    const notifier: Notifier = {
      async unread(_l: InboundMessage, n: number) {
        seen.push(`unread ${n}`);
        return true;
      },
      async ping() {
        seen.push("ping");
      },
      async push() {
        return true;
      },
      async peerDown(e: InboundMessage) {
        seen.push(peerDownNotice(e.from_name || e.from_id, e.text));
      },
    };
    let pending: unknown[] = [];
    const s = setupInbox(notifier, () => {
      const m = pending;
      pending = [];
      return m;
    });
    pending = [{ id: 7, from_id: "b-id", from_name: "bob", to_id: "me-id", text: body("timeout"), mode: "peer_down", sent_at: "t" }];
    await s.inbox.poll(false);
    expect(seen).toEqual(["[agent-messenger] peer down（from bob）: heartbeat が途絶えた（timeout）"]);
    pending = [{ id: 8, from_id: "c-id", from_name: "carol", to_id: "me-id", text: "hello", mode: "pull", sent_at: "t" }];
    await s.inbox.poll(true);
    expect(seen).toEqual(["[agent-messenger] peer down（from bob）: heartbeat が途絶えた（timeout）", "unread 1"]);
  });
});

function setupInbox(notifier: Notifier, next: () => unknown[]) {
  return setup(
    {
      "/poll-messages": () => ({ messages: next() }),
      "/list-peers": () => [],
      "/get-buffered-messages": () => ({ messages: [] }),
      "/acknowledge-messages": () => ({ ok: true }),
    },
    notifier
  );
}
