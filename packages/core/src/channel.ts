// Channel parts (design 5.9, form 4): the confirm round trip (createChannelGate), the notices it builds and the
// confirm_channel definition. Moved from the client's hosts/stdio.ts without changing what they do. The gate only
// gets `send(ev)`; it does not know stdio.
import { randomBytes } from "node:crypto";
import { channelMeta, CONFIRM_TOOL, UNCONFIRMED_CALL_LIMIT, type ChannelKind, type StreamError, type StreamState } from "@unagents/messenger-protocol";
import type { InboundMessage, Notifier } from "./inbox.js";
import type { Logger } from "./resolve.js";
import type { ToolDescriptor, ToolResult } from "./tools/types.js";
import { VERSION } from "./version.js";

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

/**
 * `seq`: the notice's serial number within the process (the gate counts it, +1 per notice), so two notices with the
 * same count and the same latest message still differ in text (the receiving side may drop a repeated text).
 * Optional: without it (the 0.14.1 two-argument call) the text has no 「・通知 N」 and the meta has no `seq`.
 */
export function unreadEvent(latest: InboundMessage, count: number, seq?: number): ChannelEvent {
  const from = latest.from_name || latest.from_id;
  const notice = seq === undefined ? "" : `・通知 ${seq}`;
  // protocol tools (#52, UD18): the message offers tools that are in the set now -> point at them, not at check_messages
  const tools = latest.protocol_tools ?? [];
  const how = tools.length > 0 ? `protocol ${latest.envelope?.protocol ?? latest.meta?.protocol ?? ""} の道具（${tools.join("・")}）で確かめる` : "check_messages で読む";
  return {
    content: `未読 ${count} 件（最新 #${latest.id}・${from}${notice}）。${how}`,
    meta: channelMeta({ kind: "unread", count, latest_id: latest.id, seq, from_name: latest.from_name, from_id: latest.from_id, protocol: latest.meta?.protocol, protocol_warning: latest.protocol_warning }),
  };
}

export function messageEvent(e: InboundMessage): ChannelEvent {
  return {
    content: e.text,
    meta: channelMeta({
      kind: "message",
      message_id: e.id,
      from_name: e.from_name,
      from_id: e.from_id,
      reply_to: e.from_name || e.from_id,
      protocol: e.meta?.protocol,
      protocol_warning: e.protocol_warning,
      sent_at: e.sent_at,
    }),
  };
}

export function pingEvent(e: InboundMessage): ChannelEvent {
  return { content: e.text || "ping", meta: channelMeta({ kind: "ping", from_name: e.from_name, from_id: e.from_id }) };
}

export function peerDownEvent(e: InboundMessage): ChannelEvent {
  const name = e.from_name || e.from_id;
  let reason = "";
  try {
    const v = JSON.parse(e.text) as { reason?: unknown };
    if (typeof v.reason === "string") reason = v.reason;
  } catch {
    reason = e.text;
  }
  return {
    content: `${name} が落ちた（待っていた返答は来ない）`,
    meta: channelMeta({ kind: "peer_down", peer_name: e.from_name, peer_id: e.from_id, reason }),
  };
}

function text(t: string, isError = false): ToolResult {
  return isError ? { content: [{ type: "text", text: t }], isError: true } : { content: [{ type: "text", text: t }] };
}

/** Code at the head of a tool result refused before the channel confirm (form 119 (1)). */
export const CHANNEL_UNCONFIRMED = "CHANNEL_UNCONFIRMED";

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

export interface ChannelGateOptions {
  /** Write one channel notification. Rejects when stdio is closed. */
  send(ev: ChannelEvent): Promise<void>;
  log: Logger;
  /** Called after the UNCONFIRMED_CALL_LIMIT-th unconfirmed call (unregister and exit non-zero). */
  onGiveUp(reason: string): void;
  /** Token source (tests). */
  newToken?: () => string;
  /**
   * Whether the client is taken to have a confirm from the start (default true: the stdio flow, every unconfirmed call
   * counts toward UNCONFIRMED_CALL_LIMIT). false (attach's `confirm: "manual"`, form 120 (2)): an unconfirmed call counts
   * only after a confirm went out on an earlier call's own stream (`via`). start() does not start the count: the SDK's
   * streamable HTTP drops a notice without a GET stream and still resolves, so a resolved send there says nothing.
   */
  confirmOffered?: boolean;
}

/**
 * Channel confirm round trip (design 4 章) and the channel notifier (3.4).
 * Until confirmed: only `confirm` goes out; push / unread are reported undelivered (left at the broker, not acked);
 * ping / peer_down are held and sent on confirm.
 */
