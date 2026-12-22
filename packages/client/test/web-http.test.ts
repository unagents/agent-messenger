/**
 * `web` command, the Streamable HTTP transport (src/web/http.ts) in front of the shared dispatcher (src/mcp.ts):
 * authentication, Host / Origin checks, session lifetime. Raw HTTP, no MCP SDK.
 */
import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createMcpDispatcher } from "../src/mcp.js";
import { createMcpHttpServer, type McpHttpServer } from "../src/web/http.js";

const TOKEN = "web-http-test-token-0123456789";

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: any;
}

function call(port: number, o: { method?: string; path?: string; headers?: Record<string, string | undefined>; body?: unknown; raw?: string } = {}): Promise<Reply> {
  const text = o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  const headers: Record<string, string> = {};
  const all: Record<string, string | undefined> = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...(o.headers ?? {}) };
  for (const [k, v] of Object.entries(all)) if (v !== undefined) headers[k] = v;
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

let servers: McpHttpServer[] = [];
afterEach(async () => {
  for (const s of servers) await s.close();
  servers = [];
});

async function start(extra: Partial<Parameters<typeof createMcpHttpServer>[0]> = {}) {
  const dispatcher = createMcpDispatcher({ serverInfo: { name: "t", version: "0" }, capabilities: { tools: {} }, instructions: "i" });
  const seen: { session?: string; principal?: string }[] = [];
  dispatcher.setRequestHandler("x/echo", (params, ctx) => {
    seen.push({ session: ctx?.session, principal: ctx?.principal });
    return { params, session: ctx?.session, principal: ctx?.principal };
  });
  dispatcher.setRequestHandler("x/fail", () => {
    throw Object.assign(new Error("nope"), { code: -32015, data: { reason: "r" } });
  });
  const server = createMcpHttpServer({ dispatcher, token: TOKEN, host: "127.0.0.1", port: 0, ...extra });
  servers.push(server);
  const { port } = await server.listen();
  const open = async () => {
    const r = await call(port, { body: INIT });
    expect(r.status).toBe(200);
    const id = r.headers["mcp-session-id"];
    expect(typeof id).toBe("string");
    return id as string;
  };
  return { server, port, open, seen };
}

