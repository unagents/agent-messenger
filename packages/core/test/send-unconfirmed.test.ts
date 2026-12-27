/**
 * Issue #36 (BR-F): a send whose request left and got no answer is told apart from a send that never left and from a
 * broker refusal. Only the first is SEND_UNCONFIRMED; nothing is resent in any case.
 *
 * Isolation: 127.0.0.1 only, OS-picked ports, raw TCP servers; no broker process.
 */
import { createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { AgentMessenger, CodedError, createBrokerClient, SEND_UNCONFIRMED } from "../src/index.js";
import { sendUnconfirmedText } from "../src/constants.js";
import { createInbox } from "../src/inbox.js";
import { createPeerState } from "../src/peer.js";
import { createToolRegistry } from "../src/tools/registry.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const dir = mkdtempSync(join(tmpdir(), "am-send-unconfirmed-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Mode = "drop" | "garbage" | { status: number; body: string } | { raw: string };

/** A TCP server that reads one request and then: closes without answering, answers a 2xx that is not JSON, or answers `status` + `body`. */
async function server(mode: Mode): Promise<{ url: string; requests: () => number }> {
  let requests = 0;
  const socks = new Set<Socket>();
  const srv = createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
    s.once("data", () => {
      requests++;
      if (mode === "drop") {
        s.destroy();
        return;
      }
      if (typeof mode === "object" && "raw" in mode) {
        // the whole answer as given (e.g. one with no Content-Length, read until the close)
        s.end(mode.raw);
        return;
      }
      const status = mode === "garbage" ? 200 : mode.status;
      const body = mode === "garbage" ? "<html>not json" : mode.body;
      s.end(`HTTP/1.1 ${status} X\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        for (const x of socks) x.destroy();
        srv.close(() => r());
      })
  );
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, requests: () => requests };
}

/** A port nothing listens on. */
async function closedUrl(): Promise<string> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return `http://127.0.0.1:${port}`;
}

function registryOn(url: string) {
  const broker = createBrokerClient("");
  broker.setUrl(url);
  const peer = createPeerState({ name: "me", hostname: "h", cwd: "/w" });
  peer.id = "me-id";
  const inbox = createInbox({ broker, peer, log: () => {} });
  return createToolRegistry({ broker, peer, inbox });
}

const textOf = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join("\n");

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected a rejection");
}

describe("broker client: was the request sent (#36)", () => {
  it("connection refused: requestSent is false", async () => {
    const b = createBrokerClient("");
    b.setUrl(await closedUrl());
    const e = await caught(b.post("/send-message" as never, {} as never));
    expect((e as { requestSent?: unknown }).requestSent).toBe(false);
    expect(sendUnconfirmedText(e)).toBeUndefined();
  });

  it("the connection closes after the request with no answer: requestSent is true", async () => {
    const s = await server("drop");
    const b = createBrokerClient("");
    b.setUrl(s.url);
    const e = await caught(b.post("/send-message" as never, {} as never));
    expect((e as { requestSent?: unknown }).requestSent).toBe(true);
    expect(sendUnconfirmedText(e)).toMatch(/^SEND_UNCONFIRMED: /);
    expect(s.requests()).toBe(1);
  });

  it("no answer before the timeout: requestSent is true", async () => {
    const socks = new Set<Socket>();
    const srv = createServer((x) => {
      socks.add(x);
      x.on("error", () => {});
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          for (const x of socks) x.destroy();
          srv.close(() => r());
        })
    );
    const b = createBrokerClient("");
    b.setUrl(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
    const e = await caught(b.post("/send-message" as never, {} as never, { timeoutMs: 300 } as never));
    expect((e as Error).message).toContain("request timeout");
    expect((e as { requestSent?: unknown }).requestSent).toBe(true);
  });

  it("a 2xx whose body is not JSON: requestSent is true", async () => {
    const s = await server("garbage");
    const b = createBrokerClient("");
    b.setUrl(s.url);
    const e = await caught(b.post("/send-message" as never, {} as never));
    expect((e as { requestSent?: unknown }).requestSent).toBe(true);
  });

  it.each([500, 502, 503])("a %i answer: what the broker did with the request is unknown, requestSent is true", async (status) => {
    const s = await server({ status, body: "boom" });
    const b = createBrokerClient("");
    b.setUrl(s.url);
    const e = await caught(b.post("/send-message" as never, {} as never));
    expect((e as Error).message).toContain(`Broker error (/send-message): ${status}`);
    expect((e as { status?: unknown }).status).toBe(status);
    expect((e as { requestSent?: unknown }).requestSent).toBe(true);
    expect(sendUnconfirmedText(e)).toMatch(/^SEND_UNCONFIRMED: /);
    expect(s.requests()).toBe(1);
  });

  it.each([400, 401, 404])("a %i answer is a refusal: not marked as sent-without-answer", async (status) => {
    const s = await server({ status, body: "no" });
    const b = createBrokerClient("");
    b.setUrl(s.url);
    const e = await caught(b.post("/send-message" as never, {} as never));
    expect((e as Error).message).toContain(`Broker error (/send-message): ${status}`);
    expect((e as { status?: unknown }).status).toBe(status);
    expect((e as { requestSent?: unknown }).requestSent).toBeUndefined();
    expect(sendUnconfirmedText(e)).toBeUndefined();
  });
});

describe("MCP tools send_message / send_ping (#36)", () => {
  it("no answer after the request was sent: SEND_UNCONFIRMED, one request, not resent", async () => {
    const s = await server("drop");
    const registry = registryOn(s.url);
    const m = await registry.call("send_message", { to: "b", message: "m" });
    expect(m.isError).toBe(true);
    expect(textOf(m as never)).toMatch(/^Failed to send: SEND_UNCONFIRMED: /);
    expect(textOf(m as never)).toContain("may or may not have been accepted; it was not resent");
    expect(s.requests()).toBe(1);
    const p = await registry.call("send_ping", { to: "b" });
    expect(p.isError).toBe(true);
    expect(textOf(p as never)).toMatch(/^Failed to send: SEND_UNCONFIRMED: /);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.requests()).toBe(2);
  });

  it("connection refused: an error, not SEND_UNCONFIRMED", async () => {
    const registry = registryOn(await closedUrl());
    for (const name of ["send_message", "send_ping"]) {
      const r = await registry.call(name, { to: "b", message: "m" });
      expect(r.isError).toBe(true);
      expect(textOf(r as never)).toContain("ECONNREFUSED");
      expect(textOf(r as never)).not.toContain(SEND_UNCONFIRMED);
    }
  });

  it("a broker refusal keeps its own text", async () => {
    const s = await server({ status: 200, body: JSON.stringify({ ok: false, error: "Peer b not found" }) });
    const registry = registryOn(s.url);
    const r = await registry.call("send_message", { to: "b", message: "m" });
    expect(r).toEqual({ content: [{ type: "text", text: "Failed to send: Peer b not found" }], isError: true });
  });

  it("a normal send is unchanged", async () => {
    const s = await server({ status: 200, body: JSON.stringify({ ok: true, to_id: "b-id", to_name: "b", message_id: 1 }) });
    const registry = registryOn(s.url);
    const r = await registry.call("send_message", { to: "b", message: "m" });
    expect(r).toEqual({ content: [{ type: "text", text: "Message sent to b (b-id) (delivery: pull)." }] });
  });

  it("a 5xx answer: SEND_UNCONFIRMED for send_message and send_ping, not resent", async () => {
    const s = await server({ status: 500, body: JSON.stringify({ error: "boom" }) });
    const registry = registryOn(s.url);
    for (const name of ["send_message", "send_ping"]) {
      const r = await registry.call(name, { to: "b", message: "m" });
      expect(r.isError).toBe(true);
      expect(textOf(r as never)).toMatch(/^Failed to send: SEND_UNCONFIRMED: /);
      expect(textOf(r as never)).toContain("Broker error (/send-message): 500");
    }
    await new Promise((r) => setTimeout(r, 300));
    expect(s.requests()).toBe(2);
  });

  it.each([400, 401, 404])("a %i answer is a refusal: an error, not SEND_UNCONFIRMED", async (status) => {
    const s = await server({ status, body: JSON.stringify({ error: "no" }) });
    const registry = registryOn(s.url);
    for (const name of ["send_message", "send_ping"]) {
      const r = await registry.call(name, { to: "b", message: "m" });
      expect(r.isError).toBe(true);
      expect(textOf(r as never)).toContain(`Broker error (/send-message): ${status}`);
      expect(textOf(r as never)).not.toContain(SEND_UNCONFIRMED);
    }
    expect(s.requests()).toBe(2);
  });

  it.each([
    ["an empty object", "{}"],
    ["ok without to_id and message_id", '{"ok":true}'],
    ["ok without message_id", '{"ok":true,"to_id":"b-id"}'],
    ["a refusal without its text", '{"ok":false}'],
    ["an array", "[]"],
    ["null", "null"],
  ])("a 2xx that is not an answer of the protocol (%s): SEND_UNCONFIRMED, not a success, not resent", async (_name, body) => {
    const s = await server({ status: 200, body });
    const registry = registryOn(s.url);
    for (const name of ["send_message", "send_ping"]) {
      const r = await registry.call(name, { to: "b", message: "m" });
      expect(r.isError).toBe(true);
      expect(textOf(r as never)).toMatch(/^Failed to send: SEND_UNCONFIRMED: /);
    }
    await new Promise((r) => setTimeout(r, 300));
    expect(s.requests()).toBe(2);
  });

  const NO_LENGTH = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n";

  it("an answer with no length, read until the close: the whole expected answer is a success", async () => {
    const s = await server({ raw: NO_LENGTH + JSON.stringify({ ok: true, to_id: "b-id", to_name: "b", message_id: 1 }) });
    const r = await registryOn(s.url).call("send_message", { to: "b", message: "m" });
    expect(r).toEqual({ content: [{ type: "text", text: "Message sent to b (b-id) (delivery: pull)." }] });
    expect(s.requests()).toBe(1);
  });

  it("an answer with no length, read until the close: JSON that is not the expected answer is SEND_UNCONFIRMED", async () => {
    const s = await server({ raw: NO_LENGTH + '{"ok":true}' });
    const r = await registryOn(s.url).call("send_message", { to: "b", message: "m" });
    expect(r.isError).toBe(true);
    expect(textOf(r as never)).toMatch(/^Failed to send: SEND_UNCONFIRMED: /);
    await new Promise((x) => setTimeout(x, 300));
    expect(s.requests()).toBe(1);
  });
});

describe("SDK send_message / send_ping (#36)", () => {
  async function helloServer(): Promise<string> {
    const socks = new Set<Socket>();
    const srv = createServer((s) => {
      socks.add(s);
      s.on("error", () => {});
      s.once("data", () => {
        s.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
        const t = '{"type":"hello","broker_id":"f","version":"0","server_time":"2026-12-01T00:00:00Z","keepalive_ms":60000}\n';
        s.write(`${Buffer.byteLength(t).toString(16)}\r\n${t}\r\n`);
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          for (const x of socks) x.destroy();
          srv.close(() => r());
        })
    );
    return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  }

  async function connected(sendAnswer: () => unknown) {
    const url = await helloServer();
    const calls: string[] = [];
    const broker = {
      setUrl: () => {},
      getUrl: () => url,
      health: async () => ({ status: "ok", features: ["events"] }),
      post: async (route: string) => {
        calls.push(route);
        if (route === "/register") return { id: "me" };
        if (route === "/send-message") return sendAnswer();
        return { ok: true };
      },
    };
    const env = { AGENT_MESSENGER_HOST: "127.0.0.1", AGENT_MESSENGER_PORT: "1", AGENT_MESSENGER_DISCOVERY: "off", AGENT_MESSENGER_CLIENT_STATE: join(dir, "none.json") };
    const m = new AgentMessenger({ env, log: () => {}, brokerClient: broker as never, streamTiming: { keepaliveTimeoutMs: 2000 } } as never);
    cleanups.push(() => m.close());
    await m.connect();
    return { m, sends: () => calls.filter((c) => c === "/send-message").length };
  }

  it("no answer after the request was sent: code SEND_UNCONFIRMED, not resent", async () => {
    const { m, sends } = await connected(() => {
      throw Object.assign(new Error("read ECONNRESET"), { requestSent: true });
    });
    const e = await caught(m.send_message({ to: "b", message: "m" }));
    expect(e).toBeInstanceOf(CodedError);
    expect((e as CodedError).code).toBe(SEND_UNCONFIRMED);
    expect((e as CodedError).message).toMatch(/^SEND_UNCONFIRMED: /);
    const p = await caught(m.send_ping({ to: "b" }));
    expect((p as CodedError).code).toBe(SEND_UNCONFIRMED);
    await new Promise((r) => setTimeout(r, 300));
    expect(sends()).toBe(2);
  });

  it("the request never left: another code", async () => {
    const { m } = await connected(() => {
      throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { requestSent: false });
    });
    const e = await caught(m.send_message({ to: "b", message: "m" }));
    expect((e as { code?: unknown }).code).not.toBe(SEND_UNCONFIRMED);
    expect((e as Error).message).toContain("ECONNREFUSED");
    expect((e as Error).message).not.toContain(SEND_UNCONFIRMED);
  });

  it("a broker refusal keeps REQUEST_FAILED", async () => {
    const { m } = await connected(() => ({ ok: false, error: "Peer b not found" }));
    const e = await caught(m.send_message({ to: "b", message: "m" }));
    expect((e as CodedError).code).toBe("REQUEST_FAILED");
  });

  it("a 2xx that is not an answer of the protocol: code SEND_UNCONFIRMED, not resent", async () => {
    const { m, sends } = await connected(() => ({ ok: true }));
    const e = await caught(m.send_message({ to: "b", message: "m" }));
    expect(e).toBeInstanceOf(CodedError);
    expect((e as CodedError).code).toBe(SEND_UNCONFIRMED);
    const p = await caught(m.send_ping({ to: "b" }));
    expect((p as CodedError).code).toBe(SEND_UNCONFIRMED);
    await new Promise((r) => setTimeout(r, 300));
    expect(sends()).toBe(2);
  });
});

describe("broker client: an answer cut short is not an answer (#36)", () => {
  it("a 2xx that closes before the declared Content-Length arrived: requestSent is true, not a success", async () => {
    let requests = 0;
    const socks = new Set<Socket>();
    const srv = createServer((x) => {
      socks.add(x);
      x.on("error", () => {});
      x.once("data", () => {
        requests++;
        // the bytes that arrived are valid JSON by themselves, the declared length says more was to come
        x.end('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 40\r\nConnection: close\r\n\r\n{"ok":true}');
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          for (const x of socks) x.destroy();
          srv.close(() => r());
        })
    );
    const b = createBrokerClient("");
    b.setUrl(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
    const e = await caught(b.post("/send-message" as never, {} as never));
    expect((e as Error).message).toContain("truncated HTTP response");
    expect((e as { requestSent?: unknown }).requestSent).toBe(true);
    expect(sendUnconfirmedText(e)).toMatch(/^SEND_UNCONFIRMED: /);
    expect(requests).toBe(1);
  });
});
