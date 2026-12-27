/**
 * Runtime constants used by the client.
 *
 * These duplicate values from `@unagents/messenger-protocol` on purpose: the
 * client imports only *types* from protocol. PerryTS resolves the protocol
 * package to its unbuild output (`dist/index.mjs`, `export { A, B }` list form)
 * and turns numeric constants imported from it into functions (see
 * `reports/20260928-ts-03-client.md`), so values are kept here and
 * `test/constants.test.ts` asserts they equal the protocol's.
 */

/** Broker HTTP listen port (`AGENT_MESSENGER_PORT` default). */
export const DEFAULT_HTTP_PORT = 7901;

/** UDP discovery port (`AGENT_MESSENGER_DISCOVERY_PORT` default). */
export const DEFAULT_DISCOVERY_PORT = 7902;

/** How long a client waits for discovery answers (`AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS` default). */
export const DEFAULT_DISCOVERY_TIMEOUT_MS = 1000;

/** Client heartbeat interval (`AGENT_MESSENGER_HEARTBEAT_MS` default). */
export const HEARTBEAT_INTERVAL_MS = 15000;

/** Loopback hosts treated as "local broker" by the resolver. */
export const LOCAL_HOSTS = ["127.0.0.1", "localhost", "::1"];

/** Environment variable names (`AGENT_MESSENGER_*`). */
export const ENV = {
  HOST: "AGENT_MESSENGER_HOST",
  PORT: "AGENT_MESSENGER_PORT",
  BIND: "AGENT_MESSENGER_BIND",
  TOKEN: "AGENT_MESSENGER_TOKEN",
  NAME: "AGENT_MESSENGER_NAME",
  BROKER_ID: "AGENT_MESSENGER_BROKER_ID",
  STATE: "AGENT_MESSENGER_STATE",
  CONFIG: "AGENT_MESSENGER_CONFIG",
  DISCOVERY: "AGENT_MESSENGER_DISCOVERY",
  DISCOVERY_PORT: "AGENT_MESSENGER_DISCOVERY_PORT",
  DISCOVERY_ADDR: "AGENT_MESSENGER_DISCOVERY_ADDR",
  DISCOVERY_TIMEOUT_MS: "AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS",
  HEARTBEAT_MS: "AGENT_MESSENGER_HEARTBEAT_MS",
};

/** Command used to auto-launch a local broker (whitespace separated). Client-only, not in protocol. */
export const BROKER_CMD_ENV = "AGENT_MESSENGER_BROKER_CMD";
export const DEFAULT_BROKER_CMD = "npx -y @unagents/messenger broker";

/**
 * Fallback / re-resolve settings. Client-only, not in the protocol ENV table (that table mirrors legacy).
 * `FALLBACK_ENV` is what the client sets on a broker it spawns, so the broker knows it is a local fallback.
 */
export const FALLBACK_ENV = "AGENT_MESSENGER_FALLBACK";
export const GRACE_MS_ENV = "AGENT_MESSENGER_GRACE_MS";
/** Policy for a named broker that does not answer: `strict` (default) or `preferred` (Issue #35). Client-only. */
export const BROKER_POLICY_ENV = "AGENT_MESSENGER_BROKER_POLICY";

/** How long the previous broker URL is retried after a failure before the client re-resolves. */
export const DEFAULT_GRACE_MS = 30000;

/** Minimum spacing of re-resolve attempts once the grace period is over. */
export const RESOLVE_RETRY_MS = 5000;

/**
 * Broker autonomy (0.11.0). Client-only names, outside the protocol ENV table; copies of the protocol package's
 * values (pinned by `test/constants.test.ts`).
 */
export const DISCOVERY_TARGETS_ENV = "AGENT_MESSENGER_DISCOVERY_TARGETS";
export const CLIENT_STATE_ENV = "AGENT_MESSENGER_CLIENT_STATE";

/** Broker health route (the only GET route). */
export const HEALTH_ROUTE = "/health";

/** UDP discovery wire form. */
export const DISCOVERY_KEY = "agent-messenger";
export const DISCOVERY_PROBE_VALUE = "probe";
export const DISCOVERY_REPLY_VALUE = "broker";
export const DISCOVERY_BROADCAST_ADDR = "255.255.255.255";

/**
 * Protocol registry limits (0.10.0). Copies of the values in `@unagents/messenger-protocol` for the same reason as
 * above; `test/protocol-constants.test.ts` pins them.
 */
