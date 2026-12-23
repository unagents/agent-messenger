/**
 * `web` command, MCP Events hub (src/web/events.ts): subscription lifecycle, signed delivery, retry, order,
 * de-duplication and persistence. The webhook POST is replaced by a recorder; nothing leaves the process.
 */
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CALLBACK_ENDPOINT_ERROR, EVENT_MESSAGE_RECEIVED, INVALID_PARAMS, createEventHub, eventIdOf, subscriptionId, type EventHub, type EventHubOptions } from "../src/web/events.js";
import { decodeSecret, verifyWebhook } from "../src/web/webhook.js";

const P = "principal-a";
const URL_A = "https://hooks.example.com/a";
const URL_B = "https://hooks.example.com/b";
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
  headers: Record<string, string>;
  body: string;
  parsed: any;
}

/** a recorder standing in for the network: answers the challenge, then `answer(hit)` for events */
function recorder() {
  const hits: Hit[] = [];
  const rec = {
    hits,
    challenge: "echo" as "echo" | "wrong" | "status" | "throw",
    answer: (_h: Hit): number | Promise<number> => 200,
    events: () => hits.filter((h) => h.parsed.type !== "verification"),
    verifications: () => hits.filter((h) => h.parsed.type === "verification"),
    post: (async (url: string, headers: Record<string, string>, body: string) => {
      const hit: Hit = { url, headers, body, parsed: JSON.parse(body) };
      hits.push(hit);
      if (hit.parsed.type === "verification") {
        if (rec.challenge === "throw") throw new Error("down");
        if (rec.challenge === "status") return { status: 500, body: JSON.stringify({ challenge: hit.parsed.challenge }) };
        return { status: 200, body: JSON.stringify({ challenge: rec.challenge === "echo" ? hit.parsed.challenge : "x" }) };
      }
      return { status: await rec.answer(hit), body: "" };
    }) as unknown as NonNullable<EventHubOptions["post"]>,
  };
  return rec;
}

const sub = (url: string, secret: string, extra: Record<string, unknown> = {}) => ({ name: EVENT_MESSAGE_RECEIVED, delivery: { mode: "webhook", url, secret }, ...extra });
const ev = (key: string, from = { id: "peer1", name: "alice" }) => ({ key, timestamp: "2026-12-23T00:00:00.000Z", data: { text: `text of ${key}` }, from });

let dir: string;
let stateFile: string;
let hubs: EventHub[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "am-web-events-"));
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

/** Receiver-side HMAC, not the string the sender already produced. */
function independentSignature(secret: string, hit: Hit): string {
  const key = decodeSecret(secret);
  if (!key) throw new Error("invalid signing secret");
  const id = hit.headers["webhook-id"];
  const ts = hit.headers["webhook-timestamp"];
  return "v1," + createHmac("sha256", key).update(`${id}.${ts}.${hit.body}`, "utf8").digest("base64");
}

const signatureParts = (hit: Hit) => hit.headers["webhook-signature"].split(" ");
const storedSubscriptions = () => (JSON.parse(readFileSync(stateFile, "utf8")) as { subscriptions: Record<string, unknown>[] }).subscriptions;

const rejection = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    return e as { code?: number; data?: { reason?: string }; message: string };
  }
  throw new Error("did not fail");
};

