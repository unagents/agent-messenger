/**
 * `web` command, MCP Events hub: where the implementation differs from the published events specification
 * (copy read on 2026-12-23). Each test pins what the implementation does today and names what the
 * specification asks for, so that a later compatibility change has to touch the matching test.
 * Nothing here says which side is right. The webhook POST is replaced by a recorder; nothing leaves the process.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WEB_CAPABILITIES } from "../src/hosts/web.js";
import { CALLBACK_ENDPOINT_ERROR, EVENT_MESSAGE_RECEIVED, createEventHub, eventIdOf, type EventHub, type EventHubOptions } from "../src/web/events.js";

const P = "principal-a";
const URL_A = "https://hooks.example.com/a";
const URL_B = "https://hooks.example.com/b";
const SPEC_EXTENSION = "io.modelcontextprotocol/events";
const SPEC_RESOURCE_EXHAUSTED = -32025;
const SPEC_CALLBACK_ENDPOINT_ERROR = -32027;
const newSecret = () => "whsec_" + randomBytes(32).toString("base64");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(5);
  }
  return pred();
}

interface Hit {
  url: string;
  headers: Record<string, string>;
  parsed: any;
}
function recorder() {
  const hits: Hit[] = [];
  const rec = {
    hits,
    answer: (): number => 200,
    echo: (challenge: string): string => challenge,
    events: () => hits.filter((h) => h.parsed.type !== "verification"),
    post: (async (url: string, headers: Record<string, string>, body: string) => {
      const parsed = JSON.parse(body);
      hits.push({ url, headers: { ...headers }, parsed });
      if (parsed.type === "verification") return { status: 200, body: JSON.stringify({ challenge: rec.echo(parsed.challenge) }) };
      return { status: rec.answer(), body: "" };
    }) as unknown as NonNullable<EventHubOptions["post"]>,
  };
  return rec;
}

const sub = (url: string, secret: string) => ({ name: EVENT_MESSAGE_RECEIVED, delivery: { mode: "webhook", url, secret } });
const ev = (key: string) => ({ key, timestamp: "2026-12-23T00:00:00.000Z", data: { text: key }, from: { id: "peer1", name: "alice" } });
const failure = async (p: Promise<unknown>): Promise<{ code?: number; data?: unknown }> => {
  try {
    await p;
  } catch (e) {
    return e as { code?: number; data?: unknown };
  }
  throw new Error("did not fail");
};

let dir: string;
let stateFile: string;
let hubs: EventHub[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "am-web-events-spec-"));
  stateFile = join(dir, "events.json");
});
afterEach(async () => {
  for (const h of hubs) await h.stop();
  hubs = [];
  rmSync(dir, { recursive: true, force: true });
});
function hub(rec: ReturnType<typeof recorder>, extra: Partial<EventHubOptions> = {}): EventHub {
  const h = createEventHub({ stateFile, principal: P, post: rec.post, retryMinMs: 20, retryMaxMs: 40, ...extra });
  hubs.push(h);
  h.start();
  return h;
}
const stored = () => JSON.parse(readFileSync(stateFile, "utf8")) as { subscriptions: unknown[]; deliveries: unknown[] };

describe("web: differences from the events specification (current behaviour, pinned)", () => {
  it("capability: declared as top-level capabilities.events; the specification puts it under capabilities.extensions", () => {
    const caps = WEB_CAPABILITIES as Record<string, unknown>;
    expect(caps.events).toEqual({});
    expect(caps.extensions).toBeUndefined();
    expect(JSON.stringify(caps)).not.toContain(SPEC_EXTENSION);
  });

  it("webhook-id: equals the body eventId, so two subscriptions get the same id for one event; the specification wants an id per subscription that is not derived from eventId", async () => {
    const rec = recorder();
    const h = hub(rec);
    await h.subscribe(P, sub(URL_A, newSecret()));
    await h.subscribe(P, sub(URL_B, newSecret()));
    expect(h.publish(ev("k1"))).toBe(2);
    expect(await until(() => rec.events().length === 2)).toBe(true);
    const [a, b] = [URL_A, URL_B].map((u) => rec.events().find((x) => x.url === u)!);
    expect(a.headers["webhook-id"]).toBe(eventIdOf("k1"));
    expect(a.headers["webhook-id"]).toBe(a.parsed.eventId);
    expect(b.headers["webhook-id"]).toBe(a.headers["webhook-id"]);
    expect(a.headers["X-MCP-Subscription-Id"] ?? a.headers["x-mcp-subscription-id"]).not.toBe(b.headers["X-MCP-Subscription-Id"] ?? b.headers["x-mcp-subscription-id"]);
    // what already matches the specification: only ASCII letters, digits, _ and -
    expect(a.headers["webhook-id"]).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("webhook-id: reused across the retries of one delivery, as the specification asks", async () => {
    const rec = recorder();
    let n = 0;
    rec.answer = () => (++n < 3 ? 500 : 200);
    const h = hub(rec, { retryMinMs: 1, retryMaxMs: 2 });
    await h.subscribe(P, sub(URL_A, newSecret()));
    h.publish(ev("k2"));
    expect(await until(() => rec.events().length === 3 && h.stats().queued === 0)).toBe(true);
    expect(new Set(rec.events().map((x) => x.headers["webhook-id"])).size).toBe(1);
  });

  it("callback verification failure: answered with -32015 and data.reason; the specification allocates -32027", async () => {
    const rec = recorder();
    rec.echo = () => "not-the-challenge";
    const h = hub(rec);
    const e = await failure(h.subscribe(P, sub(URL_A, newSecret())));
    expect(CALLBACK_ENDPOINT_ERROR).toBe(-32015);
    expect(e.code).toBe(-32015);
    expect(e.code).not.toBe(SPEC_CALLBACK_ENDPOINT_ERROR);
    expect(e.data).toEqual({ reason: "challenge_failed" });
    expect(h.stats().subscriptions).toBe(0);
  });

  it("subscription limit: refused with -32000 and no data; the specification names ResourceExhausted (-32025) with data.limit", async () => {
    const h = hub(recorder());
    const secret = newSecret();
    for (let i = 0; i < 100; i++) await h.subscribe(P, sub(`https://hooks.example.com/h${i}`, secret));
    const e = await failure(h.subscribe(P, sub("https://hooks.example.com/h100", secret)));
    expect(e.code).toBe(-32000);
    expect(e.code).not.toBe(SPEC_RESOURCE_EXHAUSTED);
    expect(e.data).toBeUndefined();
  });

  it("410: removes the subscription and its queue; the specification stops only that delivery and leaves the subscription", async () => {
    const rec = recorder();
    const h = hub(rec);
    await h.subscribe(P, sub(URL_A, newSecret()));
    rec.answer = () => 410;
    h.publish(ev("k3"));
    expect(await until(() => h.stats().subscriptions === 0)).toBe(true);
    expect(rec.events()).toHaveLength(1);
    expect(stored().subscriptions).toHaveLength(0);
    expect(stored().deliveries).toHaveLength(0);
  });

  it("retry bound: 12 attempts by default before the event is dropped; the specification suggests 3 to 5 (SHOULD)", async () => {
    const rec = recorder();
    rec.answer = () => 500;
    const h = hub(rec, { retryMinMs: 1, retryMaxMs: 2 });
    await h.subscribe(P, sub(URL_A, newSecret()));
    h.publish(ev("k4"));
    expect(await until(() => h.stats().dropped === 1)).toBe(true);
    expect(rec.events()).toHaveLength(12);
    expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 0 });
  });
});
