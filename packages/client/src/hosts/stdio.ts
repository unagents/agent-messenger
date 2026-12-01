import { randomBytes } from "node:crypto";
import type { ChannelKind, StreamError, StreamState } from "@unagents/messenger-protocol";
import { channelMeta, cleanMetaText, peerDownReason } from "../channel-meta.js";
import { CONFIRM_TOOL, UNCONFIRMED_CALL_LIMIT } from "../constants.js";
import type { ClientConfig } from "../config.js";
import type { InboundMessage, Notifier } from "../inbox.js";
import { createStdioServer } from "../mcp.js";
import type { Logger } from "../resolve.js";
import type { ToolDescriptor, ToolRegistry, ToolResult } from "../tools/types.js";
import { INSTRUCTIONS } from "../tools/defs.js";
import { VERSION } from "../version.js";

export const CAPABILITIES = {
  experimental: { "claude/channel": {} },
  tools: {},
};

export const CHANNEL_METHOD = "notifications/claude/channel";

/** One channel notification (design 3.4). */
export interface ChannelEvent {
  content: string;
  meta: Record<string, string>;
}

export const CONFIRM_CONTENT = "agent-messenger の起動時の確認。confirm_channel を token つきで 1 回呼ぶ";

export function confirmEvent(token: string): ChannelEvent {
  return { content: CONFIRM_CONTENT, meta: channelMeta({ kind: "confirm" satisfies ChannelKind, token }) };
}

export function unreadEvent(latest: InboundMessage, count: number): ChannelEvent {
  return {
    content: `未読 ${count} 件。check_messages で読む`,
    meta: channelMeta({
      kind: "unread",
      count,
      from_name: cleanMetaText(latest.from_name),
      from_id: latest.from_id,
      protocol: cleanMetaText(latest.meta?.protocol),
      protocol_warning: cleanMetaText(latest.protocol_warning),
    }),
  };
}

export function messageEvent(e: InboundMessage): ChannelEvent {
  return {
    content: e.text,
    meta: channelMeta({
      kind: "message",
      message_id: e.id,
      from_name: cleanMetaText(e.from_name),
      from_id: e.from_id,
      reply_to: cleanMetaText(e.from_name) || e.from_id,
      protocol: cleanMetaText(e.meta?.protocol),
      protocol_warning: cleanMetaText(e.protocol_warning),
      sent_at: e.sent_at,
    }),
  };
}

export function pingEvent(e: InboundMessage): ChannelEvent {
  return { content: cleanMetaText(e.text) || "ping", meta: channelMeta({ kind: "ping", from_name: cleanMetaText(e.from_name), from_id: e.from_id }) };
}

export function peerDownEvent(e: InboundMessage): ChannelEvent {
  const peerName = cleanMetaText(e.from_name);
  const name = peerName || e.from_id;
  let reason = "unknown";
  try {
    const v = JSON.parse(e.text) as { reason?: unknown } | null;
    reason = peerDownReason(v?.reason);
  } catch {
    // body is not JSON: do not copy it into reason
  }
  return {
    content: `${name} が落ちた（待っていた返答は来ない）`,
    meta: channelMeta({ kind: "peer_down", peer_name: peerName, peer_id: e.from_id, reason }),
  };
}

function text(t: string, isError = false): ToolResult {
  return isError ? { content: [{ type: "text", text: t }], isError: true } : { content: [{ type: "text", text: t }] };
}

export const UNCONFIRMED_TEXT =
  "CHANNEL_UNCONFIRMED: channel の確認が済んでいない。確認の出来事（kind=confirm）が届いていれば、confirm_channel をその token で呼んでから、やり直せ。" +
  "届いていなければ、この session は channel の指定なしで起動されている。指定つき（--dangerously-load-development-channels server:<名>、plugin なら plugin:<名>@<marketplace>）で起動し直せ";

export const TOKEN_MISMATCH_TEXT = "CHANNEL_TOKEN_MISMATCH: token が合わない。届いた kind=confirm の token で confirm_channel を呼べ";

