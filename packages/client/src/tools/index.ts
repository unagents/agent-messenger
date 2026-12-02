// 0.14.x: the tools moved to @unagents/messenger-core; the client keeps the same names (design 6.1, 形26).
export type { ToolDef, ToolContext, ToolResult, JsonObjectSchema, ToolDescriptor, ToolRegistry } from "@unagents/messenger-core/tools";
export { TOOL_DEFS, INSTRUCTIONS, formatPeer, formatMessage } from "@unagents/messenger-core/tools";
export { createToolRegistry, toolDescriptors, TOOLS } from "@unagents/messenger-core/tools";
export type { Inbox, InboundMessage } from "@unagents/messenger-core/tools";
export type { PeerState } from "@unagents/messenger-core";
