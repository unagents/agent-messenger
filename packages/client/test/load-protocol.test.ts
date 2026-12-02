/**
 * The public `loadProtocol` of core's `.` (決25 の段 (3)): reads a definition without a broker. Fake fetch and
 * local dirs only; nothing touches the network.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CodedError, PROTOCOL_LOAD_FAILED, loadProtocol } from "../../core/src/index.js";

const dir = mkdtempSync(join(tmpdir(), "am-load-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const GH = "https://api.github.com/repos/bantou/mono";
const RAW = "https://raw.githubusercontent.com/bantou/mono";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const def = { name: "bantou", version: "0.2.0", description: "bantou", "agent-messenger": { worker: { model: "x", effort: "high" } } };

function fake(routes: Record<string, { status: number; body: unknown }>) {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    const r = routes[url];
    if (r === undefined) throw new Error(`unexpected URL ${url}`);
    return { status: r.status, text: typeof r.body === "string" ? r.body : JSON.stringify(r.body) };
  };
  return { fetcher, calls };
}

describe("loadProtocol (core .)", () => {
  it("monorepo: the index names a dir under the repo; ref pinned to the sha; returns { name, version, ref, json, markdown }", async () => {
    const { fetcher, calls } = fake({
      [`${GH}/commits/main`]: { status: 200, body: { sha: SHA } },
      [`${RAW}/${SHA}/.protocol/protocol.json`]: { status: 200, body: { protocols: [{ name: "bantou", path: "packages/server/protocol" }, { name: "other", path: "x" }] } },
      [`${RAW}/${SHA}/packages/server/protocol/protocol.json`]: { status: 200, body: def },
      [`${RAW}/${SHA}/packages/server/protocol/PROTOCOL.md`]: { status: 200, body: "# bantou" },
    });
    const r = await loadProtocol({ repo: "bantou/mono", name: "bantou", ref: "main", version: "0.2.0", fetcher });
    expect(r).toEqual({ name: "bantou", version: "0.2.0", ref: SHA, json: def, markdown: "# bantou" });
    expect(calls.some((u) => u.includes("/tags"))).toBe(false);
  });

  it("failures are CodedError PROTOCOL_LOAD_FAILED carrying the cause's code", async () => {
    const { fetcher } = fake({
      [`${GH}/commits/main`]: { status: 200, body: { sha: SHA } },
      [`${RAW}/${SHA}/.protocol/protocol.json`]: { status: 200, body: { protocols: [{ name: "bantou", path: "p" }] } },
      [`${RAW}/${SHA}/p/protocol.json`]: { status: 200, body: def },
      [`${RAW}/${SHA}/p/PROTOCOL.md`]: { status: 404, body: "" },
    });
    const e = await loadProtocol({ repo: "bantou/mono", ref: "main", version: "0.3.0", fetcher }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CodedError);
    expect((e as CodedError).code).toBe(PROTOCOL_LOAD_FAILED);
    expect((e as Error).message).toContain("VERSION_MISMATCH");
    for (const bad of [{}, { repo: "a/b", path: "/x" }]) {
      expect(((await loadProtocol(bad).catch((x: unknown) => x)) as CodedError).code).toBe(PROTOCOL_LOAD_FAILED);
    }
  });

  it("path: a local dir (relative against cwd), with the index; ref is \"local\"", async () => {
    const root = join(dir, "mono");
    mkdirSync(join(root, ".protocol"), { recursive: true });
    mkdirSync(join(root, "defs", "bantou"), { recursive: true });
    writeFileSync(join(root, ".protocol", "protocol.json"), JSON.stringify({ protocols: [{ name: "bantou", path: "defs/bantou" }] }));
    writeFileSync(join(root, "defs", "bantou", "protocol.json"), JSON.stringify(def));
    const r = await loadProtocol({ path: "mono", cwd: dir });
    expect(r).toEqual({ name: "bantou", version: "0.2.0", ref: "local", json: def, markdown: "" });
  });
});
