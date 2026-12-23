// HTTP MCP（agent-messenger web）の往復検査。項番つきで PASS/FAIL を出し、token は必ず伏せる。
// usage: RELAY_DIR=<作業 dir> node verify.mjs [--rotated]
//   既定: (1)〜(9)。 --rotated: token 入れ替え後。(10) 旧 token が 401、新 token で (3)〜(8)（と (9)）が通る。
// 終了 code: 全 PASS = 0、FAIL あり = 1
import { randomBytes } from "node:crypto";
import { PEER_NAME, brokerHealth, callTool, http, makeRedact, openSession, readToken, revokedFiles, rpc, waitEcho } from "./mcp-client.mjs";

const rotated = process.argv.includes("--rotated");
const redact = makeRedact();
const pre = rotated ? "10/" : "";
let failed = 0;
function check(no, name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} (${pre}${no}) ${name}${detail ? ` — ${redact(detail)}` : ""}`);
  return ok;
}

const token = readToken();
const nonce = `nonce-${randomBytes(6).toString("hex")}`;

if (!rotated) {
  const r1 = await http("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: null });
  check(1, "token なしの POST /mcp は 401", r1.status === 401, `status=${r1.status}`);
  const r2 = await http("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: "wrong-" + randomBytes(12).toString("hex") });
  check(2, "誤った token は 401", r2.status === 401, `status=${r2.status}`);
} else {
  const old = revokedFiles()[0];
  if (!old) {
    check("a", "失効済み token の file がある", false, "web-token.revoked-* が無い");
  } else {
    const o = await http("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: readToken(old) });
    check("a", "入れ替え前の旧 token は 401", o.status === 401, `status=${o.status}`);
    check("b", "新 token は旧 token と別の値", readToken(old) !== token);
  }
}

const init = await openSession(token);
const session = init.session;
check(3, "initialize で Mcp-Session-Id が返る", init.status === 200 && !!session && init.json?.result?.serverInfo?.name === "agent-messenger", `status=${init.status} session=${session ? "あり" : "なし"} server=${init.json?.result?.serverInfo?.name}`);
if (!session) {
  console.log(`${failed ? "FAILED" : "OK"}: initialize に失敗したので以降は未実施`);
  process.exit(1);
}

const tl = await rpc(session, "tools/list", {});
const names = (tl.result?.tools ?? []).map((t) => t.name);
check(4, "tools/list に list_peers・send_message・check_messages", ["list_peers", "send_message", "check_messages"].every((n) => names.includes(n)), `tools=${names.join(",")}`);

const lp = await callTool(session, "list_peers", {});
let peers = "?";
try {
  peers = (await brokerHealth()).peers;
} catch (e) {
  peers = `health error ${e.message}`;
}
check(5, "list_peers に試験 peer が見え、隔離 broker 以外の peer が無い", !lp.isError && lp.text.includes(PEER_NAME) && peers === 2, `list_peers に ${PEER_NAME}: ${lp.text.includes(PEER_NAME)}; 隔離 broker の /health peers=${peers}（期待 2 = web + 試験 peer）`);

const sm = await callTool(session, "send_message", { to: PEER_NAME, message: `verify ${nonce}` });
check(6, "send_message が成功", !sm.isError, sm.text.split("\n")[0]);

const echo = await waitEcho(session, nonce);
check(7, "check_messages で nonce つきの echo を取得", echo.ok, echo.ok ? `nonce を含む echo を受信（${(echo.text.split("\n").find((l) => l.includes(nonce)) ?? "").slice(0, 80)}）` : "40 秒待っても来ない");

const del = await http("DELETE", undefined, { session, token });
check(8, "DELETE /mcp で session 終了", del.status >= 200 && del.status < 300, `status=${del.status}`);

const after = await http("POST", { jsonrpc: "2.0", id: 99, method: "tools/list" }, { session, token });
check(9, "終了後の session id での呼び出しが拒否される", after.status === 404 || after.status === 400, `status=${after.status}`);

console.log(`${failed === 0 ? "VERIFY OK" : "VERIFY FAILED"}${rotated ? " (rotated)" : ""}: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
