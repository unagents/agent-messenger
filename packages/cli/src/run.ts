import { spawn } from "node:child_process";

/**
 * Run `command args` with inherited stdio, forward SIGINT / SIGTERM / SIGHUP, and end
 * this process with the child's exit code (or re-raise its signal) — same as the loader.
 * The returned promise never resolves; the process exits from the child's `exit` event.
 */
/** Client exit code: the channel start-up check was not confirmed (design channel-push 4). */
export const CHANNEL_UNCONFIRMED_EXIT = 3;
export const CHANNEL_UNCONFIRMED_MESSAGE =
  "[agent-messenger loader] client exited: channel not confirmed (start Claude Code with --dangerously-load-development-channels)";

/** One stderr line for a known client exit code; `null` for others. */
export function clientExitMessage(code: number | null): string | null {
  return code === CHANNEL_UNCONFIRMED_EXIT ? CHANNEL_UNCONFIRMED_MESSAGE : null;
}

export function runChild(command: string, args: string[], exitMessage?: (code: number | null) => string | null): Promise<never> {
  return new Promise<never>(() => {
    const child = spawn(command, args, { stdio: "inherit" });
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(sig, () => child.kill(sig));
    }
    child.on("error", (e) => {
      console.error(`[agent-messenger loader] cannot start ${command}: ${e.message}`);
      process.exit(1);
    });
    child.on("exit", (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      const msg = exitMessage?.(code) ?? null;
      if (msg) console.error(msg);
      process.exit(code ?? 0);
    });
  });
}