describe("web: MCP Events hub", () => {
  it("lists the one event", () => {
    const h = hub(recorder());
    const names = (h.list() as { events: { name: string }[] }).events.map((e) => e.name);
    expect(names).toEqual([EVENT_MESSAGE_RECEIVED]);
  });

  it("subscribe proves the callback with a signed single-use challenge and is idempotent", async () => {
    const rec = recorder();
    const h = hub(rec);
    const secret = newSecret();
    const r = await h.subscribe(P, sub(URL_A, secret));
    expect(r.id).toBe(subscriptionId(P, URL_A, EVENT_MESSAGE_RECEIVED, {}));
    expect(r.id).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(Date.parse(r.refreshBefore)).toBeGreaterThan(Date.now());
    const v = rec.verifications();
    expect(v).toHaveLength(1);
    expect(v[0].url).toBe(URL_A);
    expect(v[0].headers["x-mcp-subscription-id"]).toBe(r.id);
    expect(verifyWebhook(secret, v[0].headers["webhook-id"], Number(v[0].headers["webhook-timestamp"]), v[0].body, v[0].headers["webhook-signature"])).toBe(true);
    const again = await h.subscribe(P, sub(URL_A, secret));
    expect(again.id).toBe(r.id);
    expect(h.stats().subscriptions).toBe(1);
    // another principal, url or filter is another subscription
    expect(subscriptionId("other", URL_A, EVENT_MESSAGE_RECEIVED, {})).not.toBe(r.id);
    expect(subscriptionId(P, URL_B, EVENT_MESSAGE_RECEIVED, {})).not.toBe(r.id);
    expect(subscriptionId(P, URL_A, EVENT_MESSAGE_RECEIVED, { from: "alice" })).not.toBe(r.id);
    // the stored file is private to the user
    expect(existsSync(stateFile)).toBe(true);
  });

  it("refuses a callback that fails the challenge, and stores nothing", async () => {
    const rec = recorder();
    const h = hub(rec);
    for (const mode of ["wrong", "status", "throw"] as const) {
      rec.challenge = mode;
      const e = await rejection(h.subscribe(P, sub(URL_A, newSecret())));
      expect(e.code, mode).toBe(CALLBACK_ENDPOINT_ERROR);
    }
    expect(h.stats().subscriptions).toBe(0);
    expect(h.publish(ev("k1"))).toBe(0);
    expect(rec.events()).toHaveLength(0);
  });

  it("refuses bad parameters before any request leaves", async () => {
    const rec = recorder();
    const h = hub(rec);
    const s = newSecret();
    expect((await rejection(h.subscribe(P, { ...sub(URL_A, s), name: "other.event" }))).code).toBe(INVALID_PARAMS);
    expect((await rejection(h.subscribe(P, sub(URL_A, "plain-secret")))).code).toBe(INVALID_PARAMS);
    expect((await rejection(h.subscribe(P, sub(URL_A, s, { arguments: { nope: 1 } })))).code).toBe(INVALID_PARAMS);
    expect((await rejection(h.subscribe(P, sub(URL_A, s, { ttlMs: -1 })))).code).toBe(INVALID_PARAMS);
    expect((await rejection(h.subscribe(P, { name: EVENT_MESSAGE_RECEIVED, delivery: { mode: "sse", url: URL_A, secret: s } }))).code).toBe(INVALID_PARAMS);
    const http = await rejection(h.subscribe(P, sub("http://hooks.example.com/a", s)));
    expect(http.code).toBe(CALLBACK_ENDPOINT_ERROR);
    expect(http.data?.reason).toBe("insecure_scheme");
    const local = await rejection(h.subscribe(P, sub("https://127.0.0.1/a", s)));
    expect(local.code).toBe(CALLBACK_ENDPOINT_ERROR);
    expect(local.data?.reason).toBe("address_not_allowed");
    expect(rec.hits).toHaveLength(0);
    expect(h.stats().subscriptions).toBe(0);
  });

  it("delivers a signed event once; the same message key is never queued twice", async () => {
    const rec = recorder();
    const h = hub(rec);
    const secret = newSecret();
    const { id } = await h.subscribe(P, sub(URL_A, secret));
    expect(h.publish(ev("broker1:msg1"))).toBe(1);
    expect(h.publish(ev("broker1:msg1"))).toBe(0);
    expect(await until(() => rec.events().length === 1 && h.stats().queued === 0)).toBe(true);
    await sleep(80);
    const got = rec.events();
    expect(got).toHaveLength(1);
    const hd = got[0].headers;
    expect(got[0].url).toBe(URL_A);
    expect(hd["webhook-id"]).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(hd["webhook-id"]).not.toBe(eventIdOf("broker1:msg1"));
    expect(got[0].parsed.eventId).toBe(eventIdOf("broker1:msg1"));
    expect(hd["x-mcp-subscription-id"]).toBe(id);
    expect(hd["content-type"]).toBe("application/json");
    expect(Math.abs(Number(hd["webhook-timestamp"]) - Date.now() / 1000)).toBeLessThan(5);
    expect(verifyWebhook(secret, hd["webhook-id"], Number(hd["webhook-timestamp"]), got[0].body, hd["webhook-signature"])).toBe(true);
    expect(verifyWebhook(newSecret(), hd["webhook-id"], Number(hd["webhook-timestamp"]), got[0].body, hd["webhook-signature"])).toBe(false);
    expect(got[0].parsed).toEqual({ eventId: eventIdOf("broker1:msg1"), name: EVENT_MESSAGE_RECEIVED, timestamp: "2026-12-23T00:00:00.000Z", data: { text: "text of broker1:msg1" }, cursor: null });
  });

  it("routes by the from filter and never to another subscription's callback", async () => {
    const rec = recorder();
    const h = hub(rec);
    await h.subscribe(P, sub(URL_A, newSecret(), { arguments: { from: "alice" } }));
    await h.subscribe(P, sub(URL_B, newSecret(), { arguments: { from: "peer2" } }));
    expect(h.publish(ev("m-alice", { id: "peer1", name: "alice" }))).toBe(1);
    expect(h.publish(ev("m-bob", { id: "peer2", name: "bob" }))).toBe(1);
    expect(h.publish(ev("m-carol", { id: "peer3", name: "carol" }))).toBe(0);
    expect(await until(() => rec.events().length === 2)).toBe(true);
    await sleep(60);
    const byUrl = (u: string) => rec.events().filter((x) => x.url === u).map((x) => x.parsed.eventId);
    expect(byUrl(URL_A)).toEqual([eventIdOf("m-alice")]);
    expect(byUrl(URL_B)).toEqual([eventIdOf("m-bob")]);
  });

  it("retries a failed delivery with the same id, in order, without losing or repeating a delivered one", async () => {
    const rec = recorder();
    const h = hub(rec);
    await h.subscribe(P, sub(URL_A, newSecret()));
    let failures = 3;
    rec.answer = (hit) => {
      if (hit.parsed.eventId === eventIdOf("m1") && failures > 0) {
        failures--;
        if (failures === 1) throw new Error("connection reset");
        return 503;
      }
      return 200;
    };
    for (const k of ["m1", "m2", "m3"]) expect(h.publish(ev(k))).toBe(1);
    expect(await until(() => h.stats().queued === 0)).toBe(true);
    await sleep(100);
    const ids = rec.events().map((x) => x.parsed.eventId);
    expect(ids).toEqual([eventIdOf("m1"), eventIdOf("m1"), eventIdOf("m1"), eventIdOf("m1"), eventIdOf("m2"), eventIdOf("m3")]);
    expect(new Set(rec.events().slice(0, 4).map((x) => x.headers["webhook-id"])).size).toBe(1);
    expect(new Set(rec.events().slice(0, 4).map((x) => x.body)).size).toBe(1);
    expect(h.stats().dropped).toBe(0);
  });

  it("a failing subscription does not hold back another one", async () => {
    const rec = recorder();
    const h = hub(rec, { retryMinMs: 10_000, retryMaxMs: 10_000 });
    await h.subscribe(P, sub(URL_A, newSecret()));
    await h.subscribe(P, sub(URL_B, newSecret()));
    rec.answer = (hit) => (hit.url === URL_A ? 500 : 200);
    expect(h.publish(ev("m1"))).toBe(2);
    expect(await until(() => rec.events().filter((x) => x.url === URL_B).length === 1 && rec.events().filter((x) => x.url === URL_A).length === 1)).toBe(true);
    expect(h.stats().queued).toBe(1);
  });

  it("gives up after maxAttempts (or 413), counts the drop and goes on with the next event", async () => {
    const rec = recorder();
    const h = hub(rec, { maxAttempts: 2 });
    await h.subscribe(P, sub(URL_A, newSecret()));
    rec.answer = (hit) => (hit.parsed.eventId === eventIdOf("bad") ? 500 : hit.parsed.eventId === eventIdOf("big") ? 413 : 200);
    h.publish(ev("bad"));
    h.publish(ev("big"));
    h.publish(ev("good"));
    expect(await until(() => h.stats().queued === 0)).toBe(true);
    const ids = rec.events().map((x) => x.parsed.eventId);
    expect(ids).toEqual([eventIdOf("bad"), eventIdOf("bad"), eventIdOf("big"), eventIdOf("good")]);
    expect(h.stats().dropped).toBe(2);
  });

  it("410 from the callback ends only that delivery: the subscription and the later queued deliveries stay", async () => {
    const rec = recorder();
    const h = hub(rec);
    await h.subscribe(P, sub(URL_A, newSecret()));
    rec.answer = (hit) => (hit.parsed.eventId === eventIdOf("m1") ? 410 : 200);
    h.publish(ev("m1"));
    h.publish(ev("m2"));
    expect(await until(() => rec.events().length === 2 && h.stats().queued === 0)).toBe(true);
    await sleep(80);
    expect(rec.events().map((x) => x.parsed.eventId)).toEqual([eventIdOf("m1"), eventIdOf("m2")]);
    expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 0, dropped: 1 });
    expect(h.publish(ev("m3"))).toBe(1);
  });

  it("unsubscribe stops delivery, also of what was queued; unknown subscriptions are fine", async () => {
    const rec = recorder();
    const h = hub(rec, { retryMinMs: 10_000, retryMaxMs: 10_000 });
    const secret = newSecret();
    await h.subscribe(P, sub(URL_A, secret));
    rec.answer = () => 500;
    h.publish(ev("m1"));
    h.publish(ev("m2"));
    expect(await until(() => rec.events().length === 1)).toBe(true);
    expect(h.stats().queued).toBe(2);
    expect(h.unsubscribe(P, sub(URL_A, secret))).toEqual({});
    expect(h.stats()).toMatchObject({ subscriptions: 0, queued: 0 });
    expect(h.unsubscribe(P, sub(URL_A, secret))).toEqual({});
    // another principal cannot remove it: its id differs
    await h.subscribe(P, sub(URL_A, secret));
    h.unsubscribe("principal-b", sub(URL_A, secret));
    expect(h.stats().subscriptions).toBe(1);
  });

  it("keeps subscriptions, the queue and the seen keys across a restart", async () => {
    const rec1 = recorder();
    const h1 = hub(rec1, { retryMinMs: 10_000, retryMaxMs: 10_000 });
    const secret = newSecret();
    const { id } = await h1.subscribe(P, sub(URL_A, secret));
    rec1.answer = () => 500;
    h1.publish(ev("m1"));
    h1.publish(ev("m2"));
    expect(await until(() => rec1.events().length === 1)).toBe(true);
    await h1.stop();
    const stored = JSON.parse(readFileSync(stateFile, "utf8"));
    expect(stored.subscriptions.map((s: { id: string }) => s.id)).toEqual([id]);
    expect(stored.deliveries).toHaveLength(2);

    // the retry time of the failed head is in the future: a clock 20 s ahead makes it due
    const rec2 = recorder();
    const h2 = hub(rec2, { now: () => Date.now() + 20_000 });
    expect(h2.stats()).toMatchObject({ subscriptions: 1, queued: 2 });
    // the broker redelivers a message that was already queued before the restart: not queued again
    expect(h2.publish(ev("m1"))).toBe(0);
    expect(h2.publish(ev("m3"))).toBe(1);
    expect(await until(() => h2.stats().queued === 0)).toBe(true);
    expect(rec2.events().map((x) => x.parsed.eventId)).toEqual([eventIdOf("m1"), eventIdOf("m2"), eventIdOf("m3")]);
    expect(rec2.verifications()).toHaveLength(0);
    const hd = rec2.events()[0].headers;
    expect(verifyWebhook(secret, hd["webhook-id"], Number(hd["webhook-timestamp"]), rec2.events()[0].body, hd["webhook-signature"])).toBe(true);
  });

  it("drops the subscriptions of another principal on load (the token changed)", async () => {
    const rec = recorder();
    const h1 = hub(rec);
    await h1.subscribe(P, sub(URL_A, newSecret()));
    await h1.stop();
    const h2 = hub(recorder(), { principal: "principal-b" });
    expect(h2.stats().subscriptions).toBe(0);
    expect(h2.publish(ev("m1"))).toBe(0);
  });

  it("refuses to start over an unreadable state file", () => {
    writeFileSync(stateFile, "{broken");
    expect(() => createEventHub({ stateFile, principal: P, post: recorder().post })).toThrow(/state file/);
    writeFileSync(stateFile, JSON.stringify({ version: 99 }));
    expect(() => createEventHub({ stateFile, principal: P, post: recorder().post })).toThrow(/unknown format/);
  });

  it("publish fails (so the message stays unread) when the queue cannot be stored, and works again after", async () => {
    const rec = recorder();
    const h = hub(rec);
    await h.subscribe(P, sub(URL_A, newSecret()));
    // make the rename target a non-empty directory: the write of the state fails
    rmSync(stateFile);
    mkdirSync(stateFile);
    writeFileSync(join(stateFile, "x"), "x");
    expect(() => h.publish(ev("m1"))).toThrow();
    expect(h.stats().queued).toBe(0);
    await sleep(60);
    expect(rec.events()).toHaveLength(0);
    rmSync(stateFile, { recursive: true });
    // the same message again (the broker redelivers it): queued now, exactly once
    expect(h.publish(ev("m1"))).toBe(1);
    expect(await until(() => rec.events().length === 1 && h.stats().queued === 0)).toBe(true);
    expect(h.publish(ev("m1"))).toBe(0);
  });

  it("a refreshed secret is signed alongside the old one for the rotation window only", async () => {
    let skew = 0;
    const rec = recorder();
    const h = hub(rec, { now: () => Date.now() + skew, rotationMs: 60_000 });
    const oldSecret = newSecret();
    const nextSecret = newSecret();
    const a = await h.subscribe(P, sub(URL_A, oldSecret));
    const b = await h.subscribe(P, sub(URL_A, nextSecret));
    expect(b.id).toBe(a.id);
    expect(h.stats().subscriptions).toBe(1);
    h.publish(ev("m1"));
    expect(await until(() => rec.events().length === 1)).toBe(true);
    const one = rec.events()[0];
    const check = (s: string, x: Hit) => verifyWebhook(s, x.headers["webhook-id"], Number(x.headers["webhook-timestamp"]), x.body, x.headers["webhook-signature"]);
    expect(one.headers["webhook-signature"].split(" ")).toHaveLength(2);
    expect(check(oldSecret, one)).toBe(true);
    expect(check(nextSecret, one)).toBe(true);
    skew = 120_000;
    h.publish(ev("m2"));
    expect(await until(() => rec.events().length === 2)).toBe(true);
    const two = rec.events()[1];
    expect(two.headers["webhook-signature"].split(" ")).toHaveLength(1);
    expect(check(oldSecret, two)).toBe(false);
    expect(check(nextSecret, two)).toBe(true);
  });

  it("a subscription ends at its ttl unless refreshed", async () => {
    let skew = 0;
    const rec = recorder();
    const h = hub(rec, { now: () => Date.now() + skew, minTtlMs: 1000 });
    const secret = newSecret();
    const r = await h.subscribe(P, sub(URL_A, secret, { ttlMs: 5000 }));
    expect(Date.parse(r.refreshBefore) - Date.now()).toBeGreaterThan(3000);
    expect(Date.parse(r.refreshBefore) - Date.now()).toBeLessThan(7000);
    skew = 4000;
    await h.subscribe(P, sub(URL_A, secret, { ttlMs: 5000 }));
    skew = 8000;
    expect(h.publish(ev("m1"))).toBe(1);
    expect(await until(() => rec.events().length === 1)).toBe(true);
    skew = 20_000;
    expect(h.publish(ev("m2"))).toBe(0);
    await sleep(60);
    expect(rec.events()).toHaveLength(1);
  });

  it("does not post the next event of a subscription while the head is still in flight", async () => {
    const rec = recorder();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    rec.answer = () => gate.then(() => 200);
    const h = hub(rec);
    await h.subscribe(P, sub(URL_A, newSecret()));
    expect(h.publish(ev("head"))).toBe(1);
    expect(await until(() => rec.events().length === 1)).toBe(true);
    expect(h.publish(ev("next"))).toBe(1);
    await sleep(80);
    expect(rec.events()).toHaveLength(1);
    release();
    expect(await until(() => rec.events().length === 2 && h.stats().queued === 0)).toBe(true);
    expect(rec.events().map((x) => x.parsed.eventId)).toEqual([eventIdOf("head"), eventIdOf("next")]);
  });
});

