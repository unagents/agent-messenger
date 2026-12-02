import { createMessengerClient } from "./messenger.js";
import type { LinkStateEvent, MessengerClient, MessengerClientOptions } from "./messenger.js";
import { CodedError, type PeerState } from "./peer.js";
import type { BrokerInfo } from "./broker-info.js";
import type { ProtocolInfo } from "./protocols.js";
import type { Logger } from "./resolve.js";
import { ALREADY_ATTACHED, attachTo, type AttachOptions, type McpServerLike } from "./attach.js";
import { createToolSet, type ToolSet } from "./tools/toolset.js";
import { INSTRUCTIONS } from "./tools/defs.js";

/** Options of `AgentMessenger` (design 5.2): the library options of `createMessengerClient`, plus `protocols`. */
export type AgentMessengerOptions = Omit<MessengerClientOptions, "startup" | "onState"> & {
  /** Same as `set_protocol` before connect (design 5.6): loaded and declared by connect (step 5). */
  protocols?: { repo: string; version?: string }[];
};

/** The startup notes `connect` uses (design 5.2, step 1 pin and step 5 protocols). */
type StartupNotes = { checkFeatures: boolean; protocols: { repo: string; version?: string }[]; pin: string | null; persist: boolean };

function fieldOf(arg: unknown, key: string): unknown {
  return typeof arg === "string" ? arg : arg !== null && typeof arg === "object" ? (arg as Record<string, unknown>)[key] : undefined;
}

function valueOf(arg: unknown, key: string): string {
  const v = fieldOf(arg, key);
  if (typeof v !== "string") throw new TypeError(`${key} must be a string (got ${typeof v})`);
  return v;
}

function optionalOf(arg: unknown, key: string): string | undefined {
  const v = arg === undefined ? undefined : fieldOf(arg, key);
  if (v !== undefined && typeof v !== "string") throw new TypeError(`${key} must be a string (got ${typeof v})`);
  return v;
}

/**
 * The peer as a class (design 5.2, core stage 2). Creating it does no I/O. Before `connect` the `set_*` methods only
 * note the value (nothing goes to the broker); `connect` registers with it. The camelCase methods stay as the copies of
 * the current library API (same arguments and results).
 */
export class AgentMessenger {
  readonly #c: MessengerClient;
  readonly #startup: StartupNotes;
  #connected = false;
  #closed = false;
  /** the connect in progress: set_* called meanwhile wait for it (master-cap decision, form 90) */
  #connecting: Promise<void> | null = null;

  constructor(options: AgentMessengerOptions = {}) {
    const { protocols, ...rest } = options;
    this.#startup = { checkFeatures: true, protocols: (protocols ?? []).map((p) => ({ ...p })), pin: null, persist: false };
    this.#log = rest.log ?? ((msg: string) => console.error(`[agent-messenger] ${msg}`));
    this.#c = createMessengerClient({ ...rest, startup: this.#startup, onState: (e) => this.#emitState(e) });
  }

  readonly #log: Logger;
  #toolSet: (ToolSet & { changed(): void }) | null = null;
  /** attach's own state listeners (not `on` handlers: they always run) */
  #linkListeners: ((e: LinkStateEvent) => void)[] = [];
  /** set once attach succeeded: removes attach's listeners (close) */
  #detach: (() => void) | null = null;

