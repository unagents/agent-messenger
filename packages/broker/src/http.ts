import {
  createApp,
  createRouter,
  defineEventHandler,
  getQuery,
  getRequestHeader,
  readRawBody,
  send,
  setResponseStatus,
  type App,
  type H3Event,
} from "h3";
import type { BrokerErrorResponse, BrokerPostRoute, HealthResponse, ProtocolRoute, RelayMessagesRequest, WatchRoute } from "@unagents/messenger-protocol";
import { BROKER_POST_ROUTES, EVENTS_ROUTE, FEATURE_ENVELOPE, FEATURE_EVENTS, FEATURE_PROTOCOL_NOTICE, HEALTH_ROUTE, MESH_SYNC_ROUTE, PROTOCOL_ROUTES, RELAY_ROUTE, WATCH_ROUTES } from "@unagents/messenger-protocol";
import { BadRequestError } from "./handlers.js";
import type { EventHub } from "./events.js";
import type { BrokerHandlers } from "./handlers.js";

export interface HttpAppOptions {
  handlers: BrokerHandlers;
  version: string;
  id: string;
  /** Reported in `/health`; the port the server actually listens on. */
  port: () => number;
  token: string;
  /** Reported in `/health` (as `fallback: true`) when the broker is a local fallback. */
  fallback?: boolean;
  /** Answer `POST /mesh/sync`; when false the route does not exist (404), like on a 0.6.x broker. */
  mesh?: boolean;
  /** channel-push: serve `GET /events` with this hub and report `features: ["events"]` in `/health`. */
  events?: EventHub;
}

/**
 * Build the h3 app. Transport rules are those of `legacy/src/broker.js`:
 *
 * - `GET /health` → `{status, version, id, port, peers}`
 * - any other non-POST → `200 text/plain "agent-messenger broker <version>\n"`
 * - POST without a matching bearer token (when one is set) → `401 {error:"unauthorized"}`
 * - POST to an unknown path → `404 {error:"not found"}`
 * - empty body = `{}`; a malformed send (`BadRequestError`) → `400 {error:<message>}`; invalid JSON or a throwing handler → `500 {error:<message>}`
 */
export function createBrokerApp(opts: HttpAppOptions): App {
  const routes = opts.handlers.routes();
  const protocolRoutes = opts.handlers.protocolRoutes();
  const watchRoutes = opts.handlers.watchRoutes();
  const router = createRouter();

  router.get(HEALTH_ROUTE, defineEventHandler((): HealthResponse => ({
    status: "ok",
    version: opts.version,
    id: opts.id,
    port: opts.port(),
    peers: opts.handlers.alivePeerCount(),
    ...(opts.fallback ? { fallback: true as const } : {}),
    ...(opts.mesh ? { mesh: true as const } : {}),
    // envelope (0.14.0) is always carried; events only when the hub is on
    // protocol notices go out on /events, so the feature is reported only with it
    features: opts.events ? [FEATURE_EVENTS, FEATURE_ENVELOPE, FEATURE_PROTOCOL_NOTICE] : [FEATURE_ENVELOPE],
  })));

  if (opts.events) {
    const hub = opts.events;
    router.get(EVENTS_ROUTE, defineEventHandler(async (event) => {
      if (!authorized(event, opts.token)) return unauthorized(event);
      const q = getQuery(event);
      const id = String(q.id ?? "");
      // design 形82: pid / hostname of the registering process, when the client sends them
      const pid = q.pid === undefined || q.pid === "" ? undefined : Number(q.pid);
      const hostname = q.hostname === undefined ? undefined : String(q.hostname);
      if (!id || (pid !== undefined && !Number.isInteger(pid)) || !opts.handlers.streamOpened(id, pid, hostname)) {
        setResponseStatus(event, 404);
        return { error: "unknown peer (re-register)" } satisfies BrokerErrorResponse;
      }
      const res = event.node.res;
      hub.open(id, res);
      // the stream lives until the socket closes; h3 sees the response as handled (headers sent)
      await new Promise<void>((resolve) => res.on("close", () => resolve()));
    }));
  }

  const post = (route: string, run: (body: unknown) => unknown) =>
    router.post(route, defineEventHandler(async (event) => {
      if (!authorized(event, opts.token)) return unauthorized(event);
      try {
        return run(await readJson(event));
      } catch (e) {
        setResponseStatus(event, e instanceof BadRequestError ? 400 : 500);
        return { error: (e as Error).message } satisfies BrokerErrorResponse;
      }
    }));

  for (const route of BROKER_POST_ROUTES) post(route, (body) => routes[route as BrokerPostRoute](body as never));
  post(RELAY_ROUTE, (body) => opts.handlers.relayMessages(body as RelayMessagesRequest));
  for (const route of PROTOCOL_ROUTES) post(route, (body) => protocolRoutes[route as ProtocolRoute](body as never));
  for (const route of WATCH_ROUTES) post(route, (body) => watchRoutes[route as WatchRoute](body as never));

  if (opts.mesh) post(MESH_SYNC_ROUTE, (body) => opts.handlers.meshSync(body as never));

  const app = createApp();
  app.use(router);
  // fallback: non-POST banner, or POST to an unknown path
  app.use(defineEventHandler(async (event) => {
    if (event.method !== "POST") {
      return send(event, `agent-messenger broker ${opts.version}\n`, "text/plain");
    }
    if (!authorized(event, opts.token)) return unauthorized(event);
    setResponseStatus(event, 404);
    return { error: "not found" } satisfies BrokerErrorResponse;
  }));
  return app;
}

function authorized(event: H3Event, token: string): boolean {
  return !token || getRequestHeader(event, "authorization") === `Bearer ${token}`;
}

function unauthorized(event: H3Event): BrokerErrorResponse {
  setResponseStatus(event, 401);
  return { error: "unauthorized" };
}

/** Same semantics as `readJson` in `legacy/src/broker.js`: empty body → `{}`, bad JSON → throws. */
async function readJson(event: H3Event): Promise<unknown> {
  const raw = await readRawBody(event, "utf8");
  return raw ? JSON.parse(raw) : {};
}
