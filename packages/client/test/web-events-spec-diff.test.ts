/**
 * `web` command, MCP Events hub: where the implementation matches the published events specification
 * (copy read on 2026-12-23) and where it still differs. The tests of the points that were brought in line pin
 * the specified behaviour; the tests of the remaining differences pin what the implementation does today and
 * name what the specification asks for, so that a later compatibility change has to touch the matching test.
 * The webhook POST is replaced by a recorder; nothing leaves the process.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVENTS_EXTENSION, WEB_CAPABILITIES } from "../src/hosts/web.js";
import { CALLBACK_ENDPOINT_ERROR, EVENT_MESSAGE_RECEIVED, FORBIDDEN, RESOURCE_EXHAUSTED, createEventHub, eventIdOf, requirePrincipal, subscriptionId, type EventHub, type EventHubOptions } from "../src/web/events.js";
import { verifyWebhook } from "../src/web/webhook.js";

const P = "principal-a";
const URL_A = "https://hooks.example.com/a";
const URL_B = "https://hooks.example.com/b";
const SPEC_EXTENSION = "io.modelcontextprotocol/events";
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
    answer: (_p?: any): number => 200,
    echo: (challenge: string): string => challenge,
    events: () => hits.filter((h) => h.parsed.type !== "verification"),
    post: (async (url: string, headers: Record<string, string>, body: string) => {
      const parsed = JSON.parse(body);
      hits.push({ url, headers: { ...headers }, parsed });
      if (parsed.type === "verification") return { status: 200, body: JSON.stringify({ challenge: rec.echo(parsed.challenge) }) };
      return { status: rec.answer(parsed), body: "" };
    }) as unknown as NonNullable<EventHubOptions["post"]>,
  };
  return rec;
}

const sub = (url: string, secret: string) => ({ name: EVENT_MESSAGE_RECEIVED, delivery: { mode: "webhook", url, secret } });
const ev = (key: string) => ({ key, timestamp: "2026-12-23T00:00:00.000Z", data: { text: key }, from: { id: "peer1", name: "alice" } });
const failure = async (p: Promise<unknown>): Promise<{ code?: number; message?: string; data?: unknown }> => {
  try {
    await p;
  } catch (e) {
    return e as { code?: number; message?: string; data?: unknown };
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

type Queued = { eventId: string; messageId?: string; subscriptionId: string; attempts: number };
const stored = () => JSON.parse(readFileSync(stateFile, "utf8")) as { subscriptions: { id: string }[]; deliveries: Queued[] };
const header = (h: Hit, name: string) => h.headers[name];
const MSG_ID = /^msg_[0-9a-f]{32}$/;
const attemptsStored = () => stored().deliveries[0]?.attempts;

function writeLegacyState(eventId: string, secret: string): string {
  const subId = subscriptionId(P, URL_A, EVENT_MESSAGE_RECEIVED, {});
  const body = JSON.stringify({ eventId, name: EVENT_MESSAGE_RECEIVED, timestamp: "2026-12-23T00:00:00.000Z", data: { text: "old" }, cursor: null });
  writeFileSync(
    stateFile,
    JSON.stringify({
      version: 1,
      subscriptions: [{ id: subId, principal: P, name: EVENT_MESSAGE_RECEIVED, arguments: {}, url: URL_A, secret, expiresAt: Date.now() + 3_600_000, createdAt: Date.now() }],
      deliveries: [{ eventId, subscriptionId: subId, body, attempts: 0, nextAt: 0 }],
      seen: [],
      dropped: 0,
    }),
  );
  return body;
}

describe("web: events specification, the points brought in line and the differences that remain", () => {
  it("capability: declared as capabilities.extensions[\"io.modelcontextprotocol/events\"] = {}; there is no top-level events", () => {
    const caps = WEB_CAPABILITIES as Record<string, unknown>;
    expect(EVENTS_EXTENSION).toBe(SPEC_EXTENSION);
    expect(caps).toEqual({ tools: {}, extensions: { [SPEC_EXTENSION]: {} } });
    expect((caps.extensions as Record<string, unknown>)[SPEC_EXTENSION]).toEqual({});
    expect(caps.events).toBeUndefined();
  });

  it("webhook-id: msg_ + 32 hex per delivery, not derived from eventId; another subscription gets another id; stored with the queued delivery", async () => {
    const rec = recorder();
    rec.answer = () => 500; // the deliveries stay queued, so the state file still holds them
    const h = hub(rec, { retryMinMs: 60_000, retryMaxMs: 60_000 });
    const ra = await h.subscribe(P, sub(URL_A, newSecret()));
    const rb = await h.subscribe(P, sub(URL_B, newSecret()));
    expect(h.publish(ev("k1"))).toBe(2);
    expect(await until(() => rec.events().length === 2 && stored().deliveries.length === 2 && stored().deliveries.every((d) => d.attempts === 1))).toBe(true);
    const [a, b] = [URL_A, URL_B].map((u) => rec.events().find((x) => x.url === u)!);
    const ida = header(a, "webhook-id");
    const idb = header(b, "webhook-id");
    expect(ida).toMatch(MSG_ID);
    expect(idb).toMatch(MSG_ID);
    expect(ida).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(ida).not.toBe(a.parsed.eventId);
    expect(ida).not.toContain(a.parsed.eventId);
    expect(ida).not.toContain(a.parsed.eventId.slice("evt_".length));
    expect(idb).not.toBe(ida);
    // the body still carries the event identity, the same for both subscriptions
    expect(a.parsed.eventId).toBe(eventIdOf("k1"));
    expect(b.parsed.eventId).toBe(eventIdOf("k1"));
    expect(header(a, "x-mcp-subscription-id")).toBe(ra.id);
    expect(header(b, "x-mcp-subscription-id")).toBe(rb.id);
    const q = stored().deliveries;
    expect(q.find((d) => d.subscriptionId === ra.id)?.messageId).toBe(ida);
    expect(q.find((d) => d.subscriptionId === rb.id)?.messageId).toBe(idb);
  });

  it("webhook-id: an event published again after it left the seen window is a new delivery with a new webhook-id and the same body eventId", async () => {
    const rec = recorder();
    const h = hub(rec, { maxSeenKeys: 1 });
    await h.subscribe(P, sub(URL_A, newSecret()));
    expect(h.publish(ev("old"))).toBe(1);
    expect(await until(() => rec.events().length === 1 && h.stats().queued === 0)).toBe(true);
    expect(h.publish(ev("new"))).toBe(1); // "old" falls out of the 1-key window
    expect(await until(() => rec.events().length === 2 && h.stats().queued === 0)).toBe(true);
    expect(h.publish(ev("old"))).toBe(1);
    expect(await until(() => rec.events().length === 3 && h.stats().queued === 0)).toBe(true);
    const [first, , again] = rec.events();
    expect(again.parsed.eventId).toBe(first.parsed.eventId);
    expect(header(again, "webhook-id")).toMatch(MSG_ID);
    expect(header(again, "webhook-id")).not.toBe(header(first, "webhook-id"));
  });

  it("webhook-id: reused across the retries of one delivery, and the signature is over that value", async () => {
    const rec = recorder();
    let n = 0;
    rec.answer = () => (++n < 3 ? 500 : 200);
    const h = hub(rec, { retryMinMs: 1, retryMaxMs: 2 });
    const secret = newSecret();
    await h.subscribe(P, sub(URL_A, secret));
    h.publish(ev("k2"));
    expect(await until(() => rec.events().length === 3 && h.stats().queued === 0)).toBe(true);
    expect(new Set(rec.events().map((x) => header(x, "webhook-id"))).size).toBe(1);
    for (const x of rec.events()) {
      const ts = Number(header(x, "webhook-timestamp"));
      expect(header(x, "webhook-id")).toMatch(MSG_ID);
      expect(verifyWebhook(secret, header(x, "webhook-id"), ts, JSON.stringify(x.parsed), header(x, "webhook-signature"))).toBe(true);
      expect(verifyWebhook(secret, x.parsed.eventId, ts, JSON.stringify(x.parsed), header(x, "webhook-signature"))).toBe(false);
    }
  });

  it("webhook-id: the same value for the retry after a restart from the state file", async () => {
    const rec1 = recorder();
    rec1.answer = () => 500;
    const h1 = hub(rec1, { retryMinMs: 60_000, retryMaxMs: 60_000 });
    await h1.subscribe(P, sub(URL_A, newSecret()));
    h1.publish(ev("k2r"));
    expect(await until(() => rec1.events().length === 1 && attemptsStored() === 1)).toBe(true);
    await h1.stop();
    const firstId = header(rec1.events()[0], "webhook-id");
    expect(firstId).toMatch(MSG_ID);
    expect(stored().deliveries[0].messageId).toBe(firstId);

    const rec2 = recorder();
    const h2 = hub(rec2, { now: () => Date.now() + 120_000 }); // the retry time is passed on this clock
    expect(await until(() => rec2.events().length === 1 && h2.stats().queued === 0)).toBe(true);
    expect(header(rec2.events()[0], "webhook-id")).toBe(firstId);
    expect(rec2.events()[0].parsed.eventId).toBe(eventIdOf("k2r"));
  });

  it("webhook-id: a delivery from an older state file (no messageId) gets a msg_ id before its first send; the same id on the retries and after a restart", async () => {
    const secret = newSecret();
    const body = writeLegacyState("evt_legacy", secret);
    expect(stored().deliveries[0].messageId).toBeUndefined();

    const rec1 = recorder();
    let n = 0;
    rec1.answer = () => (++n < 3 ? 500 : 200);
    const h1 = hub(rec1, { retryMinMs: 1, retryMaxMs: 2 });
    expect(await until(() => rec1.events().length === 3 && h1.stats().queued === 0)).toBe(true);
    const ids = new Set(rec1.events().map((x) => header(x, "webhook-id")));
    expect(ids.size).toBe(1);
    const id = [...ids][0];
    expect(id).toMatch(MSG_ID);
    expect(id).not.toBe("evt_legacy");
    expect(rec1.events()[0].parsed.eventId).toBe("evt_legacy"); // the stored body is sent as it was
    const x = rec1.events()[0];
    expect(verifyWebhook(secret, id, Number(header(x, "webhook-timestamp")), body, header(x, "webhook-signature"))).toBe(true);
    await h1.stop();

    // after a restart: a second old-format file, failing once and stopped; the next run sends the id that was stored
    writeLegacyState("evt_legacy", secret);
    const rec2 = recorder();
    rec2.answer = () => 500;
    const h2 = hub(rec2, { retryMinMs: 60_000, retryMaxMs: 60_000 });
    expect(await until(() => rec2.events().length === 1 && attemptsStored() === 1)).toBe(true);
    await h2.stop();
    const stableId = header(rec2.events()[0], "webhook-id");
    expect(stableId).toMatch(MSG_ID);
    expect(stored().deliveries[0].messageId).toBe(stableId);
    const rec3 = recorder();
    const h3 = hub(rec3, { now: () => Date.now() + 120_000 });
    expect(await until(() => rec3.events().length === 1 && h3.stats().queued === 0)).toBe(true);
    expect(header(rec3.events()[0], "webhook-id")).toBe(stableId);
  });

  it("webhook-id: an id that could not be stored is never sent; the delivery waits without counting an attempt and, after a restart, goes out with one stored id", async () => {
    const secret = newSecret();
    writeLegacyState("evt_legacy2", secret);
    // a directory at the path of save()'s temporary file: the write fails for every user, root included
    const blocker = `${stateFile}.${process.pid}.tmp`;
    mkdirSync(blocker);
    const rec1 = recorder();
    const logs: string[] = [];
    try {
      const h1 = hub(rec1, { log: (m) => logs.push(m) });
      // it tries again by itself (at least twice here) and sends nothing while the id cannot be stored
      expect(await until(() => logs.filter((l) => l.includes("its message id could not be stored")).length >= 2)).toBe(true);
      expect(rec1.hits).toHaveLength(0);
      expect(h1.stats()).toMatchObject({ subscriptions: 1, queued: 1, dropped: 0 });
      await h1.stop();
    } finally {
      rmdirSync(blocker);
    }
    expect(rec1.hits).toHaveLength(0);
    expect(stored().deliveries).toHaveLength(1);
    expect(stored().deliveries[0].messageId).toBeUndefined();
    expect(stored().deliveries[0].attempts).toBe(0);

    // restart with a writable state file: the id is stored, then sent; the retry after another restart carries the same id
    const rec2 = recorder();
    rec2.answer = () => 500;
    const h2 = hub(rec2, { retryMinMs: 60_000, retryMaxMs: 60_000 });
    expect(await until(() => rec2.events().length === 1 && attemptsStored() === 1)).toBe(true);
    await h2.stop();
    const id = header(rec2.events()[0], "webhook-id");
    expect(id).toMatch(MSG_ID);
    expect(stored().deliveries[0].messageId).toBe(id);
    const rec3 = recorder();
    const h3 = hub(rec3, { now: () => Date.now() + 120_000 });
    expect(await until(() => rec3.events().length === 1 && h3.stats().queued === 0)).toBe(true);
    expect(header(rec3.events()[0], "webhook-id")).toBe(id);
    expect(rec3.events()[0].parsed.eventId).toBe("evt_legacy2");
  });

  it("webhook-id: while the id cannot be stored the waits grow like those of failed attempts (retryMin doubling up to retryMax); nothing is sent, no attempt is counted, and it goes out once the state can be written", async () => {
    const secret = newSecret();
    writeLegacyState("evt_legacy3", secret);
    const blocker = `${stateFile}.${process.pid}.tmp`;
    mkdirSync(blocker);
    const rec = recorder();
    const logs: string[] = [];
    const failures = () => logs.filter((l) => l.includes("its message id could not be stored")).length;
    // the clock moves only when the test moves it, so the spacing is read from the hub's own arithmetic
    let clock = Date.now();
    let blocked = true;
    try {
      const h = hub(rec, { log: (m) => logs.push(m), now: () => clock, retryMinMs: 20, retryMaxMs: 80 });
      expect(await until(() => failures() === 1)).toBe(true); // next try 20 later
      clock += 19;
      await sleep(150);
      expect(failures()).toBe(1);
      clock += 1;
      expect(await until(() => failures() === 2)).toBe(true); // next try 40 later
      clock += 39;
      await sleep(150);
      expect(failures()).toBe(2);
      clock += 1;
      expect(await until(() => failures() === 3)).toBe(true); // next try 80 later
      clock += 79;
      await sleep(150);
      expect(failures()).toBe(3);
      clock += 1;
      expect(await until(() => failures() === 4)).toBe(true); // capped at retryMax: 80 again, not 160
      clock += 79;
      await sleep(150);
      expect(failures()).toBe(4);
      clock += 1;
      expect(await until(() => failures() === 5)).toBe(true);
      expect(rec.hits).toHaveLength(0);
      expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 1, dropped: 0 });

      // the state file can be written again: the id is stored and the event is sent at the next try
      rmdirSync(blocker);
      blocked = false;
      clock += 80;
      expect(await until(() => rec.events().length === 1 && h.stats().queued === 0)).toBe(true);
      expect(failures()).toBe(5);
      expect(header(rec.events()[0], "webhook-id")).toMatch(MSG_ID);
      expect(rec.events()[0].parsed.eventId).toBe("evt_legacy3");
      expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 0, dropped: 0 });
    } finally {
      if (blocked) rmdirSync(blocker);
    }
  });

  it("no authenticated principal: events/subscribe and events/unsubscribe are refused with -32024 (Forbidden); nothing is verified, stored or removed", async () => {
    const rec = recorder();
    const h = hub(rec);
    const secret = newSecret();
    await h.subscribe(P, sub(URL_A, secret));
    const hitsBefore = rec.hits.length;
    expect(FORBIDDEN).toBe(-32024);
    const e = await failure(h.subscribe("", sub(URL_B, newSecret())));
    expect(e.code).toBe(-32024);
    expect(e.message).toBe("Forbidden");
    expect(e.data).toEqual({ reason: "events need an authenticated principal" });
    // refused before the parameters are read
    expect((await failure(h.subscribe("", {}))).code).toBe(-32024);
    let thrown: unknown;
    try {
      h.unsubscribe("", sub(URL_A, secret));
    } catch (x) {
      thrown = x;
    }
    expect(thrown).toMatchObject({ code: -32024 });
    expect(rec.hits).toHaveLength(hitsBefore);
    expect(h.stats().subscriptions).toBe(1);
    // what the web host calls with the principal of the request context
    expect(() => requirePrincipal(undefined)).toThrowError(expect.objectContaining({ code: -32024 }));
    expect(requirePrincipal(P)).toBe(P);
  });

  it("callback verification failure: answered with -32027 (CallbackEndpointError) and data.reason", async () => {
    const rec = recorder();
    rec.echo = () => "not-the-challenge";
    const h = hub(rec);
    const e = await failure(h.subscribe(P, sub(URL_A, newSecret())));
    expect(CALLBACK_ENDPOINT_ERROR).toBe(-32027);
    expect(e.code).toBe(-32027);
    expect(e.data).toEqual({ reason: "challenge_failed" });
    expect(h.stats().subscriptions).toBe(0);
  });

  it("subscription limit: the 101st is refused with -32025 (ResourceExhausted) and data { limit: \"subscriptions\", max: 100 }", async () => {
    const h = hub(recorder());
    const secret = newSecret();
    for (let i = 0; i < 100; i++) await h.subscribe(P, sub(`https://hooks.example.com/h${i}`, secret));
    const e = await failure(h.subscribe(P, sub("https://hooks.example.com/h100", secret)));
    expect(RESOURCE_EXHAUSTED).toBe(-32025);
    expect(e.code).toBe(-32025);
    expect(e.data).toEqual({ limit: "subscriptions", max: 100 });
    expect(h.stats().subscriptions).toBe(100);
  });

  it("410: ends only that delivery (no retry, counted as dropped); the subscription stays and the next queued delivery is sent", async () => {
    const rec = recorder();
    const logs: string[] = [];
    const h = hub(rec, { log: (m) => logs.push(m) });
    const { id } = await h.subscribe(P, sub(URL_A, newSecret()));
    const gone = eventIdOf("k3");
    rec.answer = (p) => (p.eventId === gone ? 410 : 200);
    h.publish(ev("k3"));
    h.publish(ev("k3b"));
    expect(await until(() => rec.events().length === 2 && h.stats().queued === 0)).toBe(true);
    expect(rec.events().map((x) => x.parsed.eventId)).toEqual([gone, eventIdOf("k3b")]);
    expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 0, dropped: 1 });
    expect(logs.some((l) => l.includes("dropped (the callback answered 410)"))).toBe(true);
    // the subscription still works, and the 410 event is not sent again
    expect(h.publish(ev("k3c"))).toBe(1);
    expect(await until(() => rec.events().length === 3 && h.stats().queued === 0)).toBe(true);
    expect(rec.events().filter((x) => x.parsed.eventId === gone)).toHaveLength(1);
    expect(stored().subscriptions.map((s) => s.id)).toEqual([id]);
    expect(stored().deliveries).toHaveLength(0);
  });

  it("retry bound: an explicit maxAttempts still overrides the default (12, the previous default)", async () => {
    const rec = recorder();
    rec.answer = () => 500;
    const h = hub(rec, { retryMinMs: 1, retryMaxMs: 2, maxAttempts: 12 });
    await h.subscribe(P, sub(URL_A, newSecret()));
    h.publish(ev("k4x"));
    expect(await until(() => h.stats().dropped === 1)).toBe(true);
    expect(rec.events()).toHaveLength(12);
    expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 0 });
  });

  it("retry bound: 5 attempts by default (the first send included) before the event is dropped, within the 3 to 5 the specification suggests (SHOULD)", async () => {
    const rec = recorder();
    rec.answer = () => 500;
    const h = hub(rec, { retryMinMs: 1, retryMaxMs: 2 });
    await h.subscribe(P, sub(URL_A, newSecret()));
    h.publish(ev("k4"));
    expect(await until(() => h.stats().dropped === 1)).toBe(true);
    expect(rec.events()).toHaveLength(5);
    expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 0 });
  });
});