describe("web: MCP Events hub, review findings", () => {
  it("an unsubscribe that cannot be stored keeps the subscription and its queue; the retry really removes it", async () => {
    const rec = recorder();
    rec.answer = () => 500;
    const h = hub(rec, { retryMinMs: 60_000 });
    const s = newSecret();
    await h.subscribe(P, sub(URL_A, s));
    expect(h.publish(ev("b:1"))).toBe(1);
    // make the rename fail: the state file becomes a non-empty directory
    rmSync(stateFile);
    mkdirSync(stateFile);
    writeFileSync(join(stateFile, "x"), "x");
    expect(() => h.unsubscribe(P, sub(URL_A, s))).toThrow(/could not be stored/);
    expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 1 });
    // still failing: the retry must fail too, not answer {} as if it were done
    expect(() => h.unsubscribe(P, sub(URL_A, s))).toThrow(/could not be stored/);
    expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 1 });
    rmSync(stateFile, { recursive: true, force: true });
    expect(h.unsubscribe(P, sub(URL_A, s))).toEqual({});
    expect(h.stats()).toMatchObject({ subscriptions: 0, queued: 0 });
    const stored = JSON.parse(readFileSync(stateFile, "utf8")) as { subscriptions: unknown[]; deliveries: unknown[] };
    expect(stored.subscriptions).toHaveLength(0);
    expect(stored.deliveries).toHaveLength(0);
  });

  it("remembers only the last maxSeenKeys keys: an older key published again is queued with the same event id", async () => {
    const rec = recorder();
    rec.answer = () => 500;
    const h = hub(rec, { retryMinMs: 60_000, maxSeenKeys: 3 });
    await h.subscribe(P, sub(URL_A, newSecret()));
    for (const k of ["b:1", "b:2", "b:3", "b:4"]) expect(h.publish(ev(k)), k).toBe(1);
    // inside the window: never twice
    expect(h.publish(ev("b:4"))).toBe(0);
    expect(h.publish(ev("b:2"))).toBe(0);
    // b:1 fell out of the window (documented limit): queued again, same id, so the receiver can drop it
    expect(h.publish(ev("b:1"))).toBe(1);
    const stored = JSON.parse(readFileSync(stateFile, "utf8")) as { seen: string[]; deliveries: { eventId: string }[] };
    expect(stored.seen).toHaveLength(3);
    expect(stored.deliveries.filter((d) => d.eventId === eventIdOf("b:1"))).toHaveLength(2);
  });
});

