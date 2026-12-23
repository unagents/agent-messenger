// 隔離 broker 上の echo 試験 peer: stdio の `agent-messenger mcp` をここから駆動する。
// kind=confirm の channel 確認（confirm_channel）の後、未読の束ごとに echo を 1 通返す。環境は relay.sh から渡る。
// 返信先: 既定は束の先頭の件の送信元 ID（名前に依らないので、相手が set_name で改名しても届く）。
//   RELAY_REPLY_TO を渡したときだけ、その固定の名前へ返す（中継 peer の試験用）。
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const FIXED_REPLY_TO = process.env.RELAY_REPLY_TO || "";
// check_messages の文面（core の formatMessage）: 1 行目 `N message(s):`、空行、3 行目が先頭の件の見出し `From <name> (<id>)[@host] at <時刻>:`（名前が無ければ `From <id>...`）。
// 3 行目は本文より前にあるので、本文に偽の見出しを入れても先頭の送信元は変えられない。
const HEAD = /^From (?:.+ \(([A-Za-z0-9_-]+)\)|([A-Za-z0-9_-]+?))(?:@\S+)? at \S+:$/;
function firstSenderId(t) {
  const lines = t.split("\n");
  if (!/^\d+ message\(s\):$/.test(lines[0] ?? "") || lines[1] !== "") return null;
  const m = HEAD.exec(lines[2] ?? "");
  return m ? (m[1] ?? m[2]) : null;
}
const NAME = process.env.RELAY_PEER_NAME ?? "relay-test-peer";
if (!process.env.BIN) {
  console.error("testpeer: BIN（agent-messenger の path）が要る");
  process.exit(2);
}
const p = spawn(process.env.BIN, ["mcp"], { env: { ...process.env, AGENT_MESSENGER_NAME: NAME }, stdio: ["pipe", "pipe", "inherit"] });
const pending = new Map();
const notifications = [];
let next = 1;
let buf = "";
p.stdout.setEncoding("utf8");
p.stdout.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof m.id === "number" && pending.has(m.id)) {
      const h = pending.get(m.id);
      pending.delete(m.id);
      m.error ? h.reject(new Error(m.error.message)) : h.resolve(m.result);
    } else if (m.method) {
      notifications.push(m);
      if (notifications.length > 200) notifications.shift();
    }
  }
});
p.once("exit", (code) => {
  console.error(`testpeer: mcp exited ${code}`);
  process.exit(1);
});
for (const s of ["SIGTERM", "SIGINT"])
  process.on(s, () => {
    p.kill("SIGTERM");
    setTimeout(() => process.exit(0), 1500);
  });

function request(method, params) {
  const id = next++;
  return Promise.race([
    new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    }),
    sleep(20000).then(() => {
      throw new Error(`${method} timed out`);
    }),
  ]);
}
const text = (r) => (r?.content ?? []).map((c) => c.text ?? "").join("\n");
const isConfirm = (n) => n.method === "notifications/claude/channel" && n.params?.meta?.kind === "confirm" && n.params.meta.token;

await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: NAME, version: "0" } });
p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
// channel 確認の前に道具を呼ばない（未確認のまま 3 回呼ぶと client が exit 3 で終わる）
let confirm;
for (let i = 0; i < 120 && !(confirm = notifications.find(isConfirm)); i++) await sleep(250);
if (!confirm) {
  console.error("testpeer: no kind=confirm channel event within 30s");
  p.kill("SIGTERM");
  process.exit(1);
}
const c = await request("tools/call", { name: "confirm_channel", arguments: { token: confirm.params.meta.token } });
if (c?.isError) {
  console.error(`testpeer: confirm_channel failed: ${text(c).slice(0, 160)}`);
  p.kill("SIGTERM");
  process.exit(1);
}
console.error("testpeer: channel confirmed, ready");
let n = 0;
for (;;) {
  try {
    const r = await request("tools/call", { name: "check_messages", arguments: {} });
    const t = text(r);
    if (r?.isError) console.error(`testpeer: check_messages error: ${t.slice(0, 160)}`);
    else if (t && !/^No new messages/.test(t.trim())) {
      n++;
      console.error(`testpeer: batch ${n} (${t.length} chars)`);
      const to = FIXED_REPLY_TO || firstSenderId(t);
      if (!to) {
        console.error(`testpeer: reply ${n} SKIPPED: 束の先頭から送信元 ID を読めない`);
      } else {
        const s = await request("tools/call", { name: "send_message", arguments: { to, message: `echo ${n} from ${NAME}: ${t.slice(0, 400)}` } });
        console.error(`testpeer: reply ${n} (${FIXED_REPLY_TO ? "fixed name" : "sender id"})${s?.isError ? " ERROR" : ""}: ${text(s).slice(0, 160)}`);
      }
    }
  } catch (e) {
    console.error(`testpeer: ${String(e).slice(0, 200)}`);
  }
  await sleep(2000);
}
