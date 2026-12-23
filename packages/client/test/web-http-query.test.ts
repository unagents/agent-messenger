/**
 * `web` command, the optional query token (`?token=<value>` on the MCP path, src/web/http.ts): a second secret for a
 * client that can only be given a URL. Off unless configured; bearer authentication is unchanged either way.
 */
import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WEB_ENV, startWeb } from "../src/hosts/web.js";
import { createMcpDispatcher } from "../src/mcp.js";
import { createMcpHttpServer, type McpHttpServer } from "../src/web/http.js";

const TOKEN = "web-http-test-token-0123456789";
const QUERY = "q".repeat(8) + "0123456789abcdef0123456789ABCDEF_-";

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: any;
}

/** No Authorization unless the caller passes one. */
function call(port: number, o: { method?: string; path?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Reply> {
  const text = o.body === undefined ? undefined : JSON.stringify(o.body);
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", ...(o.headers ?? {}) };
  return new Promise<Reply>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method: o.method ?? "POST", path: o.path ?? "/mcp", headers, agent: false }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (buf += c));
      res.on("end", () => {
        let json: unknown = undefined;
        try {
          json = buf ? JSON.parse(buf) : undefined;
        } catch {
          // not JSON
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text: buf, json });
      });
    });
    req.on("error", reject);
    req.end(text);
  });
}

const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } };
const ECHO = { jsonrpc: "2.0", id: 7, method: "x/echo", params: { v: 1 } };
const BEARER = { authorization: `Bearer ${TOKEN}` };
const OK = `/mcp?token=${QUERY}`;

let servers: McpHttpServer[] = [];
afterEach(async () => {
  for (const s of servers) await s.close();
  servers = [];
});

async function start(queryToken?: string, pathSecret?: string) {
  const dispatcher = createMcpDispatcher({ serverInfo: { name: "t", version: "0" }, capabilities: { tools: {} }, instructions: "i" });
  dispatcher.setRequestHandler("x/echo", (params, ctx) => ({ params, session: ctx?.session, principal: ctx?.principal }));
  const logs: string[] = [];
  const server = createMcpHttpServer({ dispatcher, token: TOKEN, queryToken, pathSecret, host: "127.0.0.1", port: 0, log: (m) => logs.push(m) });
  servers.push(server);
  const { port } = await server.listen();
  return { server, port, logs };
}

