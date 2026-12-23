// 中継 peer（bridge.mjs）の合成検査: 隔離 relay 2 組（A・B）の間で、A の HTTP MCP から B の試験 peer まで相関つきで往復する。
// 前提: A・B とも `RELAY_REPLY_TO=<中継 peer 名> relay.sh start` 済み、bridge.mjs が ready。
// usage: RELAY_DIR=<A の作業 dir> BRIDGE_B_DIR=<B の作業 dir> BRIDGE_B_BROKER_PORT=<port> BRIDGE_LOG=<bridge の log> node bridge-verify.mjs
// 終了 code: 全 PASS = 0、FAIL あり = 1。token は伏せる。
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PEER_NAME, brokerHealth, callTool, http, makeRedact, openSession, readToken, waitEcho } from "./mcp-client.mjs";

const BRIDGE = process.env.BRIDGE_NAME ?? "relay-bridge";
for (const k of ["BRIDGE_B_DIR", "BRIDGE_B_BROKER_PORT", "BRIDGE_LOG"])
  if (!process.env[k]) {
    console.error(`bridge-verify: ${k} が要る`);
    process.exit(2);
  }
{
  const n = Number(process.env.BRIDGE_B_BROKER_PORT);
  if (!Number.isInteger(n) || n < 1 || n > 65535 || (n >= 7900 && n <= 7999)) {
    console.error("bridge-verify: BRIDGE_B_BROKER_PORT は使えない（79xx は常設の環境が使う）");
    process.exit(2);
  }
}
const redact = makeRedact();
let failed = 0;
function check(no, name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} (B${no}) ${name}${detail ? ` — ${redact(detail)}` : ""}`);
  return ok;
}
const read = (f) => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return "";
  }
};
const bridgeLog = () => read(process.env.BRIDGE_LOG);
const bBatches = () => (read(join(process.env.BRIDGE_B_DIR, "logs", "testpeer.log")).match(/testpeer: batch \d+/g) ?? []).length;
const count = (s, re) => (s.match(re) ?? []).length;
const nonce = () => `corr-${randomBytes(6).toString("hex")}`;

const token = readToken();
const init = await openSession(token);
const session = init.session;
check(1, "A の HTTP MCP に initialize", init.status === 200 && !!session, `status=${init.status}`);
if (!session) process.exit(1);

let pa = "?";
let pb = "?";
try {
  pa = (await brokerHealth()).peers;
  pb = (await (await fetch(`http://127.0.0.1:${process.env.BRIDGE_B_BROKER_PORT}/health`, { signal: AbortSignal.timeout(5000) })).json()).peers;
} catch (e) {
  pb = `health error ${e.message}`;
}
check(2, "A・B の broker の peer 数がそれぞれ 3（web + 試験 peer + 中継 peer）", pa === 3 && pb === 3, `A=${pa} B=${pb}`);

const lp = await callTool(session, "list_peers", {});
check(3, "A の list_peers に中継 peer が見える", !lp.isError && lp.text.includes(`Name: ${BRIDGE}`), `found=${lp.text.includes(`Name: ${BRIDGE}`)}`);

const b0 = bBatches();
const n1 = nonce();
const s1 = await callTool(session, "send_message", { to: BRIDGE, message: `bridge-verify ${n1}` });
check(4, "中継 peer 宛ての send_message が成功", !s1.isError, s1.text.split("\n")[0]);
const e1 = await waitEcho(session, n1, 60000);
check(5, "B の試験 peer の返信が相関 ID つきで A の HTTP 側へ戻る（送信元は中継 peer）", e1.ok && e1.text.includes(`From ${BRIDGE} (`), e1.ok ? "相関 ID を含む返信を受信" : "60 秒待っても来ない");
check(6, "B の試験 peer が受けた束は 1 件増えただけ", bBatches() === b0 + 1, `before=${b0} after=${bBatches()}`);

// 許可していない送信元: A の試験 peer の返信（宛先は中継 peer）は転送されない
const d0 = count(bridgeLog(), /bridge: A dropped 1 /g);
const b1 = bBatches();
const n2 = nonce();
const s2 = await callTool(session, "send_message", { to: PEER_NAME, message: `bridge-verify-neg ${n2}` });
let seen = "";
let dropped = false;
for (let i = 0; i < 15 && !dropped; i++) {
  await sleep(2000);
  seen += (await callTool(session, "check_messages")).text;
  dropped = count(bridgeLog(), /bridge: A dropped 1 /g) > d0;
}
await sleep(6000);
seen += (await callTool(session, "check_messages")).text;
check(7, "許可していない送信元（A の試験 peer）の本文を中継 peer が捨てる", !s2.isError && dropped, `send ok=${!s2.isError} dropped=${dropped}`);
check(8, "捨てた本文は B へ届かず、A の HTTP 側にも戻らない", bBatches() === b1 && !seen.includes(n2), `B の束 before=${b1} after=${bBatches()} A に相関 ID=${seen.includes(n2)}`);

const n3 = nonce();
await callTool(session, "send_message", { to: BRIDGE, message: `bridge-verify ${n3}` });
const e3 = await waitEcho(session, n3, 60000);
check(9, "2 回目の往復も別の相関 ID で戻り、1 回目・破棄分の ID は混ざらない", e3.ok && !e3.text.includes(n1) && !e3.text.includes(n2), e3.ok ? "受信" : "60 秒待っても来ない");

const log = bridgeLog();
check(10, "中継 peer の log に本文（相関 ID）が出ていない", ![n1, n2, n3].some((n) => log.includes(n)), `A->B=${count(log, /A->B forwarded/g)} B->A=${count(log, /B->A forwarded/g)}`);

const del = await http("DELETE", undefined, { session, token });
check(11, "DELETE /mcp で session 終了", del.status >= 200 && del.status < 300, `status=${del.status}`);

console.log(`${failed === 0 ? "BRIDGE VERIFY OK" : "BRIDGE VERIFY FAILED"}: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