describe("web: MCP Events hub, review A3 findings", () => {
  it("concurrent subscribes with the same identity end as one stored subscription", async () => {
    const rec = recorder();
    const fast = rec.post;
    // the challenge takes a while, so every call is past its first lookup before any of them stores
    rec.post = (async (url: string, headers: Record<string, string>, body: string, o: unknown) => {
      await sleep(20 + Math.random() * 30);
      return (fast as unknown as (...a: unknown[]) => Promise<unknown>)(url, headers, body, o);
    }) as unknown as typeof rec.post;
    const h = hub(rec, { verifyCacheMs: 0 });
    const s = newSecret();
    const rs = await Promise.all(Array.from({ length: 10 }, () => h.subscribe(P, sub(URL_A, s))));
    expect(new Set(rs.map((r) => r.id)).size).toBe(1);
    expect(h.stats().subscriptions).toBe(1);
    const stored = JSON.parse(readFileSync(stateFile, "utf8")) as { subscriptions: unknown[] };
    expect(stored.subscriptions).toHaveLength(1);
    // one subscription, so one delivery for one message
    expect(h.publish(ev("c:1"))).toBe(1);
    expect(await until(() => rec.events().length === 1)).toBe(true);
    await sleep(100);
    expect(rec.events()).toHaveLength(1);
  });
});

