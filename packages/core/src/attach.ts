// attach (design 5.15, form 49): put an AgentMessenger's tools and channel notices on an MCP server
// (the official SDK's Server, or a server of our own with the same 4 members). No SDK import (form 1).
import { CHANNEL_METHOD, createChannelGate, type ChannelGate } from "./channel.js";
import { CodedError } from "./peer.js";
import type { Notifier } from "./inbox.js";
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
  fallbackRequestHandler?: (request: { method: string; params?: unknown }, extra: { signal: AbortSignal }) => Promise<unknown>;
  notification(n: { method: string; params?: unknown }): Promise<void>;
  oninitialized?: () => void;
}

export interface AttachOptions {
  /** Channel notices and the confirm round trip (default true). */
  channel?: boolean;
  /** Called when the confirm did not come within the limit (default: close the messenger; the core does not exit). */
  onGiveUp?(reason: string): void;
}

/** What attach needs from the messenger (AgentMessenger gives it). */
export interface AttachTarget {
  tools: ToolSet;
  log: Logger;
  setNotifier(n: Notifier): void;
  /** Called on every link state change with the receiver's own stream state (raw StreamError, like the stdio host). */
  onStreamState(fn: (state: StreamState, error: StreamError | null) => void): void;
  close(): Promise<void>;
}

/** Returns the remover of the listeners attach put on the target (the messenger calls it on close). */
export function attachTo(target: AttachTarget, server: McpServerLike, opts: AttachOptions = {}): () => void {
  const channel = opts.channel ?? true;
  const caps: Record<string, unknown> = { tools: { listChanged: true } };
  if (channel) caps.experimental = { "claude/channel": {} };
  try {
    server.registerCapabilities(caps);
  } catch (e) {
    // the SDK throws once the transport is connected: attach goes before mcp.connect (design 5.15 step 1)
    throw new CodedError(`attach must be called before the MCP server connects (${e instanceof Error ? e.message : String(e)})`, MCP_ALREADY_CONNECTED);
  }

  let gate: ChannelGate | null = null;
  if (channel) {
    const g = createChannelGate({
      send: (ev) => server.notification({ method: CHANNEL_METHOD, params: ev }),
      log: target.log,
      onGiveUp: opts.onGiveUp ?? (() => void target.close().catch(() => {})),
    });
    gate = g;
    // the default behaviour's notice goes out on the channel (design 5.16)
    target.setNotifier(g.notifier);
    target.onStreamState((state, error) => g.onStreamState(state, error ?? undefined));
    const prevInit = server.oninitialized;
    server.oninitialized = () => {
      prevInit?.();
      // the confirm event goes out after initialized (same as the stdio host)
      setTimeout(() => void g.start(), 0);
    };
  }

  const tools = target.tools;
  const prevFallback = server.fallbackRequestHandler;
  server.fallbackRequestHandler = async (request, extra) => {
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
      return gate ? gate.call(name, args, run) : run();
    }
    if (prevFallback) return prevFallback(request, extra);
    throw Object.assign(new Error(`Method not found: ${request.method}`), { code: METHOD_NOT_FOUND });
  };

  return tools.onChange(() => {
    server.notification({ method: LIST_CHANGED_METHOD }).catch((e) => target.log(`list_changed FAILED: ${e instanceof Error ? e.message : String(e)}`));
  });
}