describe("web: query token", () => {
  it("is off unless configured: the query is ignored and the bearer token decides", async () => {
    const { port, server } = await start();
    expect((await call(port, { path: OK, body: INIT })).status).toBe(401);
    expect((await call(port, { path: `/mcp?token=${TOKEN}`, body: INIT })).status).toBe(401);
    expect(server.sessionCount()).toBe(0);
    expect((await call(port, { path: "/mcp?token=anything&x=1", body: INIT, headers: BEARER })).status).toBe(200);
    expect((await call(port, { body: INIT, headers: BEARER })).status).toBe(200);
  });

  it("accepts exactly one right token for initialize, POST, notification and DELETE, as the bearer principal", async () => {
    const { port, server } = await start(QUERY);
    const init = await call(port, { path: OK, body: INIT });
    expect(init.status).toBe(200);
    const sid = init.headers["mcp-session-id"] as string;
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    const note = await call(port, { path: OK, body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: { "mcp-session-id": sid } });
    expect(note.status).toBe(202);
    const echo = await call(port, { path: `/mcp?a=1&token=${QUERY}&b=2`, body: ECHO, headers: { "mcp-session-id": sid } });
    expect(echo.status).toBe(200);
    expect(echo.json.result).toEqual({ params: { v: 1 }, session: sid, principal: server.principal });
    // the same session through the bearer header: one principal, two ways in
    const viaBearer = await call(port, { body: ECHO, headers: { ...BEARER, "mcp-session-id": sid } });
    expect(viaBearer.status).toBe(200);
    expect(viaBearer.json.result.principal).toBe(server.principal);
    // both, both right
    expect((await call(port, { path: OK, body: ECHO, headers: { ...BEARER, "mcp-session-id": sid } })).status).toBe(200);
    expect((await call(port, { method: "GET", path: OK })).status).toBe(405);
    expect((await call(port, { method: "DELETE", path: OK, headers: { "mcp-session-id": sid } })).status).toBe(204);
    expect(server.sessionCount()).toBe(0);
    for (const r of [init, note, echo]) {
      expect(r.text).not.toContain(QUERY);
      expect(JSON.stringify(r.headers)).not.toContain(QUERY);
      expect(r.headers.location).toBeUndefined();
    }
  });

  it("rejects a missing, wrong, empty or repeated token, and a right one next to a wrong Authorization", async () => {
    const { port, server, logs } = await start(QUERY);
    const bad = [
      "/mcp",
      "/mcp?",
      "/mcp?token=",
      "/mcp?token",
      `/mcp?token=${QUERY.slice(0, -1)}x`,
      `/mcp?token=${QUERY}x`,
      `/mcp?token=${QUERY.slice(0, -1)}`,
      `/mcp?token=${TOKEN}`,
      `/mcp?token=${QUERY}&token=${QUERY}`,
      `/mcp?token=${QUERY}&token=wrong`,
      `/mcp?token=wrong&token=${QUERY}`,
      `/mcp?token=${QUERY}&token=`,
      `/mcp?Token=${QUERY}`,
      `/mcp?key=${QUERY}`,
    ];
    for (const path of bad) {
      for (const method of ["POST", "DELETE"]) {
        const r = await call(port, { method, path, body: method === "POST" ? INIT : undefined });
        expect([path, method, r.status]).toEqual([path, method, 401]);
        expect(r.headers["www-authenticate"]).toBe("Bearer");
        expect(r.text).not.toContain(QUERY);
      }
    }
    expect((await call(port, { path: OK, body: INIT, headers: { authorization: "Bearer wrong-token-wrong-token" } })).status).toBe(401);
    expect((await call(port, { path: OK, body: INIT, headers: { authorization: `Basic ${TOKEN}` } })).status).toBe(401);
    // a wrong or repeated query token is not rescued by a right bearer token
    expect((await call(port, { path: "/mcp?token=wrong", body: INIT, headers: BEARER })).status).toBe(401);
    expect((await call(port, { path: `/mcp?token=${QUERY}&token=${QUERY}`, body: INIT, headers: BEARER })).status).toBe(401);
    expect(server.sessionCount()).toBe(0);
    // the token opens only the MCP path
    expect((await call(port, { path: `/other?token=${QUERY}`, body: INIT })).status).toBe(404);
    expect((await call(port, { path: `/mcp/x?token=${QUERY}`, body: INIT })).status).toBe(404);
    expect((await call(port, { method: "GET", path: "/health" })).status).toBe(200);
    // bearer alone still works, other query parameters are still ignored
    expect((await call(port, { body: INIT, headers: BEARER })).status).toBe(200);
    expect((await call(port, { path: "/mcp?x=1", body: INIT, headers: BEARER })).status).toBe(200);
    expect(logs.join("\n")).not.toContain(QUERY);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });

  it("startWeb refuses a short, malformed or reused query token before it connects anywhere", async () => {
    const base = { [WEB_ENV.TOKEN]: TOKEN };
    const logs: string[] = [];
    const log = (m: string) => logs.push(m);
    for (const v of ["short", "x".repeat(31), `${"x".repeat(40)}&y`, `${"x".repeat(40)} y`]) {
      await expect(startWeb({ env: { ...base, [WEB_ENV.QUERY_TOKEN]: v }, log })).rejects.toThrow(/AGENT_MESSENGER_WEB_QUERY_TOKEN must be at least 32/);
    }
    const same = "s".repeat(40);
    await expect(startWeb({ env: { [WEB_ENV.TOKEN]: same, [WEB_ENV.QUERY_TOKEN]: same }, log })).rejects.toThrow(/must differ/);
    for (const v of ["short", "x".repeat(31), `${"x".repeat(40)}/y`, `${"x".repeat(40)}?y`]) {
      await expect(startWeb({ env: { ...base, [WEB_ENV.PATH_SECRET]: v }, log })).rejects.toThrow(/AGENT_MESSENGER_WEB_PATH_SECRET must be at least 32/);
    }
    await expect(startWeb({ env: { [WEB_ENV.TOKEN]: same, [WEB_ENV.PATH_SECRET]: same }, log })).rejects.toThrow(/AGENT_MESSENGER_WEB_PATH_SECRET must differ/);
    await expect(startWeb({ env: { ...base, [WEB_ENV.QUERY_TOKEN]: same, [WEB_ENV.PATH_SECRET]: same }, log })).rejects.toThrow(/AGENT_MESSENGER_WEB_PATH_SECRET must differ/);
    expect(logs).toEqual([]);
  });
});

const GATE = "g".repeat(8) + "0123456789abcdef0123456789ABCDEF_-";
const GATE_PATH = `/mcp/${GATE}`;