  /**
   * The tools attach puts on an MCP server (design 5.8). 0.14.0: the default set (TOOL_DEFS).
   * The joint with the core stage 2 methods: the runner below (today the tool registry) is the one place to change.
   */
  get tools(): ToolSet {
    if (!this.#toolSet) this.#toolSet = createToolSet(this.#c.registry);
    return this.#toolSet;
  }

  /** The instructions to pass to `new Server(info, { instructions })` (design 5.15). Today the fixed text. */
  instructions(): string {
    return INSTRUCTIONS;
  }

  /**
   * Put the tools and the channel notices on an MCP server (design 5.15). Call before the server connects
   * (else MCP_ALREADY_CONNECTED) and before `connect()` (pings that arrive before attach are dropped).
   * Once per messenger (a second attach is ALREADY_ATTACHED). Do not set tools/list or tools/call handlers
   * on that server yourself.
   */
  async attach(server: McpServerLike, opts: AttachOptions = {}): Promise<void> {
    if (this.#detach) throw new CodedError(`${ALREADY_ATTACHED}: attach was already called on this messenger`, ALREADY_ATTACHED);
    const offTools = attachTo(
      {
        tools: this.tools,
        log: this.#log,
        setNotifier: (n) => this.#c.setNotifier(n),
        // the stream's own state and error (not the link's error, whose message already carries the code)
        onStreamState: (fn) =>
          void this.#linkListeners.push(() => {
            const s = this.#c.streamState();
            fn(s.state, s.error);
          }),
        close: () => this.close(),
      },
      server,
      opts
    );
    this.#detach = () => {
      offTools();
      this.#linkListeners = [];
    };
  }

  /** handlers of the `state` event (design 5.16); the latest is the outermost */
  #stateHandlers: ((event: LinkStateEvent, next: () => void) => unknown)[] = [];

  #emitState(e: LinkStateEvent): void {
    for (const fn of this.#linkListeners) {
      try {
        fn({ ...e });
      } catch {
        // an attach listener that throws changes nothing in the link
      }
    }
    // outermost first; next() calls the one inside, the innermost next() is the default (nothing; core logs it)
    const call = (i: number): void => {
      if (i < 0) return;
      const h = this.#stateHandlers[i];
      try {
        const r = h({ ...e }, () => call(i - 1));
        if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch(() => {});
      } catch {
        // a throwing state handler changes nothing in the link
      }
    };
    call(this.#stateHandlers.length - 1);
  }

  /** The link state and its error (design 5.2). */
  state(): LinkStateEvent {
    return this.#c.linkState();
  }

  /** Define a handler of an event (design 5.16). Returns a function that removes it. */
  on(name: "state", handler: (event: LinkStateEvent, next: () => void) => unknown): () => void {
    if (name !== "state") throw new TypeError(`unknown event: ${String(name)}`);
    this.#stateHandlers.push(handler);
    return () => this.off(name, handler);
  }

  off(name: "state", handler: (event: LinkStateEvent, next: () => void) => unknown): void {
    if (name !== "state") return;
    const i = this.#stateHandlers.lastIndexOf(handler);
    if (i !== -1) this.#stateHandlers.splice(i, 1);
  }

  /**
   * Where a set_* goes: "note" before connect; "send" after it. During a connect: wait for it, then send; when the
   * connect fails or is aborted, end with its error (form 90).
   */
  async #route(): Promise<"note" | "send"> {
    if (this.#connected) return "send";
    if (!this.#connecting) return "note";
    await this.#connecting;
    // close() won the race with connect (it resolves without a link): end like a closed client, send nothing
    if (this.#closed) throw new Error("client closed");
    return "send";
  }

  get peer(): Readonly<PeerState> {
    return this.#c.peer;
  }

  /** Start: find the broker, register (waiting out NAME_PENDING), open /events. Fails with a coded error (design 5.2). */
  async connect(options: { signal?: AbortSignal } = {}): Promise<void> {
    const p = this.#c.connect(options.signal ? { signal: options.signal } : undefined);
    this.#connecting = p;
    try {
      await p;
      this.#connected = true;
    } finally {
      if (this.#connecting === p) this.#connecting = null;
    }
  }

  close(): Promise<void> {
    this.#closed = true;
    // attach's listeners go with the messenger (form 107 (2)); a second attach stays ALREADY_ATTACHED
    this.#detach?.();
    return this.#c.close();
  }

  /** Before connect: noted (the registration uses it). After: sent to the broker, like the tool. */
  async set_name(arg: string | { name: string }): Promise<{ name: string }> {
    const name = valueOf(arg, "name");
    if ((await this.#route()) === "note") this.#c.peer.name = name;
    else await this.#c.setName(name);
    return { name };
  }

  async set_summary(arg: string | { summary: string }): Promise<{ summary: string }> {
    const summary = valueOf(arg, "summary");
    if ((await this.#route()) === "note") this.#c.peer.summary = summary;
    else await this.#c.setSummary(summary);
    return { summary };
  }

  /** Before connect: noted (connect loads and declares it, step 5). After: loaded and declared, like the tool. */
  async set_protocol(arg: string | { repo: string; version?: string }): Promise<ProtocolInfo | { repo: string; version?: string }> {
    const repo = valueOf(arg, "repo");
    const version = typeof arg === "object" ? optionalOf(arg, "version") : undefined;
    if ((await this.#route()) === "send") return this.#c.setProtocol(repo, version);
    const note = version === undefined ? { repo } : { repo, version };
    const i = this.#startup.protocols.findIndex((p) => p.repo === repo);
    if (i === -1) this.#startup.protocols.push(note);
    else this.#startup.protocols[i] = note;
    return { ...note };
  }

  /**
   * Before connect: drops the noted protocols (all, or those whose repo is `name` or ends with `/name`). After: like the
   * tool. Resolves with the number removed.
   */
  async unset_protocol(arg?: string | { name?: string }): Promise<{ removed: number }> {
    const name = optionalOf(arg, "name");
    if ((await this.#route()) === "send") return { removed: await this.#c.unsetProtocolCount(name) };
    const before = this.#startup.protocols.length;
    this.#startup.protocols =
      name === undefined ? [] : this.#startup.protocols.filter((p) => p.repo !== name && !p.repo.endsWith(`/${name}`));
    return { removed: before - this.#startup.protocols.length };
  }

  /** Before connect: notes the pin (first in the resolution order; `set_broker()` drops it). After: like the tool. */
  async set_broker(arg?: string | { url?: string; persist?: boolean }): Promise<BrokerInfo | { url: string | null }> {
    const url = optionalOf(arg, "url");
    const persist = typeof arg === "object" && arg !== null && arg.persist === true;
    if ((await this.#route()) === "send") return this.#c.setBroker(url, { persist });
    this.#startup.pin = url ?? null;
    this.#startup.persist = persist; // saved once connect is over (形96 (2)); the last call wins
    return { url: url ?? null };
  }

  // --- copies of the current library API (0.14.x; removed in 0.15.0) ---
  get registry() {
    return this.#c.registry;
  }
  send: MessengerClient["send"] = (...a) => this.#c.send(...a);
  ping: MessengerClient["ping"] = (...a) => this.#c.ping(...a);
  listPeers: MessengerClient["listPeers"] = (...a) => this.#c.listPeers(...a);
  setProtocol: MessengerClient["setProtocol"] = (...a) => this.#c.setProtocol(...a);
  unsetProtocol: MessengerClient["unsetProtocol"] = (...a) => this.#c.unsetProtocol(...a);
  getProtocol: MessengerClient["getProtocol"] = (...a) => this.#c.getProtocol(...a);
  getBroker: MessengerClient["getBroker"] = (...a) => this.#c.getBroker(...a);
  setBroker: MessengerClient["setBroker"] = (...a) => this.#c.setBroker(...a);
  setName: MessengerClient["setName"] = (...a) => this.#c.setName(...a);
  setSummary: MessengerClient["setSummary"] = (...a) => this.#c.setSummary(...a);
  checkMessages: MessengerClient["checkMessages"] = (...a) => this.#c.checkMessages(...a);
  onMessage: MessengerClient["onMessage"] = (...a) => this.#c.onMessage(...a);
  streamState: MessengerClient["streamState"] = (...a) => this.#c.streamState(...a);
  streamError: MessengerClient["streamError"] = (...a) => this.#c.streamError(...a);
}
