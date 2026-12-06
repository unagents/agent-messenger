// attach (design 5.15, form 49): put an AgentMessenger's tools and channel notices on an MCP server
// (the official SDK's Server, or a server of our own with the same 4 members). No SDK import (form 1).
import { CHANNEL_METHOD, CHANNEL_UNCONFIRMED, createChannelGate, type ChannelGate } from "./channel.js";
import { CodedError } from "./peer.js";
import type { InboundMessage } from "./inbox.js";
import type { Logger } from "./resolve.js";
import type { ToolSet } from "./tools/toolset.js";
import type { StreamError, StreamState } from "@unagents/messenger-protocol";

export const MCP_ALREADY_CONNECTED = "MCP_ALREADY_CONNECTED";
/** A second attach on the same AgentMessenger (form 107 (2)). */
export const ALREADY_ATTACHED = "ALREADY_ATTACHED";
export const LIST_CHANGED_METHOD = "notifications/tools/list_changed";
const METHOD_NOT_FOUND = -32601;

/** The members of the SDK's Server that attach uses (design 5.15). */
export interface McpServerLike {
  registerCapabilities(capabilities: object): void;
  // a method (not a function property): the SDK's Server, whose request type is narrower, is assignable under strict
  // extra.sendNotification (the SDK gives it): a notice on the request's own stream (relatedRequestId, form 120 (2))
  fallbackRequestHandler?(
    request: { method: string; params?: unknown },
    extra: { signal: AbortSignal; sendNotification?(n: { method: string; params?: unknown }): Promise<void> }
  ): Promise<unknown>;
  notification(n: { method: string; params?: unknown }): Promise<void>;
  oninitialized?: () => void;
}

export interface AttachOptions {
  /** Channel notices and the confirm round trip (default true). */
  channel?: boolean;
  /** Called when the confirm did not come within the limit (default: close the messenger, its `closed` state event has the error code CHANNEL_UNCONFIRMED; the core does not exit). */
  onGiveUp?(reason: string): void;
  /**
   * When the channel confirm starts (form 120 (2)). "initialized" (default): right after initialized (the stdio flow).
   * "manual": the caller starts it (AgentMessenger.startChannelConfirm), e.g. once the streamable HTTP client's GET
   * stream is open; until a confirm went out on a tool call's own stream, unconfirmed tool calls do not count toward
   * the give-up limit.
   * Either way, a tool call before the confirm gets the confirm again on its own stream.
   */
  confirm?: "initialized" | "manual";
}

/**
 * What attachTo gives back: the remover of what attach put on the target and the server (the messenger calls it on
 * close), with startConfirm: send the channel confirm now (no-op without the channel, after the confirm or after the remover ran).
 */
export type Attached = (() => void) & { startConfirm(): Promise<void> };

type MessageEventName = "message" | "push" | "ping" | "peer_down";
type DefaultAction = (event: InboundMessage) => "keep" | "ack" | Promise<"keep" | "ack">;
/** ids attach remembers as noticed (unread pull messages not taken yet); the inbox buffer is 200 */
const NOTICED_LIMIT = 1000;
const MESSAGE_EVENTS: MessageEventName[] = ["message", "push", "ping", "peer_down"];

/** What attach needs from the messenger (AgentMessenger gives it). */
export interface AttachTarget {
  tools: ToolSet;
  log: Logger;
  /** Add a handler of a message event (design 5.16). Returns its remover. */
  on(name: MessageEventName, handler: (event: InboundMessage, next: () => Promise<void>) => unknown): () => void;
  /** Replace the default action of a message event (form 106 (3)). Returns the restorer. */
  setDefaultAction(name: MessageEventName, action: DefaultAction): () => void;
  /** Hand the messages the default actions kept to the events again (form 109 (2)). */
  redeliverKept(): Promise<void>;
  /** Called after check_messages took the buffered messages (method or tool). Returns the remover. */
  onTaken(fn: () => void): () => void;
  /** Called after the inbox acknowledged a message the events handled (form 114 (2)). Returns the remover. */
  onAcked(fn: (id: InboundMessage["id"]) => void): () => void;
  /** Called after the link moved to another broker: message ids are per broker (form 114 (1)). Returns the remover. */
  onBrokerSwitch(fn: () => void): () => void;
  /** Called on every link state change with the receiver's own stream state (raw StreamError, like the stdio host). */
  onStreamState(fn: (state: StreamState, error: StreamError | null) => void): void;
  /** `error`: the error of the `closed` state event (the give up passes CHANNEL_UNCONFIRMED, form 124 (1)). */
  close(error?: CodedError): Promise<void>;
}