describe("web: secret path", () => {
  it("is off unless configured: every path under /mcp/ is 404, with or without the bearer token", async () => {
    const { port, server } = await start();
    expect((await call(port, { path: GATE_PATH, body: INIT })).status).toBe(404);
    expect((await call(port, { path: GATE_PATH, body: INIT, headers: BEARER })).status).toBe(404);
    expect(server.sessionCount()).toBe(0);
    expect((await call(port, { body: INIT, headers: BEARER })).status).toBe(200);
  });

  it("accepts the exact path without Authorization for initialize, POST, notification and DELETE, as the bearer principal", async () => {
    const { port, server, logs } = await start(undefined, GATE);
    const init = await call(port, { path: GATE_PATH, body: INIT });
    expect(init.status).toBe(200);
    const sid = init.headers["mcp-session-id"] as string;
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    const note = await call(port, { path: GATE_PATH, body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: { "mcp-session-id": sid } });
    expect(note.status).toBe(202);
    const echo = await call(port, { path: `${GATE_PATH}?x=1`, body: ECHO, headers: { "mcp-session-id": sid } });
    expect(echo.status).toBe(200);
    expect(echo.json.result).toEqual({ params: { v: 1 }, session: sid, principal: server.principal });
    // the same session through the plain path and the bearer header: one principal
    const viaBearer = await call(port, { body: ECHO, headers: { ...BEARER, "mcp-session-id": sid } });
    expect(viaBearer.status).toBe(200);
    expect(viaBearer.json.result.principal).toBe(server.principal);
    // the secret path and a right bearer token together
    expect((await call(port, { path: GATE_PATH, body: ECHO, headers: { ...BEARER, "mcp-session-id": sid } })).status).toBe(200);
    // no query token is configured: a `token` parameter is ignored, as on the plain path
    expect((await call(port, { path: `${GATE_PATH}?token=anything`, body: ECHO, headers: { "mcp-session-id": sid } })).status).toBe(200);
    expect((await call(port, { method: "GET", path: GATE_PATH })).status).toBe(405);
    expect((await call(port, { method: "DELETE", path: GATE_PATH, headers: { "mcp-session-id": sid } })).status).toBe(204);
    expect(server.sessionCount()).toBe(0);
    for (const r of [init, note, echo]) {
      expect(r.text).not.toContain(GATE);
      expect(JSON.stringify(r.headers)).not.toContain(GATE);
      expect(r.headers.location).toBeUndefined();
    }
    expect(logs.join("\n")).not.toContain(GATE);
  });

  it("answers 404 for any other path, and 401 for a wrong Authorization or query token next to the right path", async () => {
    const { port, server, logs } = await start(QUERY, GATE);
    const notFound = [
      "/mcp/",
      `/mcp/${GATE}x`,
      `/mcp/${GATE.slice(0, -1)}`,
      `/mcp/${GATE.slice(0, -1)}x`,
      `/mcp/${GATE}/`,
      `/mcp/${GATE}/x`,
      `/mcp//${GATE}`,
      `/MCP/${GATE}`,
      `/${GATE}`,
      `/other/${GATE}`,
      `/mcp/${QUERY}`,
      `/mcp/${TOKEN}`,
      `/mcp/x?token=${QUERY}`,
    ];
    for (const path of notFound) {
      for (const method of ["POST", "DELETE"]) {
        for (const headers of [{}, BEARER]) {
          const r = await call(port, { method, path, body: method === "POST" ? INIT : undefined, headers });
          expect([path, method, r.status]).toEqual([path, method, 404]);
          expect(r.text).not.toContain(GATE);
        }
      }
    }
    const unauthorized: { path: string; headers?: Record<string, string> }[] = [
      { path: GATE_PATH, headers: { authorization: "Bearer wrong-token-wrong-token" } },
      { path: GATE_PATH, headers: { authorization: `Basic ${TOKEN}` } },
      { path: `${GATE_PATH}?token=wrong` },
      { path: `${GATE_PATH}?token=` },
      { path: `${GATE_PATH}?token=${QUERY}&token=${QUERY}` },
      { path: `${GATE_PATH}?token=wrong`, headers: BEARER },
      { path: "/mcp" },
    ];
    for (const u of unauthorized) {
      const r = await call(port, { path: u.path, body: INIT, headers: u.headers });
      expect([u.path.replace(GATE, "<gate>").replace(QUERY, "<query>"), Object.keys(u.headers ?? {}), r.status]).toEqual([u.path.replace(GATE, "<gate>").replace(QUERY, "<query>"), Object.keys(u.headers ?? {}), 401]);
      expect(r.text).not.toContain(GATE);
    }
    expect(server.sessionCount()).toBe(0);
    // every way in that is right still works, alone or together
    expect((await call(port, { path: GATE_PATH, body: INIT })).status).toBe(200);
    expect((await call(port, { path: `${GATE_PATH}?token=${QUERY}`, body: INIT })).status).toBe(200);
    expect((await call(port, { path: OK, body: INIT })).status).toBe(200);
    expect((await call(port, { body: INIT, headers: BEARER })).status).toBe(200);
    expect((await call(port, { method: "GET", path: "/health" })).status).toBe(200);
    expect(logs.join("\n")).not.toContain(GATE);
    expect(logs.join("\n")).not.toContain(QUERY);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });
});
