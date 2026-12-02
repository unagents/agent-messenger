import type { BrokerClient } from "../broker.js";
import type { BrokerConnection } from "../broker-info.js";
import type { Inbox } from "../inbox.js";
import type { PeerState } from "../peer.js";
import type { ProtocolState } from "../protocols.js";

/** JSON Schema subset used by the tools: string properties, and one level of object (`send_message` `meta`). */
export interface JsonPropertySchema {
  type: "string" | "object" | "boolean";
  enum?: string[];
  description?: string;
  properties?: Record<string, { type: "string"; description?: string }>;
  required?: string[];
}

export interface JsonObjectSchema {
  type: "object";
  properties: Record<string, JsonPropertySchema>;
  required?: string[];
}

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: true;
}

export interface ToolContext {
  /** `health` is only used to name the broker version in BROKER_UNSUPPORTED. */
  broker: Pick<BrokerClient, "post"> & Partial<Pick<BrokerClient, "health">>;
  peer: PeerState;
  inbox: Inbox;
  protocols: ProtocolState;
  /** get_broker / set_broker. Absent in a bare registry (tests); the tools then say they are unavailable. */
  connection?: BrokerConnection;
  /** The call's cancel (attach's tools/call, form 107 (1)); absent when the call cannot be cancelled. */
  signal?: AbortSignal;
  /**
   * set_name / set_summary: the client's methods of the same name (the NAME_PENDING wait, the takeover, run in turn
   * with the re-registration; 形115 (1)). A broker refusal rejects with `brokerError` (the broker's `error`). Absent in
   * a bare registry (tests); the tools then post themselves.
   */
  names?: NameMethods;
}

/** The client's setName / setSummary as the tools see them (`ToolContext.names`). */
export interface NameMethods {
  setName(name: string): Promise<void>;
  setSummary(summary: string): Promise<void>;
}

export interface ToolDef {
  name: string;
  /** Plain description without the version prefix. */
  description: string;
  inputSchema: JsonObjectSchema;
  /** `false` for list_peers and get_protocol. */
  requiresRegistration: boolean;
  handler(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: JsonObjectSchema;
  annotations: { title: string };
}

export interface ToolRegistry {
  list(): ToolDescriptor[];
  /** `signal`: the call's cancel (form 107 (1)); the handler gets it as `ctx.signal`. */
  call(name: string, args: Record<string, unknown> | undefined, opts?: { signal?: AbortSignal }): Promise<ToolResult>;
}
