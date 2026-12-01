import type { ServerResponse } from "node:http";
import { encodeEvent, EVENTS_CONTENT_TYPE, KEEPALIVE_INTERVAL_MS, type ByeReason, type Message, type StreamEvent } from "@unagents/messenger-protocol";
import type { BrokerHandlers } from "./handlers.js";
import { log } from "./log.js";

export interface EventHubOptions {
  id: string;
  version: string;
  /** Keepalive interval (default `KEEPALIVE_INTERVAL_MS`; tests shorten it). */
  keepaliveMs?: number;
  /** Bytes a stream may hold unsent under back-pressure before it is closed (default `MAX_STREAM_BUFFER_BYTES`; tests shrink it). */
  maxBufferBytes?: number;
}

/** A stream whose reader stalls is closed (counted as a disconnect) once this much waits unsent. */
export const MAX_STREAM_BUFFER_BYTES = 1024 * 1024;

interface Conn {
  res: ServerResponse;
  timer: NodeJS.Timeout;
}

/**
 * `/events` streams (design channel-push.md 3 章, 5.3): one open stream per peer id.
 * A second stream of the same id gets the first one `bye(replaced)`; a closed stream makes the peer offline at once.
 */
export class EventHub {
  private readonly conns = new Map<string, Conn>();
  private handlers: BrokerHandlers | null = null;
  readonly keepaliveMs: number;
  readonly maxBufferBytes: number;

  constructor(private readonly opts: EventHubOptions) {
    this.keepaliveMs = opts.keepaliveMs ?? KEEPALIVE_INTERVAL_MS;
    this.maxBufferBytes = opts.maxBufferBytes ?? MAX_STREAM_BUFFER_BYTES;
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
    res.on("error", (e) => {
      log.warn(`events: stream of ${id} failed: ${e.message}`);
      res.destroy();
    });
    res.on("close", () => {
      clearInterval(conn.timer);
      if (this.conns.get(id) !== conn) return; // replaced or shut down: not a disconnect of the peer
      this.conns.delete(id);
      log.info(`events: stream of ${id} closed`);
      h.streamClosed(id);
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
    if (this.write(m.to_id, conn, { type: "message", message_id: m.id, mode: m.mode ?? "pull", from_id: m.from_id, from_name: m.from_name })) {
      this.handlers?.markDelivered(m);
    }
  }

  /** Broker shutdown: `bye(shutdown)` on every stream, then close the sockets. */
  closeAll(): void {
    for (const [id, conn] of [...this.conns]) this.end(id, conn, "shutdown");
  }

  /** The peer was dropped by the broker: `bye(removed)` on its stream, then close it (no disconnect follows). */
  drop(id: string): void {
    const conn = this.conns.get(id);
    if (conn) this.end(id, conn, "removed");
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

  /** Write one line. A failed write, or more than `maxBufferBytes` held under back-pressure, counts as a disconnect (design 3.7). */
  private write(id: string, conn: Conn, ev: StreamEvent): boolean {
    const { res } = conn;
    if (res.writableEnded || res.destroyed) return false;
    try {
      if (!res.write(encodeEvent(ev)) && res.writableLength > this.maxBufferBytes) {
        log.warn(`events: stream of ${id} holds ${res.writableLength} bytes unsent; closing`);
        res.destroy();
        return false;
      }
      return true;
    } catch (e) {
      log.warn(`events: write to ${id} failed: ${(e as Error).message}`);
      res.destroy();
      return false;
    }
  }
}
