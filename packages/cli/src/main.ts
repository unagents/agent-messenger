#!/usr/bin/env node
/**
 * `npx -y @unagents/messenger <mcp|web|broker|status|peers|send|discover>`
 *
 * Fetches the broker / client packages from Gitea Packages (see config.ts / pkgs.ts),
 * caches them under ~/.agent-messenger/pkgs/ and runs them. `mcp` is the default.
 */
import { defineCommand, renderUsage, runMain } from "citty";
import { runBroker, runDiscover, runMcp, runPeers, runSend, runStatus, runWeb } from "./commands.js";
import { DEFAULT_REGISTRY, ENV, loadLoaderConfig } from "./config.js";
import { VERSION } from "./version.js";

const mcp = defineCommand({
  meta: { name: "mcp", description: "stdio MCP server (register in Claude Code); native client if available, else node" },
  run: () => runMcp(loadLoaderConfig()),
});

const web = defineCommand({
  meta: { name: "web", description: "MCP server over Streamable HTTP with MCP Events (webhooks): web [--host <addr>] [--port <n>]; node client, token from the environment. The version in this help is the CLI loader's; `web --version` prints the client's" },
  run: ({ rawArgs }) => runWeb(loadLoaderConfig(), rawArgs),
});

const broker = defineCommand({
  meta: { name: "broker", description: "run the broker daemon (foreground)" },
  run: () => runBroker(loadLoaderConfig()),
});

const status = defineCommand({
  meta: { name: "status", description: "broker health + peers" },
  run: () => runStatus(loadLoaderConfig()),
});

const peers = defineCommand({
  meta: { name: "peers", description: "list peers" },
  run: () => runPeers(loadLoaderConfig()),
});

const send = defineCommand({
  meta: { name: "send", description: 'send <name|id> <message...> — send a message into a session (from "cli")' },
  run: ({ rawArgs }) => runSend(loadLoaderConfig(), rawArgs),
});

const discover = defineCommand({
  meta: { name: "discover", description: "show how the broker is resolved and which brokers answer on the LAN" },
  run: () => runDiscover(loadLoaderConfig()),
});

const main = defineCommand({
  meta: {
    name: "agent-messenger",
    version: VERSION,
    description: `agent-messenger — Claude Code session messaging (cross-host). Packages: ${ENV.REGISTRY} (default ${DEFAULT_REGISTRY}), specs ${ENV.BROKER_SPEC} / ${ENV.CLIENT_SPEC} (default latest), cache ${ENV.PKGS_DIR}, ${ENV.REFRESH}=1 reinstalls, ${ENV.CLIENT}=node|native`,
  },
  subCommands: { mcp, web, broker, status, peers, send, discover },
  run: ({ rawArgs }) => {
    // citty runs the parent after a sub-command; only act when none was named (default = mcp)
    if (rawArgs.some((a) => !a.startsWith("-"))) return;
    return runMcp(loadLoaderConfig());
  },
});

// citty prints --version / --help / usage through consola, which prefixes every line with "[log] " when CI is set.
// stdout contract: `--version` is the version only, usage has no reporter prefix; diagnostics go to stderr.
const argv = process.argv.slice(2);
if (argv.length === 1 && argv[0] === "--version") {
  process.stdout.write(`${VERSION}\n`);
} else {
  void runMain(main, {
    showUsage: async (cmd, parent) => {
      process.stdout.write(`${await renderUsage(cmd, parent)}\n\n`);
    },
  });
}