export const PROTOCOL_MANIFEST_MAX_BYTES = 64 * 1024;
export const PROTOCOL_DOC_MAX_BYTES = 64 * 1024;
export const PROTOCOL_TOTAL_MAX_BYTES = 128 * 1024;
export const PROTOCOL_META_MAX_LENGTH = 128;
export const PROTOCOL_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * Peer watch: the message mode of a `peer_down` notice. A copy of the value in `@unagents/messenger-protocol` for
 * the same reason as above; `test/protocol-constants.test.ts` pins it.
 */
export const PEER_DOWN_MODE = "peer_down";

/**
 * Event stream (`GET /events`, design channel-push 5.3). Copies of the values in `@unagents/messenger-protocol`
 * for the same reason as above; `test/event-stream.test.ts` pins them.
 */
export const EVENTS_ROUTE = "/events";
export const EVENTS_MEDIA_TYPE = "application/x-ndjson";
export const FEATURE_EVENTS = "events";
export const KEEPALIVE_TIMEOUT_MS = 30_000;
export const RECONNECT_MIN_MS = 500;
export const RECONNECT_MAX_MS = 10_000;
/**
 * While the /events stream is not open, the client sends a heartbeat this often (0.14.3): the broker takes over the name
 * of a holder with no stream and no request for 1.5 s, and a live client that is only re-opening its stream (backoff up
 * to RECONNECT_MAX_MS) must not look gone. 1 s like the 0.12 poll.
 */
export const STREAM_TOUCH_MS = 1000;
export const EVENT_LINE_MAX_BYTES = 64 * 1024;

/**
 * Push body limit (0.13.1). Copies of `PUSH_BODY_MAX_CHARS` / `PUSH_BODY_TOO_LONG` / `pushBodyError` in
 * `@unagents/messenger-protocol` for the same reason as above; `test/push-body-limit.test.ts` pins them.
 */
export const PUSH_BODY_MAX_CHARS = 50;
export const PUSH_BODY_TOO_LONG = "PUSH_BODY_TOO_LONG";

/** Error text when a push body is over the limit (counted in Unicode code points), else `undefined`. */
export function pushBodyError(mode: string | undefined, text: string | undefined): string | undefined {
  if (mode !== "push" || typeof text !== "string") return undefined;
  const n = [...text].length;
  if (n <= PUSH_BODY_MAX_CHARS) return undefined;
  return `${PUSH_BODY_TOO_LONG}: push body is ${n} characters, over the limit of ${PUSH_BODY_MAX_CHARS}. Send it with delivery "pull", or shorten it to ${PUSH_BODY_MAX_CHARS} characters or less.`;
}

/** The code before connect / before the registration (methods and tools; design 5.2, 形122 (5)). Re-exported by messenger.ts. */
export const NOT_CONNECTED = "NOT_CONNECTED";

/** A method called with an argument of the wrong type or value (AgentMessenger methods; message `INVALID_ARGUMENT: …`). */
export const INVALID_ARGUMENT = "INVALID_ARGUMENT";
/** The broker refused a request and gave no code of its own (message `REQUEST_FAILED: …`). */
export const REQUEST_FAILED = "REQUEST_FAILED";
/**
 * A send whose request went out but whose answer never came back (timeout, connection lost, unreadable answer): the broker
 * may or may not have accepted the message. Nothing is resent. A send that never left (connection refused) and a send the
 * broker refused keep their own errors (Issue #36).
 */
export const SEND_UNCONFIRMED = "SEND_UNCONFIRMED";
/**
 * A 2xx answer to `/send-message` that is neither of the two shapes of the protocol (accepted: `ok: true` with `to_id` and
 * `message_id`; refused: `ok: false` with `error`): what the broker did is unknown, so the error carries `requestSent: true`.
 * `undefined` for an answer of the protocol (Issue #36).
 */
export function sendAnswerError(r: unknown): Error | undefined {
  const a = r as { ok?: unknown; to_id?: unknown; message_id?: unknown; error?: unknown } | null;
  if (a !== null && typeof a === "object") {
    if (a.ok === true && typeof a.to_id === "string" && typeof a.message_id === "number") return undefined;
    if (a.ok === false && typeof a.error === "string") return undefined;
  }
  return Object.assign(new Error("the answer to /send-message is not an answer of the protocol"), { requestSent: true });
}
/** The SEND_UNCONFIRMED text for a failed POST whose request had left (`requestSent`), `undefined` for any other failure. */
export function sendUnconfirmedText(e: unknown): string | undefined {
  if ((e as { requestSent?: unknown } | null)?.requestSent !== true) return undefined;
  const why = e instanceof Error ? e.message : String(e);
  return `${SEND_UNCONFIRMED}: no answer from the broker after the request was sent (${why}). The message may or may not have been accepted; it was not resent.`;
}
