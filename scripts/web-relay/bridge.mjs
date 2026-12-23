// 中継 peer（試験用）: 隔離 broker 2 個（A・B）に stdio の peer を 1 個ずつ持ち、
// A では BRIDGE_A_PEER、B では BRIDGE_B_PEER から来た本文だけを、反対側の固定宛先（同じ 2 件）へそのまま転送する。
// - 宛先は固定の 1 件ずつ。本文から宛先を決めない。相関 ID は本文に入れて運ぶ（本文は書き換えない）。
// - 受信の束は「件数」と各件の見出し行で検査し、合わなければ束ごと捨てる（本文に偽の見出しを入れる注入を通さない）。
//   そのため本文に空行で挟んだ `---` を含む通信は転送されない。
// - peer の一覧は中継しない。log は件数と文字数だけで、本文・token は出さない。
// 必須: RELAY_DIR（A 側の作業 dir） BRIDGE_B_DIR BRIDGE_B_BROKER_PORT BRIDGE_B_WEB_PORT BRIDGE_B_REGISTRY_PORT BRIDGE_B_PEER
// 任意: BRIDGE_NAME(relay-bridge) BRIDGE_A_PEER(RELAY_WEB_NAME または relay-web) BRIDGE_A_PEER_ID BRIDGE_B_PEER_ID RELAY_*_PORT（A 側）
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const need = (k) => {
  const v = process.env[k];
  if (!v) {
    console.error(`bridge: ${k} が要る`);
    process.exit(2);
  }
  return v;
};
const NAME = process.env.BRIDGE_NAME ?? "relay-bridge";
const cfg = {
  A: {
    dir: resolve(need("RELAY_DIR")),
    bp: process.env.RELAY_BROKER_PORT ?? "17910",
    wp: process.env.RELAY_WEB_PORT ?? "17911",
    rp: process.env.RELAY_REGISTRY_PORT ?? "17921",
    allow: process.env.BRIDGE_A_PEER ?? process.env.RELAY_WEB_NAME ?? "relay-web",
    allowId: process.env.BRIDGE_A_PEER_ID,
  },
  B: {
    dir: resolve(need("BRIDGE_B_DIR")),
    bp: need("BRIDGE_B_BROKER_PORT"),
    wp: need("BRIDGE_B_WEB_PORT"),
    rp: need("BRIDGE_B_REGISTRY_PORT"),
    allow: need("BRIDGE_B_PEER"),
    allowId: process.env.BRIDGE_B_PEER_ID,
  },
};
if (cfg.A.dir === cfg.B.dir || cfg.A.bp === cfg.B.bp) {
  console.error("bridge: A と B は別の作業 dir・別の broker port にする");
  process.exit(2);
}

const text = (r) => (r?.content ?? []).map((c) => c.text ?? "").join("\n");
const HEAD = /^From (?:(.+) \(([A-Za-z0-9_-]+)\)|([A-Za-z0-9_-]+?))(?:@\S+)? at \S+:$/;

/** check_messages の文面を件ごとに分ける。件数や見出しが合わなければ null（束ごと捨てる） */
export function parseBatch(t) {
  const m = /^(\d+) message\(s\):\n\n/.exec(t);
  if (!m) return null;
  const parts = t.slice(m[0].length).split("\n\n---\n\n");
  if (parts.length !== Number(m[1])) return null;
  const out = [];
  for (const p of parts) {
    const nl = p.indexOf("\n");
    const h = HEAD.exec(nl === -1 ? p : p.slice(0, nl));
    if (!h) return null;
    out.push({ name: h[1] ?? "", id: h[2] ?? h[3], body: nl === -1 ? "" : p.slice(nl + 1) });
  }
  return out;
}