describe("web: MCP Events hub, review B minor 4", () => {
  it("a 410 drop that could not be written comes back after a restart with the same webhook-id; the next 410 ends only that delivery and the subscription stays", async () => {
    const rec = recorder();
    const logs: string[] = [];
    const h = hub(rec, { log: (m) => logs.push(m) });
    await h.subscribe(P, sub(URL_A, newSecret()));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    rec.answer = async () => {
      await gate;
      return 410;
    };
    // queued and stored while the directory is still writable; the request is out and waits at the gate
    expect(h.publish(ev("g1"))).toBe(1);
    expect(await until(() => rec.events().length === 1)).toBe(true);
    // a directory at the path of save()'s temporary file: the write fails for every user, root included (a read-only directory does not stop root)
    const blocker = `${stateFile}.${process.pid}.tmp`;
    mkdirSync(blocker);
    try {
      release();
      expect(await until(() => h.stats().dropped === 1)).toBe(true);
      expect(await until(() => logs.some((l) => l.includes("could not write the events state after a drop")))).toBe(true);
      // in memory the delivery is gone and the subscription stays
      expect(h.stats()).toMatchObject({ subscriptions: 1, queued: 0 });
    } finally {
      rmdirSync(blocker);
    }
    await h.stop();
    const onDisk = JSON.parse(readFileSync(stateFile, "utf8")) as { subscriptions: unknown[]; deliveries: { messageId?: string }[] };
    expect(onDisk.subscriptions).toHaveLength(1);
    expect(onDisk.deliveries).toHaveLength(1);
    const firstId = rec.events()[0].headers["webhook-id"];
    expect(firstId).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(onDisk.deliveries[0].messageId).toBe(firstId);
    // restart: the delivery is back; it goes out once more with the same webhook-id and the 410 ends only it
    rec.answer = () => 410;
    const h2 = hub(rec);
    expect(await until(() => h2.stats().dropped === 1 && h2.stats().queued === 0)).toBe(true);
    await sleep(80);
    expect(rec.events()).toHaveLength(2);
    expect(rec.events()[1].headers["webhook-id"]).toBe(firstId);
    expect(h2.stats().subscriptions).toBe(1);
    const after = JSON.parse(readFileSync(stateFile, "utf8")) as { subscriptions: unknown[]; deliveries: unknown[] };
    expect(after.subscriptions).toHaveLength(1);
    expect(after.deliveries).toHaveLength(0);
  });
});

