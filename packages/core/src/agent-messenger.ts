import type { MessageMeta, PeerScope } from "@unagents/messenger-protocol";
import { CLOSED, createMessengerClient, NOT_CONNECTED } from "./messenger.js";
import type { LinkStateEvent, MessengerClient, MessengerClientOptions, SendResult } from "./messenger.js";
import { CodedError } from "./peer.js";
import type { PeerState } from "./peer.js";
import type { BrokerInfo } from "./broker-info.js";
import type { InboundMessage } from "./inbox.js";
import { isMissingRoute, unsupportedMessage, UNWATCH_ROUTE, WATCH_ROUTE } from "./peer-watch.js";
import type { ProtocolDetail, ProtocolInfo, ProtocolPeer } from "./protocols.js";
import { normalizeVersion } from "./semver.js";

/** watch_peer's data: the peer the broker watches for this session (design 5.4). */
export type WatchResult = { target_id: string; target_name: string };
/** unwatch_peer's data: how many watches were removed. */
export type UnwatchResult = { removed: number };
/** send_message's data; `watch` only with `await_reply` (the watch's result, or why it failed; the message was sent). */
export type SendMessageResult = SendResult & { watch?: WatchResult | { error: string } };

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
    this.#c = createMessengerClient({ ...rest, startup: this.#startup, onState: (e) => this.#emitState(e) });
  }

  /** handlers of the `state` event (design 5.16); the latest is the outermost */
  #stateHandlers: ((event: LinkStateEvent, next: () => void) => unknown)[] = [];

  #emitState(e: LinkStateEvent): void {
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

  /** The other methods before connect: NOT_CONNECTED, nothing sent (design 5.2); after close: CLOSED; old broker: BROKER_TOO_OLD. */
  #ready(): void {
    if (this.#closed) throw new CodedError(`${CLOSED}: client closed`, CLOSED);
    if (!this.#connected) throw new CodedError(`${NOT_CONNECTED}: call connect() first`, NOT_CONNECTED);
    const old = this.#c.streamError();
    if (old) throw old;
  }

  // --- the methods named like the tools (design 5.3〜5.6, form 45): the tool's arguments, the tool's result as data ---

  async list_peers(args: { scope?: PeerScope; protocol?: string; version?: string } = {}): Promise<ProtocolPeer[]> {
    this.#ready();
    const scope = args.scope ?? "all";
    const protocol = args.protocol === undefined || args.protocol === "" ? undefined : String(args.protocol);
    const version = protocol === undefined || args.version === undefined || args.version === "" ? undefined : normalizeVersion(String(args.version));
    return this.#c.listPeers(scope, { protocol, version });
  }

  async send_message(args: { to: string; message: string; delivery?: "pull" | "push"; meta?: MessageMeta; await_reply?: boolean }): Promise<SendMessageResult> {
    this.#ready();
    const r: SendMessageResult = await this.#c.send(String(args.to), String(args.message), args.delivery, args.meta);
    if (args.await_reply !== true) return r;
    try {
      r.watch = await this.watch_peer({ to: r.to_id ?? args.to });
    } catch (e) {
      r.watch = { error: e instanceof Error ? e.message : String(e) };
    }
    return r;
  }

  async send_ping(args: { to: string; subject?: string }): Promise<SendResult> {
    this.#ready();
    return this.#c.ping(String(args.to), args.subject);
  }

  async check_messages(): Promise<{ messages: InboundMessage[] }> {
    this.#ready();
    return { messages: await this.#c.checkMessages() };
  }

  async get_protocol(args: { name: string; version?: string }): Promise<ProtocolDetail> {
    this.#ready();
    return this.#c.getProtocol(String(args.name), args.version);
  }

  async get_broker(): Promise<BrokerInfo> {
    this.#ready();
    return this.#c.getBroker();
  }

  /** The broker watches `to` for this session (a peer down notice follows if it goes first). A refusal throws. */
  async watch_peer(args: { to: string }): Promise<WatchResult> {
    this.#ready();
    try {
      const r = await this.#c.watchPeer(String(args.to));
      if (!r.ok) throw new Error(`Failed to watch: ${r.error ?? "unknown error"}`);
      return { target_id: r.target_id, target_name: r.target_name };
    } catch (e) {
      if (isMissingRoute(e, WATCH_ROUTE)) throw new Error(unsupportedMessage(WATCH_ROUTE));
      throw e;
    }
  }

  async unwatch_peer(args: { to: string }): Promise<UnwatchResult> {
    this.#ready();
    try {
      const r = await this.#c.unwatchPeer(String(args.to));
      if (!r.ok) throw new Error(`Failed to unwatch: ${r.error ?? "unknown error"}`);
      return { removed: r.removed ?? 0 };
    } catch (e) {
      if (isMissingRoute(e, UNWATCH_ROUTE)) throw new Error(unsupportedMessage(UNWATCH_ROUTE));
      throw e;
    }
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