class Side {
  constructor(label, c) {
    this.label = label;
    this.c = c;
    this.pending = new Map();
    this.notifications = [];
    this.next = 1;
    this.forwarded = 0;
    this.dropped = 0;
  }
  async start() {
    const env = { PATH: process.env.PATH, RELAY_DIR: this.c.dir, RELAY_BROKER_PORT: this.c.bp, RELAY_WEB_PORT: this.c.wp, RELAY_REGISTRY_PORT: this.c.rp, RELAY_SIDE_NAME: NAME };
    this.p = spawn("bash", [join(HERE, "side.sh"), "sh", "-c", 'exec "$BIN" mcp'], { env, stdio: ["pipe", "pipe", "inherit"] });
    let buf = "";
    this.p.stdout.setEncoding("utf8");
    this.p.stdout.on("data", (d) => {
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
        if (typeof m.id === "number" && this.pending.has(m.id)) {
          const h = this.pending.get(m.id);
          this.pending.delete(m.id);
          m.error ? h.reject(new Error(m.error.message)) : h.resolve(m.result);
        } else if (m.method) {
          this.notifications.push(m);
          if (this.notifications.length > 200) this.notifications.shift();
        }
      }
    });
    this.p.once("exit", (code) => {
      console.error(`bridge: ${this.label} mcp exited ${code}`);
      shutdown(1);
    });
    await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: NAME, version: "0" } });
    this.p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    // channel 確認の前に道具を呼ばない（未確認のまま 3 回呼ぶと client が終わる）
    const isConfirm = (n) => n.method === "notifications/claude/channel" && n.params?.meta?.kind === "confirm" && n.params.meta.token;
    let confirm;
    for (let i = 0; i < 480 && !(confirm = this.notifications.find(isConfirm)); i++) await sleep(250);
    if (!confirm) throw new Error(`${this.label}: kind=confirm が 120 秒以内に来ない`);
    const c = await this.tool("confirm_channel", { token: confirm.params.meta.token });
    if (c?.isError) throw new Error(`${this.label}: confirm_channel failed`);
    console.error(`bridge: ${this.label} ready`);
  }
  request(method, params) {
    const id = this.next++;
    return Promise.race([
      new Promise((res, rej) => {
        this.pending.set(id, { resolve: res, reject: rej });
        this.p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      }),
      sleep(20000).then(() => {
        throw new Error(`${this.label}: ${method} timed out`);
      }),
    ]);
  }
  tool(name, args) {
    return this.request("tools/call", { name, arguments: args });
  }
  /** 許可した送信元の本文だけを返す。他は数えて捨てる */
  async poll() {
    const r = await this.tool("check_messages", {});
    const t = text(r);
    if (r?.isError) {
      console.error(`bridge: ${this.label} check_messages error`);
      return [];
    }
    if (!t || /^No new messages/.test(t.trim())) return [];
    const items = parseBatch(t);
    if (!items) {
      this.dropped++;
      console.error(`bridge: ${this.label} dropped a batch (件数か見出しが合わない。${t.length} chars) total_dropped=${this.dropped}`);
      return [];
    }
    const ok = [];
    for (const it of items) {
      if (it.name === this.c.allow && (!this.c.allowId || it.id === this.c.allowId) && it.body) ok.push(it.body);
      else {
        this.dropped++;
        console.error(`bridge: ${this.label} dropped 1 (許可した送信元でない、または本文が空) total_dropped=${this.dropped}`);
      }
    }
    return ok;
  }
  async send(body) {
    // id を固定したときは id 宛てに送る（同名の別 peer へ届かないようにする）
    const s = await this.tool("send_message", { to: this.c.allowId ?? this.c.allow, message: body });
    if (s?.isError) throw new Error(`${this.label}: send_message failed`);
  }
}

const A = new Side("A", cfg.A);
const B = new Side("B", cfg.B);
let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const s of [A, B]) s.p?.kill("SIGTERM");
  setTimeout(() => process.exit(code), 1500);
}
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => shutdown(0));

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await Promise.all([A.start(), B.start()]);
  } catch (e) {
    console.error(`bridge: start failed: ${String(e.message ?? e).slice(0, 200)}`);
    shutdown(1);
    await sleep(3000);
  }
  console.error("bridge: ready");
  while (!stopping) {
    for (const [from, to] of [
      [A, B],
      [B, A],
    ]) {
      try {
        for (const body of await from.poll()) {
          await to.send(body);
          from.forwarded++;
          console.error(`bridge: ${from.label}->${to.label} forwarded ${from.forwarded} (${body.length} chars)`);
        }
      } catch (e) {
        console.error(`bridge: ${String(e.message ?? e).slice(0, 200)}`);
      }
    }
    await sleep(1500);
  }
}