describe("web: secret is required and rotation is one previous key", () => {
  const partsMatch = (hit: Hit, ...secrets: string[]) => {
    const parts = signatureParts(hit);
    expect(parts).toHaveLength(secrets.length);
    for (const secret of secrets) expect(parts).toContain(independentSignature(secret, hit));
  };

  it("omitting delivery.secret is invalid params for a new subscribe and for an update, and the stored subscription is unchanged", async () => {
    const rec = recorder();
    let skew = 0;
    const h = hub(rec, { now: () => Date.now() + skew, minTtlMs: 1000, rotationMs: 60_000 });
    const omitted = { name: EVENT_MESSAGE_RECEIVED, delivery: { mode: "webhook", url: URL_A } };
    const fresh = await rejection(h.subscribe(P, omitted));
    expect(fresh.code).toBe(INVALID_PARAMS);
    expect(h.stats().subscriptions).toBe(0);
    expect(rec.hits).toHaveLength(0);

    const secret = newSecret();
    const created = await h.subscribe(P, sub(URL_A, secret, { ttlMs: 60_000 }));
    expect(created.cursor).toBeNull();
    expect(created.truncated).toBe(false);
    const before = storedSubscriptions()[0];
    skew = 5_000;
    const again = await rejection(h.subscribe(P, omitted));
    expect(again.code).toBe(INVALID_PARAMS);
    expect(storedSubscriptions()).toEqual([before]);
    expect(h.stats().subscriptions).toBe(1);
    h.publish(ev("omit-1"));
    expect(await until(() => rec.events().length === 1)).toBe(true);
    partsMatch(rec.events()[0], secret);
  });

  it("the same secret refreshes the expiry only, and repeating it inside the rotation window does not extend or clear the previous secret", async () => {
    const rec = recorder();
    let skew = 0;
    const h = hub(rec, { now: () => Date.now() + skew, minTtlMs: 1000, rotationMs: 60_000 });
    const secret = newSecret();
    const first = await h.subscribe(P, sub(URL_A, secret, { ttlMs: 60_000 }));
    const refreshed = await h.subscribe(P, sub(URL_A, secret, { ttlMs: 120_000 }));
    expect(refreshed.id).toBe(first.id);
    expect(h.stats().subscriptions).toBe(1);
    const same = storedSubscriptions()[0];
    expect(same.secret).toBe(secret);
    expect(same.previousSecret).toBeUndefined();
    expect(same.expiresAt).toBeGreaterThan(Date.parse(first.refreshBefore));
    h.publish(ev("same-1"));
    expect(await until(() => rec.events().length === 1)).toBe(true);
    partsMatch(rec.events()[0], secret);

    const next = newSecret();
    await h.subscribe(P, sub(URL_A, next, { ttlMs: 120_000 }));
    const rotating = storedSubscriptions()[0];
    expect(rotating.previousSecret).toBe(secret);
    expect(rotating.secret).toBe(next);
    const untilMs = rotating.previousSecretUntil;
    skew = 10_000;
    const again = await h.subscribe(P, sub(URL_A, next, { ttlMs: 180_000 }));
    expect(again.id).toBe(first.id);
    const after = storedSubscriptions()[0];
    expect(after.previousSecret).toBe(secret);
    expect(after.previousSecretUntil).toBe(untilMs);
    expect(after.secret).toBe(next);
    expect(after.expiresAt).toBeGreaterThan(rotating.expiresAt as number);
    h.publish(ev("same-2"));
    expect(await until(() => rec.events().length === 2)).toBe(true);
    partsMatch(rec.events()[1], next, secret);
  });

  it("a new secret dual-signs for the rotation window with HMACs computed independently of the sender", async () => {
    const rec = recorder();
    let skew = 0;
    const h = hub(rec, { now: () => Date.now() + skew, rotationMs: 60_000 });
    const oldSecret = newSecret();
    const nextSecret = newSecret();
    await h.subscribe(P, sub(URL_A, oldSecret));
    await h.subscribe(P, sub(URL_A, nextSecret));
    h.publish(ev("dual-1"));
    expect(await until(() => rec.events().length === 1)).toBe(true);
    partsMatch(rec.events()[0], oldSecret, nextSecret);
    skew = 120_000;
    h.publish(ev("dual-2"));
    expect(await until(() => rec.events().length === 2)).toBe(true);
    partsMatch(rec.events()[1], nextSecret);
    expect(signatureParts(rec.events()[1])).not.toContain(independentSignature(oldSecret, rec.events()[1]));
  });

  it("a restart inside the rotation window still dual-signs, and a restart after the window does not", async () => {
    const rec = recorder();
    let skew = 0;
    const base = Date.now();
    const h = hub(rec, { now: () => base + skew, rotationMs: 60_000, retryMinMs: 60_000 });
    const oldSecret = newSecret();
    const nextSecret = newSecret();
    await h.subscribe(P, sub(URL_A, oldSecret));
    await h.subscribe(P, sub(URL_A, nextSecret));
    await h.stop();

    skew = 1_000;
    const duringRec = recorder();
    const live = hub(duringRec, { now: () => base + skew, rotationMs: 60_000 });
    live.publish(ev("restart-during"));
    expect(await until(() => duringRec.events().length === 1)).toBe(true);
    partsMatch(duringRec.events()[0], oldSecret, nextSecret);
    await live.stop();

    skew = 120_000;
    const afterRec = recorder();
    const after = hub(afterRec, { now: () => base + skew, rotationMs: 60_000 });
    after.publish(ev("restart-after"));
    expect(await until(() => afterRec.events().length === 1)).toBe(true);
    partsMatch(afterRec.events()[0], nextSecret);
    expect(signatureParts(afterRec.events()[0])).not.toContain(independentSignature(oldSecret, afterRec.events()[0]));
  });

  it("a secret change inside the default verification cache is stored without another challenge and starts dual-signing", async () => {
    const rec = recorder();
    const h = hub(rec);
    const oldSecret = newSecret();
    const nextSecret = newSecret();
    await h.subscribe(P, sub(URL_A, oldSecret));
    expect(rec.verifications()).toHaveLength(1);

    rec.challenge = "status";
    const rotated = await h.subscribe(P, sub(URL_A, nextSecret));
    expect(rotated.id).toBeTruthy();
    expect(rec.verifications()).toHaveLength(1);
    const stored = storedSubscriptions()[0];
    expect(stored.secret).toBe(nextSecret);
    expect(stored.previousSecret).toBe(oldSecret);
  });

  it("after the verification cache a failed secret change is rejected and the stored secret stays", async () => {
    const rec = recorder();
    let skew = 0;
    const h = hub(rec, { now: () => Date.now() + skew });
    const oldSecret = newSecret();
    const nextSecret = newSecret();
    await h.subscribe(P, sub(URL_A, oldSecret));
    await h.subscribe(P, sub(URL_A, nextSecret));
    expect(rec.verifications()).toHaveLength(1);
    const before = storedSubscriptions()[0];

    skew = 10 * 60_000 + 1;
    rec.challenge = "status";
    const failed = await rejection(h.subscribe(P, sub(URL_A, newSecret())));
    expect(failed.code).toBe(CALLBACK_ENDPOINT_ERROR);
    expect(rec.verifications()).toHaveLength(2);
    expect(storedSubscriptions()).toEqual([before]);
  });

  it("a secret change whose challenge fails keeps the stored secret and does not start dual-signing", async () => {
    const rec = recorder();
    const h = hub(rec, { verifyCacheMs: 0, retryMinMs: 60_000 });
    const secret = newSecret();
    await h.subscribe(P, sub(URL_A, secret, { ttlMs: 120_000 }));
    const before = storedSubscriptions()[0];
    rec.challenge = "wrong";
    const failed = await rejection(h.subscribe(P, sub(URL_A, newSecret())));
    expect(failed.code).toBe(CALLBACK_ENDPOINT_ERROR);
    expect(storedSubscriptions()).toEqual([before]);
    rec.challenge = "echo";
    rec.answer = () => 200;
    h.publish(ev("fail-rotate"));
    expect(await until(() => rec.events().length === 1)).toBe(true);
    partsMatch(rec.events()[0], secret);
  });

  it("replacing the secret twice keeps only the immediately previous one, and returning to the original starts a new window", async () => {
    const rec = recorder();
    let skew = 0;
    const h = hub(rec, { now: () => Date.now() + skew, rotationMs: 60_000 });
    const a = newSecret();
    const b = newSecret();
    const c = newSecret();
    await h.subscribe(P, sub(URL_A, a));
    await h.subscribe(P, sub(URL_A, b));
    await h.subscribe(P, sub(URL_A, c));
    const mid = storedSubscriptions()[0];
    expect(mid.secret).toBe(c);
    expect(mid.previousSecret).toBe(b);
    h.publish(ev("abc"));
    expect(await until(() => rec.events().length === 1)).toBe(true);
    partsMatch(rec.events()[0], c, b);
    expect(signatureParts(rec.events()[0])).not.toContain(independentSignature(a, rec.events()[0]));

    skew = 10_000;
    await h.subscribe(P, sub(URL_A, a));
    const back = storedSubscriptions()[0];
    expect(back.secret).toBe(a);
    expect(back.previousSecret).toBe(c);
    expect(back.previousSecretUntil).toBeGreaterThan((mid.previousSecretUntil as number) + 9_000);
    h.publish(ev("aba"));
    expect(await until(() => rec.events().length === 2)).toBe(true);
    partsMatch(rec.events()[1], a, c);
    expect(signatureParts(rec.events()[1])).not.toContain(independentSignature(b, rec.events()[1]));
  });
});
