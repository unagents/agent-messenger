/**
 * The `web` host: the same peer, tools and MCP dispatcher as the stdio host, served over Streamable HTTP, plus MCP
 * Events (webhook delivery of `message.received`). No stdio process is started or relayed.
 *
 * Lifetimes:
 * - the peer (broker registration, inbox, tool registry) lives as long as the process: one per `web` process
 * - an HTTP session is an id with an idle timeout (`web/http.ts`); creating, deleting or losing one never touches the peer
 * - a subscription belongs to the principal (the bearer token) and lives in the state file until it expires
 *
 * A message is handed to the event hub, which writes the deliveries to disk before the handler returns; the message
 * itself is left unread (KEEP_UNREAD), so its text is read with check_messages. When the write fails the handler
 * throws and the inbox hands the message over again.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { KEEP_UNREAD, createMessengerClient, loadConfig } from "@unagents/messenger-core";
import type { Env, InboundMessage, Logger, MessageHandler } from "@unagents/messenger-core";
import { INSTRUCTIONS } from "@unagents/messenger-core/tools";
import type { ToolResult } from "@unagents/messenger-core/tools";
import { createMcpDispatcher } from "../mcp.js";
import type { RequestContext } from "../mcp.js";
import { VERSION } from "../version.js";
import { EVENT_MESSAGE_RECEIVED, createEventHub, requirePrincipal } from "../web/events.js";
import type { EventHubOptions } from "../web/events.js";
import { createMcpHttpServer, principalOf } from "../web/http.js";

export const WEB_ENV = {
  TOKEN: "AGENT_MESSENGER_WEB_TOKEN",
  /** optional: a second secret accepted as `?token=<value>` on `/mcp`, for clients that can only be given a URL */
  QUERY_TOKEN: "AGENT_MESSENGER_WEB_QUERY_TOKEN",
  /** optional: a secret path segment, `/mcp/<value>` is accepted without `Authorization` (replaces an entry relay that only checked the path) */
  PATH_SECRET: "AGENT_MESSENGER_WEB_PATH_SECRET",
  HOST: "AGENT_MESSENGER_WEB_HOST",
  PORT: "AGENT_MESSENGER_WEB_PORT",
  ALLOWED_HOSTS: "AGENT_MESSENGER_WEB_ALLOWED_HOSTS",
  ALLOWED_ORIGINS: "AGENT_MESSENGER_WEB_ALLOWED_ORIGINS",
  STATE: "AGENT_MESSENGER_WEB_STATE",
  /** development / tests only: also deliver to http: and private addresses */
  ALLOW_PRIVATE: "AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS",
} as const;
export const DEFAULT_WEB_HOST = "127.0.0.1";
export const DEFAULT_WEB_PORT = 7910;
export const MIN_TOKEN_LENGTH = 16;
/** a URL is copied and stored in more places than a header, so the query token is longer */
export const MIN_QUERY_TOKEN_LENGTH = 32;

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

/** No `claude/channel`: an HTTP client gets no notifications; events leave through webhooks. Events are declared as an extension (no `listChanged`: the catalog is fixed). */
export const WEB_CAPABILITIES = {
  tools: {},
  extensions: { [EVENTS_EXTENSION]: {} },
};

export interface StartWebOptions {
  env?: Env;
  log?: Logger;
  host?: string;
  port?: number;
  /** the peer stopped for good (the automatic re-registration lost its name): the entry exits 1 */
  onFatal?: (reason: string) => void;
  /** test seam: event hub timings and the webhook sender */
  hub?: Partial<EventHubOptions>;
  /** test seam */
  sessionIdleMs?: number;
}

