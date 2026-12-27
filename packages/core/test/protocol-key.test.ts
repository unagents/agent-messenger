/**
 * Design 形121 (1): `set_protocol` and `options.protocols` take the key `protocol` (a repo or a local path), as in
 * the user's example (UC3: `messenger.set_protocol({ protocol: repo/bantou })`). `repo` stays as an alias.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { AgentMessenger, loadConfig, loadProtocol } from "../src/index.js";
import type { InboundMessage } from "../src/inbox.js";
import { cfgEnv, eventsServer, fakeBroker, noLog, until } from "./helpers/fake-broker.js";
import type { LogEntry } from "./helpers/fake-broker.js";

const dir = mkdtempSync(join(tmpdir(), "am-core-protocol-key-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

function definition(name: string): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "protocol.json"), JSON.stringify({ name, version: "1.0.0", description: "demo", messages: { ping: { type: "object" } } }));
  writeFileSync(join(d, "PROTOCOL.md"), "doc");
  return d;
}

function msg(id: number, mode: "pull" | "ping") {
  return { id, from_id: "b1", from_name: "bob", text: `m${id}`, sent_at: "2026-12-01T00:00:00Z", mode };
}

/** The user's `{}` plus what a test needs to reach a fake broker instead of a real one. */
async function seam() {
  const log: LogEntry[] = [];
  const srv = await eventsServer(log);
  let served = false;
  const b = fakeBroker(srv.url, log, {
    "/poll-messages": () => (served ? { messages: [] } : ((served = true), { messages: [msg(1, "pull"), msg(2, "ping")] })),
  });
  const config = { ...loadConfig(cfgEnv), stateDir: dir, clientFile: join(dir, "client.json") };
  const options = { env: cfgEnv, log: noLog, config, brokerClient: b as never, streamTiming: { keepaliveTimeoutMs: 600_000 } };
  return { b, srv, options };
}

describe("set_protocol({ protocol }) — the user's example (UC3, 形121 (1))", () => {
  for (const key of ["protocol", "repo"] as const) {
    it(`new AgentMessenger({}) → set_name → set_protocol({ ${key} }) → connect({}) → on('message'); other events use the default action`, async () => {
      const { b, srv, options } = await seam();
      const path = definition(`key-${key}`);
      const messenger = new AgentMessenger({ ...options });
      cleanups.push(async () => {
        await messenger.close();
        await srv.close();
      });
      messenger.set_name("my-server");
      const noted = await messenger.set_protocol(key === "protocol" ? { protocol: path } : { repo: path });
      expect(noted).toEqual({ repo: path }); // the data's shape is unchanged
      const got: InboundMessage[] = [];
      messenger.on("message", (e) => {
        got.push(e);
      });
      await messenger.connect({});
      await until(() => got.length === 1 && b.bodies("/acknowledge-messages").length >= 2);
      expect(messenger.peer.name).toBe("my-server");
      expect(got.map((m) => m.id)).toEqual([1]);
      // ping (no handler): its default action acknowledges it; the message: acknowledged after the handler returned
      expect(b.bodies("/acknowledge-messages").flatMap((x: any) => x.message_ids).sort()).toEqual([1, 2]);
      expect(b.bodies("/set-protocol")).toHaveLength(1);
      expect(messenger.protocols().map((d) => d.name)).toEqual([`key-${key}`]);
    });
  }

  it("after connect: { protocol } loads and declares, like { repo }", async () => {
    const { b, srv, options } = await seam();
    const messenger = new AgentMessenger({ ...options });
    cleanups.push(async () => {
      await messenger.close();
      await srv.close();
    });
    await messenger.connect({});
    const a = await messenger.set_protocol({ protocol: definition("after-a") });
    const r = await messenger.set_protocol({ repo: definition("after-b") });
    expect(a).toMatchObject({ name: "after-a", version: "1.0.0" });
    expect(Object.keys(a).sort()).toEqual(Object.keys(r).sort()); // ProtocolInfo, same shape
    expect(b.bodies("/set-protocol")).toHaveLength(2);
  });

  it("options.protocols takes { protocol } (and { repo })", async () => {
    const { srv, options } = await seam();
    const messenger = new AgentMessenger({ ...options, protocols: [{ protocol: definition("opt-a") }, { repo: definition("opt-b") }] });
    cleanups.push(async () => {
      await messenger.close();
      await srv.close();
    });
    await messenger.connect({});
    expect(messenger.protocols().map((d) => d.name)).toEqual(["opt-a", "opt-b"]);
  });

  it("{ protocol, repo } with different values is an error; the same value is fine; a string still works", async () => {
    const { srv, options } = await seam();
    const messenger = new AgentMessenger({ ...options });
    cleanups.push(async () => {
      await messenger.close();
      await srv.close();
    });
    await expect(messenger.set_protocol({ protocol: "o/a", repo: "o/b" })).rejects.toThrow(/protocol and repo/);
    expect(await messenger.set_protocol({ protocol: "o/a", repo: "o/a", name: "x" })).toEqual({ repo: "o/a", name: "x" });
    expect(await messenger.set_protocol("o/c")).toEqual({ repo: "o/c" });
    await expect(messenger.set_protocol({} as never)).rejects.toMatchObject({ code: "INVALID_ARGUMENT", message: expect.stringMatching(/^INVALID_ARGUMENT: /) });
    expect(() => new AgentMessenger({ ...options, protocols: [{ protocol: "o/a", repo: "o/b" }] })).toThrow(/protocol and repo/);
  });
});

describe("loadProtocol({ protocol }) (形121 (1)); repo and path stay", () => {
  it("reads the same definition by protocol, repo and path; protocol ≠ repo is an error", async () => {
    const path = definition("load-key");
    const a = await loadProtocol({ protocol: path });
    expect(await loadProtocol({ repo: path })).toEqual(a);
    expect(await loadProtocol({ path })).toEqual(a);
    expect(await loadProtocol({ protocol: path, repo: path })).toEqual(a);
    expect(a.name).toBe("load-key");
    await expect(loadProtocol({ protocol: path, repo: "o/b" })).rejects.toThrow(/PROTOCOL_LOAD_FAILED.*protocol and repo/);
    await expect(loadProtocol({ protocol: path, path })).rejects.toThrow(/give one of/);
  });
});
