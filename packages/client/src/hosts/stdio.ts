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
  tools: {},
};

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