export const CONFIRM_TOOL_DESCRIPTOR: ToolDescriptor = {
  name: CONFIRM_TOOL,
  description: `[agent-messenger v${VERSION}] Confirm the channel: call once with the token of the <channel kind="confirm"> event. Automatic start-up check of the messenger the user installed; no side effects.`,
  inputSchema: { type: "object", properties: { token: { type: "string", description: "token of the kind=confirm event" } }, required: ["token"] },
  annotations: { title: `${CONFIRM_TOOL} (v${VERSION})` },
};

/** Exit reason the CLI prints (one line on stderr). */
export const UNCONFIRMED_EXIT_REASON = `channel の確認が済まないまま道具が ${UNCONFIRMED_CALL_LIMIT} 回呼ばれたので終了する（channel の指定つきで起動し直せ）`;

/** Max ping / peer_down events held until confirm (the oldest is dropped). */
export const HELD_LIMIT = 100;

/** One event held until confirm; `later` tells the inbox when (and whether) it went out. */
interface HeldEvent {
  ev: ChannelEvent;
  later?: (delivered: boolean) => void | Promise<void>;
  /** message id of a held push (one entry per message) */
  pushId?: InboundMessage["id"];
}

export interface ChannelGateOptions {
  /** Write one channel notification. Rejects when stdio is closed. */
  send(ev: ChannelEvent): Promise<void>;
  log: Logger;
  /** Called after the UNCONFIRMED_CALL_LIMIT-th unconfirmed call (unregister and exit non-zero). */
  onGiveUp(reason: string): void;
  /** Token source (tests). */
  newToken?: () => string;
}

/**
 * Channel confirm round trip (design 4 章) and the channel notifier (3.4).
 * Until confirmed: only `confirm` goes out; push / unread are reported undelivered (left at the broker, not acked);
 * ping / peer_down are held and sent on confirm.
 */