export function attachTo(target: AttachTarget, server: McpServerLike, opts: AttachOptions = {}): Attached {
  const channel = opts.channel ?? true;
  const manual = opts.confirm === "manual";
  const caps: Record<string, unknown> = { tools: { listChanged: true } };
  if (channel) caps.experimental = { "claude/channel": {} };
  try {
    server.registerCapabilities(caps);
  } catch (e) {
    // the SDK throws once the transport is connected: attach goes before mcp.connect (design 5.15 step 1)
    throw new CodedError(`${MCP_ALREADY_CONNECTED}: attach must be called before the MCP server connects (${e instanceof Error ? e.message : String(e)})`, MCP_ALREADY_CONNECTED);
  }

  let gate: ChannelGate | null = null;
  /** what attach put on the messenger and the server; undone by the remover (close, form 109 (6)) */
  const undo: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let detached = false;
  if (channel) {
    const g = createChannelGate({
      send: (ev) => (detached ? Promise.resolve() : server.notification({ method: CHANNEL_METHOD, params: ev })),
      log: target.log,
      // the `closed` state event carries the code, so the program can tell why it closed (form 124 (1))
      onGiveUp: opts.onGiveUp ?? ((reason) => void target.close(new CodedError(`${CHANNEL_UNCONFIRMED}: ${reason}`, CHANNEL_UNCONFIRMED)).catch(() => {})),
      confirmOffered: !manual,
    });
    gate = g;
    // the default behaviour's notices go out on the channel through the default actions (design 5.16, form 109 (1)):
    // a handler the program adds with on() wraps them; the notifier of the inbox is not used
    /** ids already given to the channel: a redelivered message is not noticed twice (form 106 (4), 109 (3)) */
    const noticed = new Set<InboundMessage["id"]>();
    /** pull messages noticed as unread and not taken yet (the count of the unread notice) */
    const unread = new Set<InboundMessage["id"]>();
    const once = async (e: InboundMessage, send: () => Promise<boolean | void>): Promise<void> => {
      if (noticed.has(e.id)) return;
      noticed.add(e.id);
      if ((await send()) === false) noticed.delete(e.id);
      prune();
    };
    // bounded (the set lives as long as the process): the oldest go first. The unread ones stay in `unread` (their
    // count is what the next notice says; check_messages or a broker switch clears them, form 114 (4))
    const prune = () => {
      for (const old of noticed) {
        if (noticed.size <= NOTICED_LIMIT) break;
        noticed.delete(old);
      }
    };
    /** the ids leave `noticed` once the inbox acknowledged them (onAcked below), not before (form 114 (2)) */
    const acked = (_e: InboundMessage): "ack" => "ack";
    /** while the kept messages are redelivered after the confirm: the pull messages waiting for the one unread notice */
    let batch: InboundMessage[] | null = null;
    const actions: Record<MessageEventName, DefaultAction> = {
      // unread; check_messages takes it. Before the confirm: kept, noticed after it (form 109 (2))
      message: async (e): Promise<"keep" | "ack"> => {
        if (!g.isConfirmed() || detached) return "keep";
        if (noticed.has(e.id) || unread.has(e.id)) return "keep";
        unread.add(e.id);
        if (batch) {
          // the redelivery after the confirm: one unread notice for all of them, after it (form 112 (2))
          batch.push(e);
          return "keep";
        }
        const ok = await g.notifier.unread(e, unread.size);
        if (!ok) unread.delete(e.id);
        else noticed.add(e.id);
        prune();
        return "keep";
      },
      // the text on the channel; acknowledged once written
      push: async (e): Promise<"keep" | "ack"> => {
        if (noticed.has(e.id)) return acked(e);
        if (!g.isConfirmed() || detached) return "keep";
        await once(e, () => g.notifier.push(e));
        return noticed.has(e.id) ? acked(e) : "keep";
      },
      ping: async (e): Promise<"keep" | "ack"> => {
        if (detached) return noticed.has(e.id) ? acked(e) : "keep";
        // before the confirm the gate holds the notice (HELD_LIMIT) and the ping is acked at once, not kept in the inbox
        await once(e, () => g.notifier.ping(e));
        return acked(e);
      },
      peer_down: async (e): Promise<"keep" | "ack"> => {
        if (!g.isConfirmed() || detached) return noticed.has(e.id) ? acked(e) : "keep";
        await once(e, () => (g.notifier.peerDown ? g.notifier.peerDown(e) : g.notifier.unread(e, 1)));
        return acked(e);
      },
    };
    for (const name of MESSAGE_EVENTS) {
      undo.push(target.on(name, (_e, next) => next()));
      undo.push(target.setDefaultAction(name, actions[name]));
    }
    undo.push(
      target.onTaken(() => {
        for (const id of unread) noticed.delete(id);
        unread.clear();
      })
    );
    // acknowledged ones are not handed out again (the inbox's done ids)
    undo.push(target.onAcked((id) => void noticed.delete(id)));
    // a new broker numbers its messages anew: what was noticed on the old one says nothing there (form 114 (1))
    undo.push(
      target.onBrokerSwitch(() => {
        noticed.clear();
        unread.clear();
      })
    );
    // the confirm marks the gate confirmed, then the kept messages go through the events again (form 109 (2))
    g.notifier.bindRedeliver?.(async (first) => {
      // batched from before first(): a pull that comes while the held notices go out joins the one notice
      const mine: InboundMessage[] = [];
      batch = mine;
      try {
        if (first) await first();
        if (!detached) await target.redeliverKept();
      } finally {
        batch = null;
      }
      const waiting = mine.filter((e) => unread.has(e.id));
      if (waiting.length === 0 || detached) {
        for (const e of waiting) unread.delete(e.id);
        return;
      }
      const ok = await g.notifier.unread(waiting[waiting.length - 1], unread.size);
      for (const e of waiting) {
        if (ok) noticed.add(e.id);
        else unread.delete(e.id);
      }
      prune();
    });
    target.onStreamState((state, error) => g.onStreamState(state, error ?? undefined));
    const prevInit = server.oninitialized;
    /** one confirm per attach, however many times initialized comes (form 114 (5)) */
    let started = false;
    const init = () => {
      prevInit?.();
      if (detached || started) return;
      started = true;
      // the confirm event goes out after initialized (same as the stdio host)
      timer = setTimeout(() => {
        timer = null;
        if (!detached) void g.start();
      }, 0);
    };
    // "manual": nothing on initialized; the caller starts the confirm (form 120 (2)(a))
    if (!manual) {
      server.oninitialized = init;
      undo.push(() => {
        if (timer) clearTimeout(timer);
        timer = null;
        if (server.oninitialized === init) server.oninitialized = prevInit;
      });
    }
  }

  const tools = target.tools;
  const prevFallback = server.fallbackRequestHandler;
  const fallback: NonNullable<McpServerLike["fallbackRequestHandler"]> = async (request, extra) => {
    if (request.method === "tools/list") {
      // answered from what is at hand right away (no refetch: a slow list makes the next call fail)
      const list = tools.list();
      return { tools: gate ? gate.tools(list) : list };
    }
    if (request.method === "tools/call") {
      const p = (request.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
      const name = p.name ?? "";
      const args = p.arguments ?? {};
      const run = () => tools.call(name, args, { signal: extra?.signal });
      // the confirm sent again before the confirm goes on this call's own stream: on streamable HTTP it reaches the
      // client in the answer of the POST, before any GET stream is open (form 120 (2)(b))
      const send = extra?.sendNotification?.bind(extra);
      const via = send ? (ev: unknown) => (detached ? Promise.resolve() : send({ method: CHANNEL_METHOD, params: ev })) : undefined;
      // after close the runner answers CLOSED (form 112 (1)); the gate is off with the rest
      return gate && !detached ? gate.call(name, args, run, via) : run();
    }
    if (prevFallback) return prevFallback(request, extra);
    throw Object.assign(new Error(`Method not found: ${request.method}`), { code: METHOD_NOT_FOUND });
  };

  // the fallback stays after close: tools/call then answers CLOSED, not Method not found (form 112 (1))
  server.fallbackRequestHandler = fallback;

  undo.push(
    tools.onChange(() => {
      server.notification({ method: LIST_CHANGED_METHOD }).catch((e) => target.log(`list_changed FAILED: ${e instanceof Error ? e.message : String(e)}`));
    })
  );
  const detach = () => {
    if (detached) return;
    detached = true;
    for (const fn of undo.splice(0).reverse()) {
      try {
        fn();
      } catch {
        // one remover that throws does not keep the others
      }
    }
  };
  return Object.assign(detach, {
    startConfirm: async () => {
      if (!gate || detached || gate.isConfirmed()) return;
      await gate.start();
    },
  });
}