describe("web: Streamable HTTP transport", () => {
  it("refuses to start without a token", () => {
    const dispatcher = createMcpDispatcher({ serverInfo: { name: "t", version: "0" }, capabilities: {}, instructions: "" });
    expect(() => createMcpHttpServer({ dispatcher, token: "" })).toThrow(/token/);
  });

  it("health needs no token; everything on /mcp does", async () => {
    const { port, server } = await start();
    const h = await call(port, { method: "GET", path: "/health", headers: { authorization: undefined } });
    expect(h.status).toBe(200);
    expect(h.json).toEqual({ ok: true });
    const none = await call(port, { body: INIT, headers: { authorization: undefined } });
    expect(none.status).toBe(401);
    expect(none.headers["www-authenticate"]).toBe("Bearer");
    expect((await call(port, { body: INIT, headers: { authorization: "Bearer wrong-token-wrong-token" } })).status).toBe(401);
    expect((await call(port, { body: INIT, headers: { authorization: `Basic ${TOKEN}` } })).status).toBe(401);
    expect((await call(port, { method: "DELETE", headers: { authorization: undefined } })).status).toBe(401);
    expect(server.sessionCount()).toBe(0);
    expect((await call(port, { body: INIT, path: "/other" })).status).toBe(404);
  });

  it("initialize opens a session; requests need it; the handler sees session and principal", async () => {
    const { port, server, open, seen } = await start();
    const init = await call(port, { body: INIT });
    expect(init.status).toBe(200);
    expect(init.json.result.protocolVersion).toBe("2025-06-18");
    expect(init.json.result.serverInfo.name).toBe("t");
    const a = init.headers["mcp-session-id"] as string;
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    const b = await open();
    expect(b).not.toBe(a);
    expect(server.sessionCount()).toBe(2);

    const echo = { jsonrpc: "2.0", id: 7, method: "x/echo", params: { v: 1 } };
    expect((await call(port, { body: echo })).status).toBe(400);
    expect((await call(port, { body: echo, headers: { "mcp-session-id": "00000000-0000-4000-8000-000000000000" } })).status).toBe(404);
    const ra = await call(port, { body: echo, headers: { "mcp-session-id": a } });
    expect(ra.status).toBe(200);
    expect(ra.json).toEqual({ jsonrpc: "2.0", id: 7, result: { params: { v: 1 }, session: a, principal: server.principal } });
    const rb = await call(port, { body: echo, headers: { "mcp-session-id": b } });
    expect(rb.json.result.session).toBe(b);
    expect(seen.map((s) => s.session)).toEqual([a, b]);
    // the principal is derived from the token, never the token itself
    expect(server.principal).not.toContain(TOKEN);

    const fail = await call(port, { body: { jsonrpc: "2.0", id: 8, method: "x/fail" }, headers: { "mcp-session-id": a } });
    expect(fail.status).toBe(200);
    expect(fail.json.error).toEqual({ code: -32015, message: "nope", data: { reason: "r" } });
    const unknown = await call(port, { body: { jsonrpc: "2.0", id: 9, method: "x/none" }, headers: { "mcp-session-id": a } });
    expect(unknown.json.error.code).toBe(-32601);
    const note = await call(port, { body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: { "mcp-session-id": a } });
    expect(note.status).toBe(202);
    expect(note.text).toBe("");
  });

  it("DELETE ends only that session; GET is not offered", async () => {
    const { port, server, open } = await start();
    const a = await open();
    const b = await open();
    const echo = { jsonrpc: "2.0", id: 1, method: "x/echo" };
    const get = await call(port, { method: "GET", headers: { "mcp-session-id": a } });
    expect(get.status).toBe(405);
    expect((await call(port, { method: "DELETE" })).status).toBe(400);
    expect((await call(port, { method: "DELETE", headers: { "mcp-session-id": a } })).status).toBe(204);
    expect((await call(port, { method: "DELETE", headers: { "mcp-session-id": a } })).status).toBe(404);
    expect((await call(port, { body: echo, headers: { "mcp-session-id": a } })).status).toBe(404);
    expect((await call(port, { body: echo, headers: { "mcp-session-id": b } })).status).toBe(200);
    expect(server.sessionCount()).toBe(1);
  });

  it("an idle session expires; an active one does not", async () => {
    let t = 1_000_000;
    const { port, server, open } = await start({ now: () => t, sessionIdleMs: 1000 });
    const a = await open();
    const b = await open();
    const echo = { jsonrpc: "2.0", id: 1, method: "x/echo" };
    t += 800;
    expect((await call(port, { body: echo, headers: { "mcp-session-id": a } })).status).toBe(200);
    t += 800;
    expect((await call(port, { body: echo, headers: { "mcp-session-id": a } })).status).toBe(200);
    expect((await call(port, { body: echo, headers: { "mcp-session-id": b } })).status).toBe(404);
    t += 2000;
    expect(server.sweep()).toBe(1);
    expect(server.sessionCount()).toBe(0);
    // a new initialize works after the old session is gone
    expect(await open()).not.toBe(a);
  });

  it("limits the number of sessions and frees expired ones first", async () => {
    let t = 1_000_000;
    const { port, open } = await start({ now: () => t, sessionIdleMs: 1000, maxSessions: 2 });
    await open();
    await open();
    const full = await call(port, { body: INIT });
    expect(full.status).toBe(503);
    expect(full.headers["mcp-session-id"]).toBeUndefined();
    t += 5000;
    await open();
  });

  it("checks Host and Origin (DNS rebinding)", async () => {
    const { port } = await start({ allowedOrigins: ["https://app.example.com"] });
    expect((await call(port, { body: INIT, headers: { host: "evil.example.com" } })).status).toBe(403);
    expect((await call(port, { method: "GET", path: "/health", headers: { host: "evil.example.com" } })).status).toBe(403);
    expect((await call(port, { body: INIT, headers: { host: `localhost:${port}` } })).status).toBe(200);
    expect((await call(port, { body: INIT, headers: { origin: "https://evil.example.com" } })).status).toBe(403);
    expect((await call(port, { body: INIT, headers: { origin: "https://app.example.com" } })).status).toBe(200);
    const other = await start({ allowedHosts: ["mcp.example.com"] });
    expect((await call(other.port, { body: INIT, headers: { host: "mcp.example.com" } })).status).toBe(200);
    expect((await call(other.port, { body: INIT, headers: { origin: "http://127.0.0.1" } })).status).toBe(403);
  });

  it("rejects malformed requests without opening a session", async () => {
    const { port, server, open } = await start({ maxBodyBytes: 1024 });
    expect((await call(port, { raw: "{not json" })).status).toBe(400);
    expect((await call(port, { raw: "[]" })).status).toBe(400);
    expect((await call(port, { body: INIT, headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await call(port, { body: INIT, headers: { accept: "text/html" } })).status).toBe(406);
    expect((await call(port, { body: INIT, headers: { "mcp-protocol-version": "1999-01-01" } })).status).toBe(400);
    expect((await call(port, { body: { ...INIT, pad: "x".repeat(5000) } })).status).toBe(413);
    expect(server.sessionCount()).toBe(0);
    const a = await open();
    expect((await call(port, { body: INIT, headers: { "mcp-session-id": a } })).status).toBe(400);
    expect(server.sessionCount()).toBe(1);
  });
});

import { startWeb } from "../src/hosts/web.js";

describe("web: review A3 findings", () => {
  it("concurrent initialize requests cannot pass the session limit", async () => {
    const { port } = await start({ maxSessions: 2 });
    const all = await Promise.all(Array.from({ length: 8 }, () => call(port, { body: INIT })));
    const ok = all.filter((r) => r.status === 200 && typeof r.headers["mcp-session-id"] === "string");
    const full = all.filter((r) => r.status === 503);
    expect(ok).toHaveLength(2);
    expect(full).toHaveLength(6);
    for (const r of full) expect(r.headers["mcp-session-id"]).toBeUndefined();
    expect(servers[servers.length - 1].sessionCount()).toBe(2);
  });

  it("private callbacks with a bind that is not loopback do not start", async () => {
    const base = { AGENT_MESSENGER_WEB_TOKEN: TOKEN, AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS: "1", AGENT_MESSENGER_CONFIG: "/nonexistent/agent-messenger-no-config.json", AGENT_MESSENGER_DISCOVERY: "off" };
    for (const host of ["0.0.0.0", "::", "192.168.1.10", "example.com"]) {
      await expect(startWeb({ env: { ...base, AGENT_MESSENGER_WEB_HOST: host } as never, port: 0, log: () => {} }), host).rejects.toThrow(/only allowed with a loopback/);
    }
    await expect(startWeb({ env: base as never, host: "0.0.0.0", port: 0, log: () => {} })).rejects.toThrow(/only allowed with a loopback/);
  });
});
