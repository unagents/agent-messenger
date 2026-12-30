import type { ClientConfig, Logger } from "@unagents/messenger-core";
import type { Notifier } from "@unagents/messenger-core/tools";
import { INSTRUCTIONS } from "@unagents/messenger-core/tools";
import { CHANNEL_METHOD, createChannelGate } from "@unagents/messenger-core/channel";
import type { ChannelGate } from "@unagents/messenger-core/channel";
import type { ToolRegistry, ToolResult } from "@unagents/messenger-core/tools";
import { createStdioServer } from "../mcp.js";
import { VERSION } from "../version.js";

// 0.14.x: the channel parts moved to the core (design 5.9); the client keeps the same names.
export {
  CHANNEL_METHOD,
  CONFIRM_CONTENT,
  confirmEvent,
  unreadEvent,
  messageEvent,
  pingEvent,
  peerDownEvent,
  UNCONFIRMED_TEXT,
  TOKEN_MISMATCH_TEXT,
  CONFIRM_TOOL_DESCRIPTOR,
  UNCONFIRMED_EXIT_REASON,
  HELD_LIMIT,
  createChannelGate,
} from "@unagents/messenger-core/channel";
export type { ChannelEvent, ChannelGateOptions, ChannelGate } from "@unagents/messenger-core/channel";

export const CAPABILITIES = {
  experimental: { "claude/channel": {} },
  // the tool list changes while running: protocol tools (#52) come in with a message that offers them
  tools: { listChanged: true },
};

export const TOOLS_LIST_CHANGED_METHOD = "notifications/tools/list_changed";

/** The protocol tool set of the client (#52), as much as the host uses of it. */
export interface ProtocolToolsPort {
  list(): { name: string; description: string; inputSchema: Record<string, unknown>; annotations: { title: string } }[];
  has(name: string): boolean;
  call(name: string, args: Record<string, unknown> | undefined): Promise<ToolResult>;
  onChange(fn: () => void): () => void;
}

export interface StdioHost {
  notifier: Notifier;
  gate: ChannelGate;
  /**
   * Register tools/list and tools/call on top of the registry. With `protocolTools` (#52) its tools are listed after
   * the registry's, called through the same gate, and a change of the set sends list_changed.
   */
  attach(registry: ToolRegistry, protocolTools?: ProtocolToolsPort): void;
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
      setTimeout(() => {
        initialized = true;
        void gate.start();
      }, 0);
    },
  });
  /** true after the initialize response went out: no notification is sent before it */
  let initialized = false;
  const gate = createChannelGate({
    send: (ev) => mcp.notification(CHANNEL_METHOD, ev),
    log,
    onGiveUp: opts.onGiveUp,
  });

  return {
    notifier: gate.notifier,
    gate,
    attach(registry: ToolRegistry, protocolTools?: ProtocolToolsPort) {
      type Listed = Parameters<typeof gate.tools>[0];
      mcp.setRequestHandler("tools/list", () => ({ tools: gate.tools([...registry.list(), ...((protocolTools?.list() ?? []) as unknown as Listed)]) }));
      mcp.setRequestHandler("tools/call", async (params: unknown): Promise<ToolResult> => {
        const p = (params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
        const args = p.arguments ?? {};
        const name = p.name ?? "";
        return gate.call(name, args, () => (protocolTools?.has(name) ? protocolTools.call(name, args) : registry.call(name, args)));
      });
      // the set changed: the session asks for the list again (the unread notice of the message follows this)
      protocolTools?.onChange(() => {
        // before initialize nothing is sent: the session lists the tools after initialize anyway
        if (!initialized) return;
        void mcp.notification(TOOLS_LIST_CHANGED_METHOD, {}).catch((e) => log(`tools list_changed not sent: ${e instanceof Error ? e.message : String(e)}`));
      });
    },
    connect() {
      mcp.connect();
    },
  };
}