export interface WebHandle {
  host: string;
  port: number;
  path: string;
  sessionCount(): number;
  stats(): { subscriptions: number; queued: number; dropped: number };
  /** `handover`: the peer is not unregistered, so a successor that registers the same name takes over its id and unread. */
  close(opts?: { handover?: boolean }): Promise<void>;
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

function isoTime(value: unknown): string {
  const d = typeof value === "string" || typeof value === "number" ? new Date(value) : new Date(NaN);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

export async function startWeb(options: StartWebOptions = {}): Promise<WebHandle> {
  const env: Env = options.env ?? (process.env as Env);
  const log: Logger = options.log ?? ((msg: string) => console.error(`[agent-messenger] ${msg}`));
  const token = (env[WEB_ENV.TOKEN] ?? "").trim();
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`${WEB_ENV.TOKEN} must be set to a secret of at least ${MIN_TOKEN_LENGTH} characters (clients send it as "Authorization: Bearer <token>")`);
  }
  const queryToken = (env[WEB_ENV.QUERY_TOKEN] ?? "").trim();
  if (queryToken !== "") {
    if (!new RegExp(`^[A-Za-z0-9_-]{${MIN_QUERY_TOKEN_LENGTH},}$`).test(queryToken)) {
      throw new Error(`${WEB_ENV.QUERY_TOKEN} must be at least ${MIN_QUERY_TOKEN_LENGTH} characters of A-Z a-z 0-9 _ - (clients send it as "?token=<value>" on /mcp)`);
    }
    if (queryToken === token) throw new Error(`${WEB_ENV.QUERY_TOKEN} must differ from ${WEB_ENV.TOKEN}`);
  }
  const pathSecret = (env[WEB_ENV.PATH_SECRET] ?? "").trim();
  if (pathSecret !== "") {
    if (!new RegExp(`^[A-Za-z0-9_-]{${MIN_QUERY_TOKEN_LENGTH},}$`).test(pathSecret)) {
      throw new Error(`${WEB_ENV.PATH_SECRET} must be at least ${MIN_QUERY_TOKEN_LENGTH} characters of A-Z a-z 0-9 _ - (clients use it as "/mcp/<value>")`);
    }
    if (pathSecret === token || pathSecret === queryToken) throw new Error(`${WEB_ENV.PATH_SECRET} must differ from ${WEB_ENV.TOKEN} and ${WEB_ENV.QUERY_TOKEN}`);
  }
  const host = options.host ?? ((env[WEB_ENV.HOST] ?? "").trim() || DEFAULT_WEB_HOST);
  const portText = (env[WEB_ENV.PORT] ?? "").trim();
  const port = options.port ?? (portText === "" ? DEFAULT_WEB_PORT : Number(portText));
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`${WEB_ENV.PORT} is not a port number`);
  const cfg = loadConfig(env, options.log);
  const principal = principalOf(token);
  const stateFile = (env[WEB_ENV.STATE] ?? "").trim() || join(homedir(), ".agent-messenger", "web", `events-${port}.json`);

  const allowPrivate = options.hub?.allowPrivate ?? env[WEB_ENV.ALLOW_PRIVATE] === "1";
  // private callbacks are for a local fixture: with a bind other people can reach, a subscriber could make this
  // process POST into the local network, so the combination does not start
  if (allowPrivate && !(host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host))) {
    throw new Error(`${WEB_ENV.ALLOW_PRIVATE} is only allowed with a loopback ${WEB_ENV.HOST} (got ${host})`);
  }
  if (allowPrivate) log("web: WARNING private callbacks are allowed (http: and private addresses): development only");

  const hub = createEventHub({
    stateFile,
    principal,
    log,
    ...options.hub,
    allowPrivate,
  });

  let fatal = false;
  const client = createMessengerClient({
    env,
    log,
    config: cfg,
    autoStartBroker: true,
    startEnvLocalBroker: true,
    onState: (e) => {
      if (e.state === "failed" && !fatal) {
        fatal = true;
        if (options.onFatal) options.onFatal("the peer lost its registration (name taken)");
      }
    },
  });

  // registered before connect, so no message passes without becoming an event
  const onMessage = async (m: InboundMessage): Promise<typeof KEEP_UNREAD> => {
    const broker = await client.getBroker();
    hub.publish({
      // message ids are per broker
      key: `${broker.id || broker.url}:${m.id}`,
      timestamp: isoTime(m.sent_at),
      from: { id: m.from_id, name: m.from_name ?? "" },
      data: {
        message_id: m.id,
        from_id: m.from_id,
        from_name: m.from_name ?? "",
        to_id: client.peer.id ?? "",
        to_name: client.peer.name ?? "",
        mode: m.mode ?? "pull",
        sent_at: isoTime(m.sent_at),
      },
    });
    return KEEP_UNREAD;
  };
  client.onMessage(onMessage as unknown as MessageHandler);

  await client.connect();

  const dispatcher = createMcpDispatcher({
    serverInfo: { name: "agent-messenger", version: VERSION },
    capabilities: WEB_CAPABILITIES,
    instructions: INSTRUCTIONS,
  });
  const registry = client.registry;
  dispatcher.setRequestHandler("tools/list", () => ({ tools: registry.list() }));
  dispatcher.setRequestHandler("tools/call", async (params: unknown, ctx?: RequestContext): Promise<ToolResult> => {
    const p = (params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
    // the HTTP client went away before the reply: check_messages puts what it took back as unread (form 114 (6))
    return registry.call(p.name ?? "", p.arguments ?? {}, { signal: ctx?.signal });
  });
  const who = (ctx?: RequestContext): string => requirePrincipal(ctx?.principal);
  dispatcher.setRequestHandler("events/list", () => hub.list());
  dispatcher.setRequestHandler("events/subscribe", (params, ctx) => hub.subscribe(who(ctx), params));
  dispatcher.setRequestHandler("events/unsubscribe", (params, ctx) => hub.unsubscribe(who(ctx), params));

  const http = createMcpHttpServer({
    dispatcher,
    token,
    queryToken: queryToken || undefined,
    pathSecret: pathSecret || undefined,
    host,
    port,
    allowedHosts: list(env[WEB_ENV.ALLOWED_HOSTS]),
    allowedOrigins: list(env[WEB_ENV.ALLOWED_ORIGINS]),
    sessionIdleMs: options.sessionIdleMs,
    log,
  });
  let bound: { host: string; port: number };
  try {
    bound = await http.listen();
  } catch (e) {
    await client.close();
    throw e;
  }
  hub.start();
  log(`web: MCP (Streamable HTTP) on http://${bound.host.includes(":") ? `[${bound.host}]` : bound.host}:${bound.port}/mcp, events: ${EVENT_MESSAGE_RECEIVED}, state ${stateFile}, query token: ${queryToken ? "on" : "off"}, secret path: ${pathSecret ? "on" : "off"}`);

  let closing: Promise<void> | null = null;
  return {
    host: bound.host,
    port: bound.port,
    path: "/mcp",
    sessionCount: () => http.sessionCount(),
    stats: () => hub.stats(),
    close(opts) {
      closing ??= (async () => {
        await http.close();
        await hub.stop();
        await client.close(undefined, { handover: opts?.handover === true });
      })();
      return closing;
    },
  };
}
