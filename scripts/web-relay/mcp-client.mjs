// verify.mjs・events-fixture.mjs 共通: 隔離 relay の HTTP MCP を叩く最小 client。token は返り値にも出力にも出さない（redact を通す）。
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

if (!process.env.RELAY_DIR) {
  console.error("RELAY_DIR（作業 dir）を指定する。既定値は無い");
  process.exit(2);
}
export const DIR = resolve(process.env.RELAY_DIR);
export const WP = Number(process.env.RELAY_WEB_PORT ?? 17911);
export const BP = Number(process.env.RELAY_BROKER_PORT ?? 17910);
/** 常設の環境が使う 79xx と、数字でない port を拒否する（relay.sh を通さない単体実行でも効かせる） */
export function assertPort(p, label) {
  const n = Number(p);
  if (!Number.isInteger(n) || n < 1 || n > 65535 || (n >= 7900 && n <= 7999)) {
    console.error(`${label}: port ${p} は使えない（79xx は常設の環境が使う）`);
    process.exit(2);
  }
}
assertPort(WP, "RELAY_WEB_PORT");
assertPort(BP, "RELAY_BROKER_PORT");
export const WEB_NAME = process.env.RELAY_WEB_NAME ?? "relay-web";
export const PEER_NAME = process.env.RELAY_PEER_NAME ?? "relay-test-peer";
export const MCP_URL = `http://127.0.0.1:${WP}/mcp`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const readToken = (file = "web-token") => readFileSync(join(DIR, file), "utf8").trim();
/** 入れ替えで失効した token の file（新しい順） */
export const revokedFiles = () =>
  readdirSync(DIR)
    .filter((f) => f.startsWith("web-token.revoked-"))
    .sort()
    .reverse();

/** 出力に token が混ざらないようにする（現行と失効済みの全て） */
export function makeRedact() {
  const secrets = [];
  for (const f of ["web-token", ...revokedFiles()]) {
    try {
      const t = readToken(f);
      if (t) secrets.push(t);
    } catch {
      // 無ければ無視
    }
  }
  return (s) => secrets.reduce((acc, t) => acc.split(t).join("<token>"), String(s));
}

/** token === null なら Authorization を付けない */
export async function http(method, body, { session, token } = {}) {
  const headers = { accept: "application/json, text/event-stream" };
  if (token !== null) headers.authorization = `Bearer ${token ?? readToken()}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session) headers["mcp-session-id"] = session;
  const res = await fetch(MCP_URL, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    // JSON でない
  }
  return { status: res.status, session: res.headers.get("mcp-session-id"), json, text };
}

let rpcId = 1;
export const initBody = () => ({ jsonrpc: "2.0", id: rpcId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "relay-verify", version: "0" } } });

export async function openSession(token) {
  const r = await http("POST", initBody(), { token });
  if (r.status === 200 && r.session) await http("POST", { jsonrpc: "2.0", method: "notifications/initialized" }, { session: r.session, token });
  return r;
}

/** JSON-RPC の 1 呼び出し。error 応答はそのまま {error} で返す */
export async function rpc(session, method, params, token) {
  const r = await http("POST", { jsonrpc: "2.0", id: rpcId++, method, params }, { session, token });
  return { status: r.status, result: r.json?.result, error: r.json?.error };
}
export async function callTool(session, name, args = {}, token) {
  const r = await rpc(session, "tools/call", { name, arguments: args }, token);
  const text = (r.result?.content ?? []).map((c) => c.text ?? "").join("\n");
  return { ...r, text, isError: !!r.result?.isError || !!r.error };
}
export async function brokerHealth() {
  const res = await fetch(`http://127.0.0.1:${BP}/health`, { signal: AbortSignal.timeout(5000) });
  return res.json();
}
/** nonce のつく echo が check_messages に出るまで待つ */
export async function waitEcho(session, nonce, ms = 40000) {
  const end = Date.now() + ms;
  let all = "";
  while (Date.now() < end) {
    const r = await callTool(session, "check_messages");
    all += "\n" + r.text;
    if (all.includes(nonce) && /echo/.test(all)) return { ok: true, text: all };
    await sleep(2000);
  }
  return { ok: false, text: all };
}