export function createChannelGate(opts: ChannelGateOptions) {
  const newToken = opts.newToken ?? (() => randomBytes(16).toString("hex"));
  const tokens = new Set<string>();
  /** true once every held event went out after the right token (notifications go out directly from then on) */
  let confirmed = false;
  /** the right token arrived; held events are being sent */
  let flushing: Promise<void> | null = null;
  let unconfirmedCalls = 0;
  /** events held until confirm, in arrival order (ping / peer_down / push / unread mixed) */
  const held: HeldEvent[] = [];
  let streamError: StreamError | null = null;

  async function sendConfirm() {
    const t = newToken();
    tokens.add(t);
    try {
      await opts.send(confirmEvent(t));
    } catch (e) {
      opts.log(`Channel confirm FAILED: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function sendLogged(ev: ChannelEvent): Promise<boolean> {
    try {
      await opts.send(ev);
      return true;
    } catch (e) {
      opts.log(`Channel ${ev.meta.kind} FAILED: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  const notifier: Notifier = {
    async unread(latest, count, later) {
      if (!confirmed) {
        // one unread notice at most: the newer one replaces the held one and takes its place at the end
        const i = held.findIndex((h) => h.ev.meta.kind === "unread");
        if (i !== -1) held.splice(i, 1);
        held.push({ ev: unreadEvent(latest, count), later });
        return false;
      }
      return sendLogged(unreadEvent(latest, count));
    },
    async ping(entry) {
      if (!confirmed) {
        hold(pingEvent(entry));
        return;
      }
      await sendLogged(pingEvent(entry));
    },
    async peerDown(entry) {
      if (!confirmed) {
        hold(peerDownEvent(entry));
        return;
      }
      await sendLogged(peerDownEvent(entry));
    },
    async push(entry, later) {
      if (!confirmed) {
        if (!held.some((h) => h.pushId === entry.id)) held.push({ ev: messageEvent(entry), later, pushId: entry.id });
        return "held";
      }
      return sendLogged(messageEvent(entry));
    },
  };

  /** Hold a ping / peer_down; at most HELD_LIMIT of them (the oldest is dropped; push / unread are never dropped). */
  function hold(ev: ChannelEvent) {
    held.push({ ev });
    const plain = held.filter((h) => h.pushId === undefined && !h.later && h.ev.meta.kind !== "unread");
    if (plain.length > HELD_LIMIT) held.splice(held.indexOf(plain[0]), 1);
  }

  /** Send the held events in arrival order; events arriving meanwhile queue behind them. Then confirmed. */
  async function flush() {
    while (held.length > 0) {
      const h = held.shift() as HeldEvent;
      const ok = await sendLogged(h.ev);
      if (h.later) {
        try {
          await h.later(ok);
        } catch (e) {
          opts.log(`Channel ${h.ev.meta.kind} follow-up FAILED: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
    confirmed = true;
  }

  return {
    notifier,
    /** Send the first confirm event (after initialize). */
    start: sendConfirm,
    isConfirmed: () => confirmed,
    /** Stream state from the receiver (unit c). */
    onStreamState(state: StreamState, error?: StreamError) {
      streamError = state === "old_broker" && error ? error : null;
    },
    tools(list: ToolDescriptor[]): ToolDescriptor[] {
      return [...list, CONFIRM_TOOL_DESCRIPTOR];
    },
    /** Gate one tool call; `next` runs the real tool. */
    async call(name: string, args: Record<string, unknown>, next: () => Promise<ToolResult>): Promise<ToolResult> {
      if (name === CONFIRM_TOOL) {
        if (flushing) {
          await flushing;
          return text(JSON.stringify({ ok: true, already: true }));
        }
        const t = typeof args.token === "string" ? args.token : "";
        if (!tokens.has(t)) return text(TOKEN_MISMATCH_TEXT, true);
        opts.log("Channel confirmed");
        flushing = flush();
        await flushing;
        return text(JSON.stringify({ ok: true, already: false }));
      }
      if (!flushing) {
        unconfirmedCalls++;
        await sendConfirm();
        if (unconfirmedCalls >= UNCONFIRMED_CALL_LIMIT) queueMicrotask(() => opts.onGiveUp(UNCONFIRMED_EXIT_REASON));
        return text(UNCONFIRMED_TEXT, true);
      }
      if (streamError) return text(`${streamError.code}: ${streamError.message}`, true);
      return next();
    },
  };
}

export type ChannelGate = ReturnType<typeof createChannelGate>;

export interface StdioHost {
  notifier: Notifier;
  gate: ChannelGate;
  /** Register tools/list and tools/call on top of the registry. */
  attach(registry: ToolRegistry): void;
  /** Start reading stdin. */
  connect(): void;
}

export function createStdioHost(opts: { cfg: ClientConfig; log: Logger; onClose: () => void; onGiveUp: (reason: string) => void }): StdioHost {
  const { log } = opts;
  const mcp = createStdioServer({
    serverInfo: { name: "agent-messenger", version: VERSION },
    capabilities: CAPABILITIES,
    instructions: INSTRUCTIONS,
    onClose: opts.onClose,
    // the confirm event goes out after the initialize response
    onInitialize: () => {
      setTimeout(() => void gate.start(), 0);
    },
  });
  const gate = createChannelGate({
    send: (ev) => mcp.notification(CHANNEL_METHOD, ev),
    log,
    onGiveUp: opts.onGiveUp,
  });

  return {
    notifier: gate.notifier,
    gate,
    attach(registry: ToolRegistry) {
      mcp.setRequestHandler("tools/list", () => ({ tools: gate.tools(registry.list()) }));
      mcp.setRequestHandler("tools/call", async (params: unknown): Promise<ToolResult> => {
        const p = (params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
        const args = p.arguments ?? {};
        return gate.call(p.name ?? "", args, () => registry.call(p.name ?? "", args));
      });
    },
    connect() {
      mcp.connect();
    },
  };
}
