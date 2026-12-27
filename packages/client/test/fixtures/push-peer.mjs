// channel-push end-to-end fixture: one library client per process (the broker keys peers by pid + hostname).
// stdout: JSON lines {type: "ready"|"msg"|"state"|"sent"|"error", ...}. stdin: JSON lines {op: "send", to, text}.
import { createInterface } from "node:readline";
import { createMessengerClient } from "../../dist/index.mjs";

const out = (o) => process.stdout.write(JSON.stringify({ ...o, t: Date.now() }) + "\n");
const client = createMessengerClient({
  // diagnostics: only printed by a failing test (DIAG)
  log: (s) => out({ type: "log", s: String(s) }),
  streamHandlers: {
    onStreamState: (state, error) => out({ type: "state", state, code: error?.code ?? null }),
    onEvent: (ev) => out({ type: "event", ev }),
  },
  streamTiming: { reconnectMinMs: 100, reconnectMaxMs: 300 },
});
client.onMessage((m) => out({ type: "msg", id: m.id, text: m.text, mode: m.mode, from_name: m.from_name }));
try {
  await client.connect();
  out({ type: "ready", id: client.peer.id });
} catch (e) {
  out({ type: "error", message: String(e?.message ?? e) });
}
createInterface({ input: process.stdin }).on("line", async (line) => {
  const cmd = JSON.parse(line);
  try {
    if (cmd.op === "send") out({ type: "sent", ...(await client.send(cmd.to, cmd.text)) });
  } catch (e) {
    out({ type: "error", message: String(e?.message ?? e) });
  }
});
process.on("SIGTERM", async () => {
  await client.close().catch(() => {});
  process.exit(0);
});
