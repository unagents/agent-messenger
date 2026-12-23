// MCP Events の loopback 実測: events/list → events/subscribe（challenge 応答）→ 着信 1 件の webhook 受信と署名検証 →
// 本文取得（check_messages）→ events/unsubscribe → 購読解除後は届かない。
// callback は http://127.0.0.1 の fixture。pack した CLI の web は既定では https・公的アドレスしか許さないので、
// web を RELAY_ALLOW_PRIVATE_CALLBACKS=1 で起こしておく（env AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS=1。loopback bind のときだけ有効）。
// 口が無い・拒否されたときは「未実測」と理由を出して exit 3（成功扱いにしない）。
// usage: RELAY_DIR=<作業 dir> node events-fixture.mjs      port: RELAY_FIXTURE_PORT（既定 17931）
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { PEER_NAME, WEB_NAME, callTool, makeRedact, openSession, readToken, rpc, sleep, waitEcho } from "./mcp-client.mjs";

const FP = Number(process.env.RELAY_FIXTURE_PORT ?? 17931);
if (/^79\d\d$/.test(String(FP))) {
  console.error("79xx は使わない");
  process.exit(2);
}
const redact = makeRedact();
let failed = 0;
function check(no, name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} (E${no}) ${name}${detail ? ` — ${redact(detail)}` : ""}`);
  return ok;
}

const SECRET = "whsec_" + randomBytes(32).toString("base64");
const KEY = Buffer.from(SECRET.slice(6), "base64");
function signatureOk(id, ts, raw, header) {
  const expected = Buffer.from("v1," + createHmac("sha256", KEY).update(`${id}.${ts}.${raw}`, "utf8").digest("base64"));
  return String(header ?? "")
    .split(" ")
    .some((p) => {
      const g = Buffer.from(p);
      return g.length === expected.length && timingSafeEqual(g, expected);
    });
}

const verifications = [];
const attempts = [];
const server = createServer((req, res) => {
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const id = String(req.headers["webhook-id"] ?? "");
    const ts = Number(req.headers["webhook-timestamp"]);
    const signed = signatureOk(id, ts, raw, req.headers["webhook-signature"]);
    const fresh = Math.abs(Date.now() / 1000 - ts) < 300;
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      // null のまま記録
    }
    if (body?.type === "verification") {
      verifications.push({ signed });
      if (!signed) return void res.writeHead(401).end();
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ challenge: body.challenge }));
    }
    attempts.push({ id, signed, fresh, sub: String(req.headers["x-mcp-subscription-id"] ?? ""), body, raw });
    res.writeHead(signed && fresh ? 204 : 401).end();
  });
});
await new Promise((r) => server.listen(FP, "127.0.0.1", r));
const url = `http://127.0.0.1:${FP}/hook`;
const target = { name: "message.received", arguments: {}, delivery: { mode: "webhook", url, secret: SECRET }, ttlMs: 600000 };

let session = null;
let subId = null;
let unmeasured = null;
async function until(cond, ms) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(200);
  return cond();
}
try {
  const init = await openSession(readToken());
  session = init.session;
  if (!check(0, "initialize", init.status === 200 && !!session, `status=${init.status}`)) throw new Error("no session");

  const list = await rpc(session, "events/list", {});
  const evNames = (list.result?.events ?? []).map((e) => e.name);
  check(1, "events/list に message.received", evNames.includes("message.received"), `events=${evNames.join(",")}`);

  const sub = await rpc(session, "events/subscribe", target);
  if (sub.error) {
    unmeasured = `events/subscribe が拒否された: code=${sub.error.code} reason=${sub.error.data?.reason ?? "-"} message=${sub.error.message}。web を RELAY_ALLOW_PRIVATE_CALLBACKS=1 で起こしていないと http の loopback callback は登録できない`;
  } else {
    subId = sub.result?.id;
    check(2, "events/subscribe が購読 id と refreshBefore を返す", !!subId && !!sub.result?.refreshBefore && sub.result?.cursor === null, `id=${subId ? "あり" : "なし"} refreshBefore=${sub.result?.refreshBefore} cursor=${sub.result?.cursor}`);
    check(3, "callback へ署名つき verification が届き、challenge に応答した", verifications.length >= 1 && verifications.every((v) => v.signed), `verification=${verifications.length}件、署名 ${verifications.every((v) => v.signed) ? "OK" : "NG"}`);

    // 着信 1 件: 試験 peer へ送ると echo が 1 通 web へ戻る
    const nonce = `evt-${randomBytes(6).toString("hex")}`;
    const sm = await callTool(session, "send_message", { to: PEER_NAME, message: `fixture ${nonce}` });
    check(4, "着信のきっかけ（試験 peer への send_message）", !sm.isError, sm.text.split("\n")[0]);
    const got = await until(() => attempts.length >= 1, 30000);
    await sleep(3000);
    const a = attempts[0];
    check(5, "webhook を 1 件だけ受信（再送・重複なし）", got && new Set(attempts.map((x) => x.id)).size === 1 && attempts.length === 1, `受信 ${attempts.length} 件`);
    if (a) {
      check(6, "署名（HMAC-SHA256）と timestamp が正しい", a.signed && a.fresh, `signed=${a.signed} fresh=${a.fresh}`);
      check(7, "webhook-id は配信ごとの msg_ id（eventId と別）、body の eventId は evt_、購読 id header、event の中身", /^msg_[0-9a-f]{32}$/.test(a.id) && a.id !== a.body?.eventId && String(a.body?.eventId ?? "").startsWith("evt_") && a.sub === subId && a.body?.name === "message.received" && a.body?.data?.from_name === PEER_NAME && a.body?.data?.to_name === WEB_NAME, `from=${a.body?.data?.from_name} to=${a.body?.data?.to_name} sub一致=${a.sub === subId}`);
      check(8, "event に本文が入っていない", !a.raw.includes(nonce), "nonce が body に無い");
    }
    const echo = await waitEcho(session, nonce);
    check(9, "check_messages で本文（nonce つき echo）を取得", echo.ok, echo.ok ? "取得できた" : "取得できない");

    const un = await rpc(session, "events/unsubscribe", target);
    check(10, "events/unsubscribe が {} を返す", !un.error && JSON.stringify(un.result) === "{}", un.error ? un.error.message : "{}");
    const before = attempts.length;
    const nonce2 = `evt-${randomBytes(6).toString("hex")}`;
    await callTool(session, "send_message", { to: PEER_NAME, message: `fixture ${nonce2}` });
    const echo2 = await waitEcho(session, nonce2); // 着信は届いたが event にはならない（着信が無ければ検査にならないので FAIL）
    await sleep(5000);
    check(11, "購読解除後の着信は webhook にならない", echo2.ok && attempts.length === before, `着信の確認=${echo2.ok}、解除前 ${before} 件、解除後 ${attempts.length} 件`);
    subId = null;
  }
} catch (e) {
  if (!session) check(0, "実行", false, String(e.message));
  else check("x", "想定外の例外", false, String(e.stack ?? e).slice(0, 300));
} finally {
  if (session && subId) await rpc(session, "events/unsubscribe", target).catch(() => {});
  if (session) await (await import("./mcp-client.mjs")).http("DELETE", undefined, { session }).catch(() => {});
  server.close();
}
if (unmeasured) {
  console.log(`UNMEASURED: ${redact(unmeasured)}`);
  if (failed > 0) console.log(`EVENTS FAILED: ${failed} failed`);
  process.exit(failed === 0 ? 3 : 1);
}
console.log(`${failed === 0 ? "EVENTS OK" : "EVENTS FAILED"}: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
