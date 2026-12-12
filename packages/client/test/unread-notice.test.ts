/**
 * The unread notice text differs on every notice, even for the same count and sender
 * (the receiving side drops a notice whose text equals the previous one).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ClientConfig } from "../src/config.js";
import { createStdioHost } from "../src/hosts/stdio.js";
import type { InboundMessage } from "../src/inbox.js";

const msg = (id: number): InboundMessage =>
  ({ id, from_id: "f1", from_name: "alice", from_hostname: "hostA", from_summary: "", from_cwd: "", text: "t", sent_at: "" }) as unknown as InboundMessage;

describe("unread notice text", () => {
  it("changes between two notices with the same count and sender; serial increases; head and tail are kept", async () => {
    const dir = mkdtempSync(join(tmpdir(), "am-unread-"));
    const lines: any[] = [];
    const server = createServer((c) => {
      let buf = "";
      c.on("data", (d) => {
        buf += d;
        let i: number;
        while ((i = buf.indexOf("\n")) !== -1) {
          lines.push(JSON.parse(buf.slice(0, i)));
          buf = buf.slice(i + 1);
        }
      });
      c.on("end", () => c.end());
    });
    const sock = join(dir, "s.sock");
    await new Promise<void>((r) => server.listen(sock, () => r()));
    const cfg = { delivery: "socket", sessionSocket: sock, sessionToken: "tok" } as unknown as ClientConfig;
    const host = createStdioHost({ cfg, log: () => {}, onClose: () => {} });
    expect(await host.notifier.unread(msg(40), 2)).toBe(true);
    expect(await host.notifier.unread(msg(41), 2)).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    const users = lines.filter((l) => l.type === "user").map((l) => l.message.content as string);
    expect(users).toEqual([
      "[agent-messenger] 未読 2 件（最新 #40・from alice@hostA・通知 1）。check_messages で受信してください",
      "[agent-messenger] 未読 2 件（最新 #41・from alice@hostA・通知 2）。check_messages で受信してください",
    ]);
    // same latest id again: still a different text (serial)
    expect(await host.notifier.unread(msg(41), 2)).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    const u3 = lines.filter((l) => l.type === "user").map((l) => l.message.content as string);
    expect(u3[2]).not.toBe(u3[1]);
    expect(u3[2]).toContain("通知 3");
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
