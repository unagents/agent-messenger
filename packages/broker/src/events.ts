import type { ServerResponse } from "node:http";
import { encodeEvent, EVENTS_CONTENT_TYPE, KEEPALIVE_INTERVAL_MS, type ByeReason, type Message, type StreamEvent } from "@unagents/messenger-protocol";
import type { BrokerHandlers } from "./handlers.js";
import { log } from "./log.js";

export interface EventHubOptions {
  id: string;
  version: string;
  /** Keepalive interval (default `KEEPALIVE_INTERVAL_MS`; tests shorten it). */
  keepaliveMs?: number;
}

interface Conn {
  res: ServerResponse;
  timer: NodeJS.Timeout;
}

/**
 * `/events` streams (design channel-push.md 3 章, 5.3): one open stream per peer id.
 * A second stream of the same id gets the first one `bye(replaced)`; a closed stream leaves the table and flags the peer
 * as disconnected (the peer stays; the handlers' sweep drops it when the flag is left `HEARTBEAT_TIMEOUT_MS`).
 */
export class EventHub {
  private readonly conns = new Map<string, Conn>();
  private handlers: BrokerHandlers | null = null;
  readonly keepaliveMs: number;

  constructor(private readonly opts: EventHubOptions) {
    this.keepaliveMs = opts.keepaliveMs ?? KEEPALIVE_INTERVAL_MS;
  }

  /** Set after the handlers exist (they call `notify` through `onQueued`). */
  attach(handlers: BrokerHandlers): void {
    this.handlers = handlers;
  }

  /** Number of open streams. */
  get size(): number {
    return this.conns.size;
  }

  /** Take over `res` as the stream of `id` (the peer is known). Writes the header, `hello`, and the undelivered messages. */
  open(id: string, res: ServerResponse): void {
    const h = this.handlers!;
    const old = this.conns.get(id);
    if (old) this.end(id, old, "replaced");
    res.writeHead(200, { "Content-Type": EVENTS_CONTENT_TYPE, Connection: "close", "Cache-Control": "no-store" });
    res.socket?.setNoDelay(true);
    const conn: Conn = {
      res,
      timer: setInterval(() => this.write(id, conn, { type: "keepalive" }), this.keepaliveMs),
    };
    conn.timer.unref();
    this.conns.set(id, conn);
    res.on("close", () => {
      clearInterval(conn.timer);
      if (this.conns.get(id) !== conn) return; // replaced or shut down
      // the peer stays, flagged as disconnected: a reconnect clears the flag; a flag left HEARTBEAT_TIMEOUT_MS makes it down
      this.conns.delete(id);
      this.handlers?.streamClosed(id);
      log.info(`events: stream of ${id} closed (disconnect flag set)`);
    });
    this.write(id, conn, {
      type: "hello",
      broker_id: this.opts.id,
      version: this.opts.version,
      server_time: new Date().toISOString(),
      keepalive_ms: this.keepaliveMs,
    });
    for (const m of h.undeliveredFor(id)) this.notify(m);
  }

  /** A message was queued: tell its recipient's stream (body not included). No stream: nothing (it stays queued). */
  notify(m: Message): void {
    const conn = this.conns.get(m.to_id);
    if (!conn) return;
    // protocol notice (#52): an event whose envelope carries tools. The notice names the protocol and its subject
    // (the sender of the message), nothing else: no tool ids, no definitions.
    const env = m.envelope;
    const protocol =
      env && env.kind === "event" && env.tools?.length
        ? { name: env.protocol, ...(env.version ? { version: env.version } : {}), subject_id: m.from_id, subject_name: m.from_name }
        : undefined;
    if (this.write(m.to_id, conn, { type: "message", message_id: m.id, mode: m.mode ?? "pull", from_id: m.from_id, from_name: m.from_name, ...(protocol ? { protocol } : {}) })) {
      this.handlers?.markDelivered(m);
    }
  }

  /**
   * The peer `id` left the table (unregistered, swept, taken over): close its stream with `bye(replaced)` and without a
   * disconnect flag. `replaced` is reused (no new reason) so clients that only know `replaced`/`shutdown` still parse it.
   */
  drop(id: string): void {
    const conn = this.conns.get(id);
    if (!conn) return;
    this.end(id, conn, "replaced");
    log.info(`events: stream of ${id} closed (peer removed)`);
  }

  /** Broker shutdown: `bye(shutdown)` on every stream, then close the sockets. */
  closeAll(): void {
    for (const [id, conn] of [...this.conns]) this.end(id, conn, "shutdown");
  }

  private end(id: string, conn: Conn, reason: ByeReason): void {
    this.conns.delete(id);
    clearInterval(conn.timer);
    const { res } = conn;
    if (!res.writableEnded && !res.destroyed) {
      res.end(encodeEvent({ type: "bye", reason }), () => res.socket?.destroy());
    } else {
      res.socket?.destroy();
    }
  }

  /** Write one line. A failed write counts as a disconnect (design 3.7). */
  private write(id: string, conn: Conn, ev: StreamEvent): boolean {
    const { res } = conn;
    if (res.writableEnded || res.destroyed) return false;
    try {
      res.write(encodeEvent(ev));
      return true;
    } catch (e) {
      log.warn(`events: write to ${id} failed: ${(e as Error).message}`);
      res.destroy();
      return false;
    }
  }
}
