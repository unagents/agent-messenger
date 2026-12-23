/**
 * `web` command, MCP Events hub: gap tests added after an acceptance-criteria review
 * (secret shapes, cursor on refresh, principal change with a queue, expiry with a queue).
 * The webhook POST is replaced by a recorder; nothing leaves the process.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVENT_MESSAGE_RECEIVED, INVALID_PARAMS, createEventHub, subscriptionId, type EventHub, type EventHubOptions } from "../src/web/events.js";

const P = "principal-a";
const URL_A = "https://hooks.example.com/a";
const newSecret = () => "whsec_" + randomBytes(32).toString("base64");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(5);
  }
  return pred();
}

interface Hit {
  url: string;
  parsed: any;
}
function recorder() {
  const hits: Hit[] = [];
  const rec = {
    hits,
    answer: (): number => 200,
    events: () => hits.filter((h) => h.parsed.type !== "verification"),
    verifications: () => hits.filter((h) => h.parsed.type === "verification"),
    post: (async (url: string, _headers: Record<string, string>, body: string) => {
      const parsed = JSON.parse(body);
      hits.push({ url, parsed });
      if (parsed.type === "verification") return { status: 200, body: JSON.stringify({ challenge: parsed.challenge }) };
      return { status: rec.answer(), body: "" };
    }) as unknown as NonNullable<EventHubOptions["post"]>,
  };
  return rec;
}

const sub = (url: string, secret: unknown, extra: Record<string, unknown> = {}) => ({ name: EVENT_MESSAGE_RECEIVED, delivery: { mode: "webhook", url, secret }, ...extra });
const ev = (key: string) => ({ key, timestamp: "2026-12-23T00:00:00.000Z", data: { text: key }, from: { id: "peer1", name: "alice" } });

let dir: string;
let stateFile: string;
let hubs: EventHub[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "am-web-events-gap-"));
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
const stored = () => JSON.parse(readFileSync(stateFile, "utf8")) as { subscriptions: Record<string, unknown>[]; deliveries: unknown[] };
const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { code?: number }).code;
  }
  return "did not fail";
};

describe("web: events gap tests", () => {
  it("A: an empty, non-string or too short delivery.secret is invalid params for a new subscribe and for a refresh, and nothing changes", async () => {
    const rec = recorder();
    const h = hub(rec);
    const bad: unknown[] = ["", 42, null, {}, ["whsec_x"], undefined, "whsec_", "whsec_" + randomBytes(23).toString("base64")];
    for (const s of bad) expect(await code(h.subscribe(P, sub(URL_A, s))), String(s)).toBe(INVALID_PARAMS);
    expect(h.stats().subscriptions).toBe(0);
    expect(rec.hits).toHaveLength(0);
    await h.subscribe(P, sub(URL_A, newSecret()));
    const before = stored().subscriptions;
    for (const s of bad) expect(await code(h.subscribe(P, sub(URL_A, s))), String(s)).toBe(INVALID_PARAMS);
    expect(stored().subscriptions).toEqual(before);
    expect(rec.verifications()).toHaveLength(1);
  });

  it("I: a refresh answers cursor null and truncated false", async () => {
    const h = hub(recorder());
    const s = newSecret();
    await h.subscribe(P, sub(URL_A, s));
    const r = await h.subscribe(P, sub(URL_A, s));
    expect(r.cursor).toBeNull();
    expect(r.truncated).toBe(false);
  });

  it("F: a restart under another principal discards the earlier principal's queued deliveries, and the same url and secret is a new subscription", async () => {
    const rec = recorder();
    rec.answer = () => 500;
    const h1 = hub(rec, { retryMinMs: 60_000 });
    const secret = newSecret();
    await h1.subscribe(P, sub(URL_A, secret));
    h1.publish(ev("old-1"));
    expect(await until(() => rec.events().length === 1)).toBe(true);
    await h1.stop();
    expect(stored().deliveries).toHaveLength(1);
    const rec2 = recorder();
    const h2 = hub(rec2, { principal: "principal-b", now: () => Date.now() + 3_600_000 });
    expect(h2.stats()).toMatchObject({ subscriptions: 0, queued: 0 });
    const b = await h2.subscribe("principal-b", sub(URL_A, secret));
    expect(b.id).not.toBe(subscriptionId(P, URL_A, EVENT_MESSAGE_RECEIVED, {}));
    await sleep(80);
    expect(rec2.events()).toHaveLength(0);
    expect(stored().subscriptions.map((s) => s.principal)).toEqual(["principal-b"]);
    expect(stored().deliveries).toHaveLength(0);
  });

  it("F: another principal's subscribe to the same url makes its own subscription and leaves the first one's secret and expiry alone", async () => {
    const h = hub(recorder());
    await h.subscribe(P, sub(URL_A, newSecret(), { ttlMs: 120_000 }));
    const before = stored().subscriptions[0];
    const b = await h.subscribe("principal-b", sub(URL_A, newSecret(), { ttlMs: 3_600_000 }));
    expect(b.id).not.toBe(before.id);
    expect(h.stats().subscriptions).toBe(2);
    expect(stored().subscriptions.find((s) => s.id === before.id)).toEqual(before);
  });

  it("F: a queued event is not delivered once the subscription has expired, and the queue is discarded", async () => {
    let skew = 0;
    const rec = recorder();
    rec.answer = () => 500;
    const h = hub(rec, { now: () => Date.now() + skew, minTtlMs: 1000, retryMinMs: 20, retryMaxMs: 20 });
    await h.subscribe(P, sub(URL_A, newSecret(), { ttlMs: 5000 }));
    h.publish(ev("exp-1"));
    h.publish(ev("exp-2"));
    expect(await until(() => rec.events().length >= 1)).toBe(true);
    skew = 20_000;
    expect(await until(() => h.stats().subscriptions === 0)).toBe(true);
    const n = rec.events().length;
    await sleep(100);
    expect(rec.events()).toHaveLength(n);
    expect(h.stats().queued).toBe(0);
    expect(stored().deliveries).toHaveLength(0);
  });

  it("C: a stop inside the rotation window leaves the new secret, the previous one and its end in the state file", async () => {
    const base = Date.now();
    const h = hub(recorder(), { now: () => base, rotationMs: 60_000 });
    const oldSecret = newSecret();
    const nextSecret = newSecret();
    await h.subscribe(P, sub(URL_A, oldSecret));
    await h.subscribe(P, sub(URL_A, nextSecret));
    await h.stop();
    const s = stored().subscriptions;
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ secret: nextSecret, previousSecret: oldSecret, previousSecretUntil: base + 60_000 });
  });
});
