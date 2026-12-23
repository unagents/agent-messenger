/**
 * A fake `git` executable in a temp dir, for tests of `detectGitRoot` and the `web` host.
 * Nothing global changes: `withPath` swaps `process.env.PATH` only inside the callback and always restores it.
 * Every call appends its arguments (one line per call) to `logFile`; the pid of each call goes to `pidFile`.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** hang: never answers (30 s, so even the unfixed code ends) / fail: exit 128 + fatal on stderr / empty: exit 0, no stdout / none: no git at all */
export type FakeGitKind = 'hang' | 'fail' | 'empty' | 'none';

export interface FakeGit {
  kind: FakeGitKind;
  dir: string;
  logFile: string;
  pidFile: string;
  /** a PATH value in which the fake git (or, for 'none', no git at all) is what `git` resolves to */
  pathValue: string;
  /** argument lines of every call so far */
  calls(): string[];
  /** number of calls whose arguments contain `needle` */
  count(needle: string): number;
  /** pids of the fake git processes that were started */
  pids(): number[];
  /** run `fn` with process.env.PATH replaced; restored afterwards, also on error */
  withPath<T>(fn: () => T | Promise<T>): Promise<T>;
  /** kill leftover fake git processes and remove the temp dir */
  cleanup(): void;
}

const NL = String.fromCharCode(10);

const BODY: Record<Exclude<FakeGitKind, 'none'>, string> = {
  hang: 'exec /bin/sleep 30',
  fail: ['echo \'fatal: not a git repository (or any of the parent directories): .git\' >&2', 'exit 128'].join(NL),
  empty: 'exit 0',
};

const SYSTEM_PATH = '/usr/bin:/bin';

export function makeFakeGit(kind: FakeGitKind): FakeGit {
  const dir = mkdtempSync(join(tmpdir(), `am-fake-git-${kind}-`));
  const logFile = join(dir, 'calls.log');
  const pidFile = join(dir, 'pids.log');
  // 'none': PATH is only an empty directory, so nothing named git can be found
  const binDir = join(dir, 'bin');
  mkdirSync(binDir);
  if (kind !== 'none') {
    const bin = join(binDir, 'git');
    const script = ['#!/bin/sh', `echo "$*" >> '${logFile}'`, `echo $$ >> '${pidFile}'`, BODY[kind], ''].join(NL);
    writeFileSync(bin, script);
    chmodSync(bin, 0o755);
  }
  const pathValue = kind === 'none' ? binDir : `${binDir}:${SYSTEM_PATH}`;
  const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').split(NL).filter((l) => l !== '') : []);
  const fg: FakeGit = {
    kind,
    dir,
    logFile,
    pidFile,
    pathValue,
    calls: () => read(logFile),
    count: (needle) => read(logFile).filter((l) => l.includes(needle)).length,
    pids: () => read(pidFile).map(Number).filter((n) => Number.isInteger(n) && n > 0),
    async withPath(fn) {
      const saved = process.env.PATH;
      process.env.PATH = pathValue;
      try {
        return await fn();
      } finally {
        if (saved === undefined) delete process.env.PATH;
        else process.env.PATH = saved;
      }
    },
    cleanup() {
      for (const pid of fg.pids()) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return fg;
}

/** true while a process with this pid exists */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
