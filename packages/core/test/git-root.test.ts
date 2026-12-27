/** `detectGitRoot` must return a path or null, never throw and never block (Issue #11 1.1). */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectGitRoot } from '../src/peer.js';
import { isAlive, makeFakeGit } from './helpers/fake-git.js';
import type { FakeGit, FakeGitKind } from './helpers/fake-git.js';

const dirs: string[] = [];
const fakes: FakeGit[] = [];
afterEach(() => {
  for (const f of fakes.splice(0)) f.cleanup();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'am-git-root-'));
  dirs.push(d);
  return d;
};
const fake = (k: FakeGitKind) => {
  const f = makeFakeGit(k);
  fakes.push(f);
  return f;
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('detectGitRoot', () => {
  it('returns the toplevel inside a real repository', () => {
    const d = tmp();
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
    execFileSync('git', ['init', '-q'], { cwd: d, env });
    expect(realpathSync(detectGitRoot(d)!)).toBe(realpathSync(d));
  });

  it('returns null outside a repository', () => {
    // a fresh temp dir is outside any repository unless the system tmp is itself inside one
    expect(detectGitRoot(tmp())).toBeNull();
  });

  it('returns null, without throwing, when git is not installed', async () => {
    const f = fake('none');
    await f.withPath(() => expect(detectGitRoot(tmp())).toBeNull());
  });

  it('returns null when git exits non-zero', async () => {
    const f = fake('fail');
    await f.withPath(() => expect(detectGitRoot(tmp())).toBeNull());
    expect(f.count('rev-parse --show-toplevel')).toBe(1);
  });

  it('returns null when git exits 0 with empty output', async () => {
    const f = fake('empty');
    const r = await f.withPath(() => detectGitRoot(tmp()));
    expect(r).toBeNull();
  });

  it('returns null within 10 s when git never answers (the unfixed code blocks ~30 s)', async () => {
    const f = fake('hang');
    const t0 = Date.now();
    let r: string | null | undefined;
    let threw: unknown = null;
    await f.withPath(() => {
      try {
        r = detectGitRoot(tmp());
      } catch (e) {
        threw = e;
      }
    });
    const secs = (Date.now() - t0) / 1000;
    console.log(`hang: detectGitRoot took ${secs.toFixed(1)} s`);
    expect(threw).toBeNull();
    expect(secs).toBeLessThan(10);
    expect(r).toBeNull();
    // no fake git process is left behind
    for (let i = 0; i < 20 && f.pids().some(isAlive); i++) await sleep(100);
    expect(f.pids().length).toBeGreaterThan(0);
    expect(f.pids().filter(isAlive)).toEqual([]);
  }, 60_000);
});
