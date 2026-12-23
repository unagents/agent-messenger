/**
 * `dist/web.mjs` must listen and answer MCP even when `git` hangs, fails or is missing (Issue #11 1.1).
 * Isolation: loopback test broker on an OS-picked port, discovery off, state in a temp dir, env from baseEnv().
 * The fake git lives in a temp dir that is put first on the child's PATH only; the real PATH is never changed.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { isAlive, makeFakeGit } from '../../core/test/helpers/fake-git.js';
import type { FakeGit, FakeGitKind } from '../../core/test/helpers/fake-git.js';
import { baseEnv, sleep, startBrokerPort } from './helpers.js';

const WEB_MAIN = fileURLToPath(new URL('../dist/web.mjs', import.meta.url));
const BROKER_TOKEN = 'test-token';
const WEB_TOKEN = 'web-git-hang-token-0123456789abcdef';
const BOUND_MS = 15_000;
const dir = mkdtempSync(join(tmpdir(), 'am-web-git-'));

const env: Record<string, string | undefined> = {
  ...baseEnv(),
  AGENT_MESSENGER_HOST: '127.0.0.1',
  AGENT_MESSENGER_PORT: '0',
  AGENT_MESSENGER_BIND: '127.0.0.1',
  AGENT_MESSENGER_TOKEN: BROKER_TOKEN,
  AGENT_MESSENGER_STATE: join(dir, 'broker.json'),
  AGENT_MESSENGER_DISCOVERY: 'off',
  AGENT_MESSENGER_CONFIG: join(dir, 'no-config.json'),
};

let broker: ChildProcess;
let brokerPort = 0;
const children: ChildProcess[] = [];
const fakes: FakeGit[] = [];

async function stop(p: ChildProcess): Promise<void> {
  if (p.exitCode !== null || p.signalCode !== null) return;
  const done = new Promise<void>((r) => p.once('exit', () => r()));
  p.kill('SIGTERM');
  // a process blocked in spawnSync cannot run its SIGTERM handler
  await Promise.race([done, sleep(2000)]);
  if (p.exitCode === null && p.signalCode === null) {
    p.kill('SIGKILL');
    await done;
  }
}

beforeAll(async () => {
  const s = await startBrokerPort(env);
  broker = s.proc;
  brokerPort = s.port;
  env.AGENT_MESSENGER_PORT = String(s.port);
});

afterEach(async () => {
  for (const c of children.splice(0)) await stop(c);
  for (const f of fakes.splice(0)) f.cleanup();
});

afterAll(async () => {
  await stop(broker);
  rmSync(dir, { recursive: true, force: true });
});

function startWebProc(pathValue: string, name: string) {
  const p = spawn(process.execPath, [WEB_MAIN, '--port', '0'], {
    env: {
      ...env,
      PATH: pathValue,
      AGENT_MESSENGER_NAME: name,
      AGENT_MESSENGER_WEB_TOKEN: WEB_TOKEN,
      AGENT_MESSENGER_HEARTBEAT_MS: '1000',
      AGENT_MESSENGER_WEB_STATE: join(dir, `${name}-events.json`),
    } as NodeJS.ProcessEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(p);
  let err = '';
  p.stderr!.on('data', (d: Buffer) => (err += d.toString()));
  p.stdout!.on('data', () => {});
  return { p, err: () => err };
}

async function until(cond: () => boolean, what: string, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timeout after ${ms} ms: ${what}`);
    await sleep(50);
  }
}

async function initialize(port: number): Promise<number> {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${WEB_TOKEN}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }),
  });
  const j = (await r.json()) as { result?: { serverInfo?: { name?: string } } };
  expect(j.result?.serverInfo?.name).toBe('agent-messenger');
  return r.status;
}

const listenPort = (err: string): number | null => {
  const m = /on http:[/][/]127[.]0[.]0[.]1:([0-9]+)[/]mcp/.exec(err);
  return m ? Number(m[1]) : null;
};

async function expectServes(kind: FakeGitKind | 'real') {
  const fake = kind === 'real' ? null : makeFakeGit(kind);
  if (fake) fakes.push(fake);
  const w = startWebProc(fake ? fake.pathValue : (process.env.PATH ?? '/usr/bin:/bin'), `web-git-${kind}`);
  const t0 = Date.now();
  await until(() => listenPort(w.err()) !== null, `listening line (git: ${kind}); stderr tail: ${w.err().split(WEB_TOKEN).join('***').slice(-300)}`, BOUND_MS);
  const port = listenPort(w.err())!;
  expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
  console.log(`${kind}: /health 200 after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  expect(await initialize(port)).toBe(200);
  expect(w.err()).not.toContain(WEB_TOKEN);
  if (fake) expect(fake.count('rev-parse --show-toplevel')).toBeLessThanOrEqual(1);
  return { fake, w };
}

describe('web host with a broken git', () => {
  for (const kind of ['real', 'none', 'fail', 'empty', 'hang'] as const) {
    it(`serves /health and MCP initialize within 15 s (git: ${kind})`, async () => {
      const { fake } = await expectServes(kind);
      if (kind === 'hang') {
        expect(fake!.pids().length).toBeGreaterThan(0);
        // the timed-out git is killed, not left behind
        for (let i = 0; i < 20 && fake!.pids().some(isAlive); i++) await sleep(100);
        expect(fake!.pids().filter(isAlive)).toEqual([]);
      }
    }, 40_000);
  }

  it('does not run git again when the broker restarts and the peer registers again', async () => {
    // a git that never answers: the start is bounded by the timeout, and registering again must not pay it a second time
    const { fake, w } = await expectServes('hang');
    const calls = fake!.count('rev-parse --show-toplevel');
    expect(calls).toBe(1);
    const regs = () => (w.err().match(/Registered as peer/g) ?? []).length;
    const before = regs();
    await stop(broker);
    const s = await startBrokerPort({ ...env, AGENT_MESSENGER_PORT: String(brokerPort), AGENT_MESSENGER_STATE: join(dir, 'broker2.json') });
    broker = s.proc;
    await until(() => regs() > before, 'the peer registered again after the broker restart', 30_000);
    await sleep(500);
    expect(fake!.count('rev-parse --show-toplevel')).toBe(calls);
  }, 60_000);
});
