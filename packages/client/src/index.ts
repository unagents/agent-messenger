export { startClient } from "./client.js";
export { TOOLS } from "@unagents/messenger-core/tools";
export { INSTRUCTIONS } from "@unagents/messenger-core/tools";
export { CAPABILITIES } from "./hosts/stdio.js";
export type { StartClientOptions } from "./client.js";
export { loadConfig, isLocalHost } from "@unagents/messenger-core";
// constants: the client's own names, copied one by one from the core's `.` (form 26: a name
// added to the core later does not show up here). VERSION below is the client's own.
export {
  DEFAULT_HTTP_PORT,
  DEFAULT_DISCOVERY_PORT,
  DEFAULT_DISCOVERY_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
  LOCAL_HOSTS,
  ENV,
  BROKER_CMD_ENV,
  DEFAULT_BROKER_CMD,
  FALLBACK_ENV,
  GRACE_MS_ENV,
  DEFAULT_GRACE_MS,
  RESOLVE_RETRY_MS,
  DISCOVERY_TARGETS_ENV,
  CLIENT_STATE_ENV,
  HEALTH_ROUTE,
  DISCOVERY_KEY,
  DISCOVERY_PROBE_VALUE,
  DISCOVERY_REPLY_VALUE,
  DISCOVERY_BROADCAST_ADDR,
  PROTOCOL_MANIFEST_MAX_BYTES,
  PROTOCOL_DOC_MAX_BYTES,
  PROTOCOL_TOTAL_MAX_BYTES,
  PROTOCOL_META_MAX_LENGTH,
  PROTOCOL_NAME_PATTERN,
  PEER_DOWN_MODE,
  EVENTS_ROUTE,
  EVENTS_MEDIA_TYPE,
  FEATURE_EVENTS,
  KEEPALIVE_TIMEOUT_MS,
  RECONNECT_MIN_MS,
  RECONNECT_MAX_MS,
  EVENT_LINE_MAX_BYTES,
  PUSH_BODY_MAX_CHARS,
  PUSH_BODY_TOO_LONG,
  pushBodyError,
} from "@unagents/messenger-core";
export type { ClientConfig, Env } from "@unagents/messenger-core";
export { createBrokerClient } from "@unagents/messenger-core";
export type { BrokerClient } from "@unagents/messenger-core";
export { resolveBroker, discoverBrokers, readConfigBrokers, normalizeBrokerUrl, rankBrokers } from "@unagents/messenger-core";
export type { ResolvedBroker, DiscoveredBroker, BrokerKind, Logger } from "@unagents/messenger-core";
export { readSavedBroker, writeSavedBroker } from "@unagents/messenger-core";
export { createStdioServer, LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "./mcp.js";
export type { McpStdioServer, McpStdioServerOptions } from "./mcp.js";
export { VERSION } from "./version.js";
export { createMessengerClient } from "@unagents/messenger-core";
export { formatBrokerInfo } from "@unagents/messenger-core/tools";
export type { BrokerInfo } from "@unagents/messenger-core";
// BrokerConnection, Notifier and Inbox are not public in the core (6.1); copied from the
// core's internal modules for 0.14.x only.
export type { BrokerConnection } from "@unagents/messenger-core/tools";
export type { MessengerClient, MessengerClientOptions, SendResult } from "@unagents/messenger-core";
export type { PeerProtocolFilter, ProtocolDetail, ProtocolInfo, ProtocolPeer } from "@unagents/messenger-core";
export type { InboundMessage, MessageHandler } from "@unagents/messenger-core";
export type { Notifier, Inbox } from "@unagents/messenger-core/tools";
export type { PeerState } from "@unagents/messenger-core";
export { ABORTED, CodedError } from "@unagents/messenger-core";
export { BROKER_TOO_OLD_MESSAGE } from "@unagents/messenger-core";
export type { StreamError, StreamEvent, StreamHandlers, StreamState } from "@unagents/messenger-protocol";
export type { MessageMeta, MessageMode, Peer, PeerScope, ProtocolDecl, ProtocolDefinition } from "@unagents/messenger-protocol";
