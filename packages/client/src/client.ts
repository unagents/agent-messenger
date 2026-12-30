import { createMessengerClient, loadConfig } from "@unagents/messenger-core";
import type { Env, Logger } from "@unagents/messenger-core";
import { createStdioHost } from "./hosts/stdio.js";

/**
 * agent-messenger client (stdio MCP server, one per Claude Code session).
 * Registers with the broker, exposes tools, delivers inbound messages to the
 * session (inbox socket → channel notification → local buffer for check_messages).
 *
 * The peer logic lives in `messenger.ts` (library API), the tools in `tools/`, the stdio
 * transport and notifications in `hosts/stdio.ts`. This file wires them together and
 * owns `process.exit` and the signal handlers.
 */

export interface StartClientOptions {
  /** Environment to read configuration from (default `process.env`). */
  env?: Env;
  /** Log sink (default: stderr, prefixed `[agent-messenger] `). */
  log?: Logger;
}

export async function startClient(options: StartClientOptions = {}): Promise<void> {
  const env: Env = options.env ?? (process.env as Env);
  const log: Logger = options.log ?? ((msg: string) => console.error(`[agent-messenger] ${msg}`));
  const cfg = loadConfig(env, options.log); // 形97 (5): the caller's log, else stderr
  let cleaningUp = false;

  const host = createStdioHost({
    cfg,
    log,
    onClose: () => {
      cleanup();
    },
    onGiveUp: (reason) => {
      log(reason);
      cleanup(3);
    },
  });
  const client = createMessengerClient({
    env,
    log,
    config: cfg,
    autoStartBroker: true,
    // AGENT_MESSENGER_HOST=127.0.0.1 not answering: start the local broker as before (design UC5)
    startEnvLocalBroker: true,
    notifier: host.notifier,
    // protocol tools (#52): shown in this session's tool list before the unread notice of the message that offers them
    protocolToolsOnNotices: true,
    // receiver state → the gate: tools answer BROKER_TOO_OLD while the broker has no /events (design 5.3)
    streamHandlers: { onStreamState: (state, error) => host.gate.onStreamState(state, error) },
    // the automatic re-registration lost the name (NAME_TAKEN): stop like a failed start (exit 1), no retry
    onState: (e) => {
      if (e.state === "failed") cleanup(1);
    },
  });
  await client.connect();
  host.attach(client.registry, client.protocolTools);
  host.connect();
  log("MCP connected");

  async function cleanup(code = 0) {
    if (cleaningUp) return;
    cleaningUp = true;
    await client.close();
    process.exit(code);
  }
  process.on("SIGINT", () => {
    cleanup();
  });
  process.on("SIGTERM", () => {
    cleanup();
  });
}
