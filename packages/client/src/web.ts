// Entry of the `web` command: `node dist/web.mjs [--host <addr>] [--port <n>]`.
// The MCP server of `main.ts` over Streamable HTTP, with MCP Events (see hosts/web.ts). Settings come from the
// environment (the token only from there: arguments show up in the process list).
import { startWeb } from "./hosts/web.js";
import { VERSION } from "./version.js";

const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  console.log(VERSION);
  process.exit(0);
}

function fail(message: string): never {
  console.error(`[agent-messenger] ${message}`);
  process.exit(1);
}

function option(name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith("--")) fail(`${name} needs a value`);
  return v;
}

const known = new Set(["--host", "--port"]);
for (let i = 0; i < argv.length; i++) {
  if (known.has(argv[i])) i++;
  else fail(`unknown argument ${argv[i]} (usage: web [--host <addr>] [--port <n>])`);
}

const host = option("--host");
const portText = option("--port");
const port = portText === undefined ? undefined : Number(portText);
if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) fail("--port is not a port number");

let stopping = false;
startWeb({
  host,
  port,
  onFatal: (reason) => {
    console.error(`[agent-messenger] ${reason}`);
    process.exit(1);
  },
})
  .then((web) => {
    const stop = (handover: boolean) => {
      if (stopping) return;
      stopping = true;
      web.close({ handover }).then(
        () => process.exit(0),
        () => process.exit(1)
      );
    };
    process.on("SIGINT", () => stop(false));
    process.on("SIGTERM", () => stop(false));
    // handover stop: the registration stays at the broker, a successor with the same name takes over the id and unread
    if (process.platform !== "win32") process.on("SIGUSR2", () => stop(true));
  })
  .catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)));