export function createChannelGate(opts: ChannelGateOptions) {
  const newToken = opts.newToken ?? (() => randomBytes(16).toString("hex"));
  const tokens = new Set<string>();
  let confirmed = false;
  let unconfirmedCalls = 0;
  /** a confirm is taken to have reached the client (see confirmOffered) */
  let offered = opts.confirmOffered ?? true;
  let held: ChannelEvent[] = [];
  /** serial number of the unread notices (1, 2, ...), in the text of each */
  let unreadSeq = 0;
  /** the inbox's redelivery (push + ack, unread + notified ids), run on confirm */
  let redeliver: ((first?: () => Promise<void>) => Promise<void>) | null = null;
  let streamError: StreamError | null = null;

  /** `via`: the send of one tool call (its own stream, form 120 (2)); default opts.send */
  async function sendConfirm(via?: (ev: ChannelEvent) => Promise<void>): Promise<boolean> {
    const t = newToken();
    tokens.add(t);
    try {
      await (via ?? opts.send)(confirmEvent(t));
      return true;
    } catch (e) {
      opts.log(`Channel confirm FAILED: ${e instanceof Error ? e.message : String(e)}`);
      return false;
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
    async unread(latest, count) {
      if (!confirmed) return false;
      return sendLogged(unreadEvent(latest, count, ++unreadSeq));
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
    async push(entry) {
      if (!confirmed) return false;
      return sendLogged(messageEvent(entry));
    },
    bindRedeliver(fn) {
      redeliver = fn;
    },
  };

  function hold(ev: ChannelEvent) {
    held.push(ev);
    if (held.length > HELD_LIMIT) held.shift();
  }

  /** Mark confirmed and send the held ping / peer_down notices. */
  async function confirmAndSendHeld() {
    confirmed = true;
    opts.log("Channel confirmed");
    const evs = held;
    held = [];
    for (let i = 0; i < evs.length; i++) await sendLogged(evs[i]);
  }

  /**
   * push / unread refused before confirm stayed in the inbox (not acked, not notified): the inbox delivers them
   * like any later push, so they are acked and recorded (review 1, 3). The confirm, the held notices and that
   * redelivery run in the inbox's serialized section, so a fetch waits for them (review 2 #2: order).
   */
  async function confirmAndFlush() {
    if (!redeliver) {
      await confirmAndSendHeld();
      return;
    }
    try {
      await redeliver(confirmAndSendHeld);
    } catch (e) {
      opts.log(`Channel redeliver FAILED: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!confirmed) await confirmAndSendHeld();
  }

  return {
    notifier,
    /** Send the first confirm event (after initialize, or when the caller says so: attach's `confirm: "manual"`). */
    async start(): Promise<void> {
      await sendConfirm();
    },
    isConfirmed: () => confirmed,
    /** Stream state from the receiver (unit c). */
    onStreamState(state: StreamState, error?: StreamError) {
      streamError = state === "old_broker" && error ? error : null;
    },
    tools(list: ToolDescriptor[]): ToolDescriptor[] {
      return [...list, CONFIRM_TOOL_DESCRIPTOR];
    },
    /**
     * Gate one tool call; `next` runs the real tool. `via` sends a notice on this call's own stream (the SDK's
     * extra.sendNotification): the confirm sent again before the confirm goes there (form 120 (2)).
     */
    async call(name: string, args: Record<string, unknown>, next: () => Promise<ToolResult>, via?: (ev: ChannelEvent) => Promise<void>): Promise<ToolResult> {
      if (name === CONFIRM_TOOL) {
        if (confirmed) return text(JSON.stringify({ ok: true, already: true }));
        const t = typeof args.token === "string" ? args.token : "";
        if (!tokens.has(t)) return text(TOKEN_MISMATCH_TEXT, true);
        await confirmAndFlush();
        return text(JSON.stringify({ ok: true, already: false }));
      }
      if (!confirmed) {
        // a call that comes before any confirm could reach the client is not counted (form 120 (2)(c))
        const counted = offered;
        if (counted) unconfirmedCalls++;
        if ((await sendConfirm(via)) && via) offered = true;
        if (counted && unconfirmedCalls >= UNCONFIRMED_CALL_LIMIT) queueMicrotask(() => opts.onGiveUp(UNCONFIRMED_EXIT_REASON));
        return text(UNCONFIRMED_TEXT, true);
      }
      if (streamError) return text(`${streamError.code}: ${streamError.message}`, true);
      return next();
    },
  };
}

export type ChannelGate = ReturnType<typeof createChannelGate>;
