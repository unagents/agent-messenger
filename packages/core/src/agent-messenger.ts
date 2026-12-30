import { randomBytes } from "node:crypto";
import type { Envelope, MessageMeta, PeerScope } from "@unagents/messenger-protocol";
import type { ServedProtocolTool } from "./protocol-toolset.js";
import { BROKER_TOO_OLD, CLOSED, createMessengerClient, NOT_CONNECTED } from "./messenger.js";
import type { LinkStateEvent, MessengerClient, MessengerClientOptions, SendResult } from "./messenger.js";
import { CodedError } from "./peer.js";
import type { PeerState } from "./peer.js";
import type { BrokerInfo } from "./broker-info.js";
import { KEEP_UNREAD } from "./inbox.js";
import type { InboundMessage } from "./inbox.js";
import { isMissingRoute, unsupportedMessage, UNWATCH_ROUTE, WATCH_ROUTE } from "./peer-watch.js";
import type { ProtocolDetail, ProtocolInfo, ProtocolPeer } from "./protocols.js";
import type { LoadedDefinition } from "./load.js";
import { normalizeVersion } from "./semver.js";
import type { Logger } from "./resolve.js";
import { normalizeBrokerUrl } from "./resolve.js";
import { DEFAULT_HTTP_PORT, INVALID_ARGUMENT, REQUEST_FAILED } from "./constants.js";
import { toCoded } from "./protocol-error.js";
import { ALREADY_ATTACHED, attachTo, type AttachOptions, type McpServerLike } from "./attach.js";
import { createToolSet, type ToolSet } from "./tools/toolset.js";
import { INSTRUCTIONS } from "./tools/defs.js";
import type { ToolDescriptor, ToolResult } from "./tools/types.js";

/** The events of design 5.16 that carry a received message. */
export type MessageEventName = "message" | "push" | "ping" | "peer_down";
export type MessengerEventName = MessageEventName | "state";
/** A handler of a message event: `next()` runs the one inside (the default action innermost). */
export type MessageEventHandler = (event: InboundMessage, next: () => Promise<void>) => unknown;
export type StateEventHandler = (event: LinkStateEvent, next: () => void) => unknown;
/**
 * The default action of a message event (design 5.16). Resolving with `"keep"` leaves the message unread (taken and
 * acknowledged by check_messages); anything else acknowledges it. A throw leaves it and retries on the usual timer.
 */
export type DefaultEventAction = (event: InboundMessage) => "keep" | "ack" | Promise<"keep" | "ack">;

/** Without attach (library, nuxt): what the current library does (design 5.16, the column without attach). */
const LIBRARY_DEFAULTS: Record<MessageEventName, DefaultEventAction> = {
  message: () => "keep", // unread; acknowledged when check_messages takes it
  push: () => "keep", // unread (no channel to write it to)
  ping: () => "ack", // dropped, acknowledged at once
  peer_down: () => "keep", // unread; acknowledged when check_messages takes it
};

/** The event a received message belongs to, by its mode (an unknown or missing mode is a pull message). */
function eventOf(mode: unknown): MessageEventName {
  return mode === "push" ? "push" : mode === "ping" ? "ping" : mode === "peer_down" ? "peer_down" : "message";
}

/** watch_peer's data: the peer the broker watches for this session (design 5.4). */
export type WatchResult = { target_id: string; target_name: string };
/** unwatch_peer's data: how many watches were removed. */
export type UnwatchResult = { removed: number };
/** send_message's data; `watch` only with `await_reply` (the watch's result, or why it failed; the message was sent). */
export type SendMessageResult = SendResult & { watch?: WatchResult | { error: string } };

/** Options of `AgentMessenger` (design 5.2): the library options of `createMessengerClient`, plus `protocols`. */
export type AgentMessengerOptions = Omit<MessengerClientOptions, "startup" | "onState"> & {
  /** Same as `set_protocol` before connect (design 5.6): loaded and declared by connect (step 5). */
  /** `name`: the protocol of the repo's `.protocol/protocol.json` (index) to load; `ref`: the git ref to read (決25) */
  /** `protocol`: the repo (owner/name, URL) or local path; `repo` is the same (an alias; design 形121 (1)) */
  protocols?: ProtocolArg[];
};

/** The argument of `set_protocol` / an item of `options.protocols` (design 形121 (1)): `protocol` or its alias `repo`. */
export type ProtocolArg =
  | { protocol: string; repo?: string; version?: string; name?: string; ref?: string }
  | { repo: string; protocol?: string; version?: string; name?: string; ref?: string };

/** The startup notes `connect` uses (design 5.2, step 1 pin and step 5 protocols). */
type StartupNotes = { checkFeatures: boolean; protocols: { repo: string; version?: string; name?: string; ref?: string }[]; pin: string | null; persist: boolean };

/** the methods whose errors `toCoded` turns into CodedError (the constructor wraps them) */
const CODED_METHODS = [
  "set_name", "set_summary", "set_protocol", "unset_protocol", "set_broker", "list_peers", "send_message", "send_ping",
  "check_messages", "get_protocol", "get_broker", "watch_peer", "unwatch_peer", "send", "ping", "listPeers", "setProtocol",
  "unsetProtocol", "getProtocol", "getBroker", "setBroker", "setName", "setSummary", "checkMessages",
];

function fieldOf(arg: unknown, key: string): unknown {
  return typeof arg === "string" ? arg : arg !== null && typeof arg === "object" ? (arg as Record<string, unknown>)[key] : undefined;
}

function valueOf(arg: unknown, key: string): string {
  const v = fieldOf(arg, key);
  if (typeof v !== "string") throw new CodedError(`${INVALID_ARGUMENT}: ` + `${key} must be a string (got ${typeof v})`, INVALID_ARGUMENT);
  return v;
}

/** `protocol` or its alias `repo` (design 形121 (1)); both given with different values is an error. */
function protocolOf(arg: unknown): string {
  if (typeof arg === "string") return arg;
  const p = optionalOf(arg, "protocol");
  const r = optionalOf(arg, "repo");
  if (p !== undefined && r !== undefined && p !== r) throw new CodedError(`${INVALID_ARGUMENT}: ` + `protocol and repo name the same thing (repo is an alias); got different values ("${p}", "${r}")`, INVALID_ARGUMENT);
  const v = p ?? r;
  if (v === undefined) throw new CodedError(`${INVALID_ARGUMENT}: ` + "protocol must be a string (got undefined)", INVALID_ARGUMENT);
  return v;
}

/** An item of `options.protocols` as the startup note (`repo` holds the value; design 形121 (1)). */
function noteOf(p: ProtocolArg): { repo: string; version?: string; name?: string; ref?: string } {
  const note: { repo: string; version?: string; name?: string; ref?: string } = { ...p, repo: protocolOf(p) };
  delete (note as { protocol?: string }).protocol;
  return note;
}

function optionalOf(arg: unknown, key: string): string | undefined {
  const v = arg === undefined ? undefined : fieldOf(arg, key);
  if (v !== undefined && typeof v !== "string") throw new CodedError(`${INVALID_ARGUMENT}: ` + `${key} must be a string (got ${typeof v})`, INVALID_ARGUMENT);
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
    // an error out of the constructor is a CodedError too (spec messenger-methods): a bad option is INVALID_ARGUMENT
    try {
      this.#startup = { checkFeatures: true, protocols: (protocols ?? []).map(noteOf), pin: null, persist: false };
      this.#log = rest.log ?? ((msg: string) => console.error(`[agent-messenger] ${msg}`));
      this.#c = createMessengerClient({ ...rest, startup: this.#startup, onState: (e) => this.#emitState(e) });
      // protocol tools (#52): what was noted for a message goes with its acknowledgement
      this.#c.onAcked((id: number) => void this.#offered.delete(id));
      // another broker numbers its messages anew: what was noted belongs to the old one
      this.#c.onBrokerSwitch(() => this.#offered.clear());
    } catch (e) {
      throw toCoded(e, INVALID_ARGUMENT);
    }
    // every error a method gives out is a CodedError with a `<CODE>: …` message (spec messenger-methods); the tools keep their own text
    const self = this as unknown as Record<string, unknown>;
    for (const k of CODED_METHODS) {
      const f = self[k] as (...a: unknown[]) => unknown;
      self[k] = (...a: unknown[]): unknown => {
        try {
          const r = f.apply(this, a);
          return r instanceof Promise ? r.catch((e: unknown) => Promise.reject(toCoded(e))) : r;
        } catch (e) {
          throw toCoded(e);
        }
      };
    }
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
    if (!this.#toolSet) {
      // the built-in tools, then the protocol tools the subjects gave (#52; their input schema goes out as it is)
      const set = createToolSet({
        list: () => [...this.#c.registry.list(), ...(this.#c.protocolTools.list() as unknown as ToolDescriptor[])],
        call: (n, a, o) => this.#runTool(n, a, o),
      });
      this.#c.protocolTools.onChange(() => set.changed());
      this.#toolSet = set;
      // the tools are shown: the received messages go through #routeEvent from now on (protocol tools, #52)
      this.#protocolRoute = true;
      this.#syncInbox();
    }
    return this.#toolSet;
  }

  /** after check_messages took the buffer (method or tool): attach resets its unread count */
  #takenListeners = new Set<() => void>();
  #taken(): void {
    for (const fn of [...this.#takenListeners]) {
      try {
        fn();
      } catch {
        // a listener that throws changes nothing
      }
    }
  }

  /**
   * The ToolSet's runner (form 109 (4)): the same checks as the methods. After close: CLOSED; before connect: NOT_CONNECTED
   * (during a connect it waits for it). The cancel signal goes down to the tool's handler (form 107 (1)).
   */
  async #runTool(name: string, args: Record<string, unknown> | undefined, opts?: { signal?: AbortSignal }): Promise<ToolResult> {
    const fail = (code: string, text: string): ToolResult => ({ content: [{ type: "text", text: `${code}: ${text}` }], isError: true });
    if (!this.#closed && !this.#connected && this.#connecting) await this.#connecting.catch(() => {});
    if (this.#closed) return fail(CLOSED, "client closed");
    if (!this.#connected) return fail(NOT_CONNECTED, "call connect() first");
    // a protocol tool (#52): `call` to its subject, the `call_result` is the result
    if (this.#c.protocolTools.has(name)) return this.#c.protocolTools.call(name, args, opts);
    const r = await this.#c.registry.call(name, args, opts);
    if (name === "check_messages" && !r.isError) this.#taken();
    return r;
  }

  /** The instructions to pass to `new Server(info, { instructions })` (design 5.15). Today the fixed text. */
  instructions(): string {
    return INSTRUCTIONS;
  }

  /**
   * Put the tools and the channel notices on an MCP server (design 5.15). Call before the server connects
   * (else MCP_ALREADY_CONNECTED) and before `connect()` (pings that arrive before attach are dropped).
   * Once per messenger (a second attach, or one after close(), is ALREADY_ATTACHED). Do not set tools/list or tools/call handlers
   * on that server yourself. An `oninitialized` set before attach is wrapped and still called; do not assign
   * `oninitialized` after attach (it would drop the channel confirm). close() takes off what attach put there, but the tools/list and tools/call fallback stays (tools/call then answers CLOSED).
   */
  async attach(server: McpServerLike, opts: AttachOptions = {}): Promise<void> {
    // a closed messenger takes no attach either (form 114 (3)): nothing is put on a server for it
    if (this.#detach || this.#closed) throw new CodedError(`${ALREADY_ATTACHED}: attach was already called on this messenger, or it is closed`, ALREADY_ATTACHED);
    const attached = attachTo(
      {
        tools: this.tools,
        log: this.#log,
        on: (name, handler) => this.on(name, handler),
        setDefaultAction: (name, action) => this.setDefaultAction(name, action),
        redeliverKept: () => this.redeliverKept(),
        onTaken: (fn) => {
          this.#takenListeners.add(fn);
          return () => void this.#takenListeners.delete(fn);
        },
        onAcked: (fn) => this.#c.onAcked(fn),
        onBrokerSwitch: (fn) => this.#c.onBrokerSwitch(fn),
        // the stream's own state and error (not the link's error, whose message already carries the code)
        onStreamState: (fn) =>
          void this.#linkListeners.push(() => {
            const s = this.#c.streamState();
            fn(s.state, s.error);
          }),
        close: (error) => this.#close(error),
      },
      server,
      opts
    );
    this.#startConfirm = attached.startConfirm;
    this.#detach = () => {
      attached();
      this.#linkListeners = [];
    };
  }

  /** set by attach: sends the channel confirm (form 120 (2)) */
  #startConfirm: (() => Promise<void>) | null = null;

  /**
   * Send the channel confirm now (form 120 (2)(a)). For `attach(server, { confirm: "manual" })`: e.g. on streamable HTTP,
   * once the client's GET stream is open. No-op before attach, without the channel, after the confirm or after close().
   */
  async startChannelConfirm(): Promise<void> {
    if (this.#closed || !this.#startConfirm) return;
    await this.#startConfirm();
  }

  /** handlers of the `state` event (design 5.16); the latest is the outermost */
  #stateHandlers: StateEventHandler[] = [];
  /** handlers of the message events; the latest is the outermost */
  readonly #msgHandlers: Record<MessageEventName, MessageEventHandler[]> = { message: [], push: [], ping: [], peer_down: [] };
  /** the default actions (innermost); attach replaces them through `setDefaultAction` */
  readonly #defaults: Record<MessageEventName, DefaultEventAction> = { ...LIBRARY_DEFAULTS };
  /** the one inbox handler that routes to the events while any message event has a handler */
  #inboxOff: (() => void) | null = null;

  /**
   * @internal The seam for attach (design 5.15, 5.16): replace the default action of a message event (the column "with
   * attach"). Returns a function that puts the previous one back.
   */
  setDefaultAction(name: MessageEventName, action: DefaultEventAction): () => void {
    const prev = this.#defaults[name];
    this.#defaults[name] = action;
    return () => {
      if (this.#defaults[name] === action) this.#defaults[name] = prev;
    };
  }

  /**
   * @internal The seam for attach (form 106 (3)(4)): hand the messages the default actions left unread ("keep") to the
   * events again, in order — attach keeps them before the channel is confirmed and calls this after it. A message
   * kept again stays unread. Nothing goes to the broker but the acknowledgements; with no message event handler it
   * does nothing (the kept ones stay for check_messages).
   */
  redeliverKept(): Promise<void> {
    if (!this.#inboxOff) return Promise.resolve();
    return this.#c.redeliverKept();
  }

  /** One received message through its event's handlers (outermost first) down to the default action. */
  async #routeEvent(entry: InboundMessage): Promise<unknown> {
    const name = eventOf(entry.mode);
    if (name === "message") {
      // protocol tools (#52). A part of a list / call exchange: done here, acknowledged, shown nowhere
      if (this.#c.protocolTools.handleInbound(entry)) return undefined;
      const env = entry.envelope;
      if (env && env.kind === "event" && Array.isArray(env.tools) && env.tools.length > 0) {
        const names = this.#offered.get(entry.id);
        if (names === undefined) {
          // the tools are put in the set first; the message stays unread and comes here again after that.
          // Not awaited: the subject's list_result is a message behind this one
          this.#offer(entry, env);
          return KEEP_UNREAD;
        }
        // still asking the subject (a redelivery came meanwhile, e.g. after the channel confirm): not decided yet,
        // so no handler and no notice now; #offer hands the message out again when it is done
        if (names === null) return KEEP_UNREAD;
        // no tool got in the set (no definition in time, refused): the usual unread notice
        if (names.length > 0) entry = { ...entry, protocol_tools: names };
      }
    }
    const hs = this.#msgHandlers[name].slice();
    let keep = false;
    const pending: Promise<void>[] = [];
    const call = (i: number): Promise<void> => {
      if (i < 0) {
        const p = Promise.resolve(this.#defaults[name]({ ...entry })).then((r) => {
          if (r === "keep") keep = true;
        });
        p.catch(() => {}); // awaited below (Promise.all); a handler need not await next()
        pending.push(p);
        return p;
      }
      let calledNext: Promise<void> | null = null;
      const next = () => (calledNext ??= call(i - 1));
      const p = Promise.resolve(hs[i](entry, next)).then(() => calledNext ?? undefined);
      p.catch(() => {});
      pending.push(p);
      return p;
    };
    await call(hs.length - 1);
    // a next() called late (after its handler resolved, while the others are awaited) is awaited too before the ack
    // (form 109 (5)): wait until no new step was started meanwhile
    for (let n = 0; n !== pending.length; ) {
      n = pending.length;
      await Promise.all(pending);
    }
    // not calling next(): taken by the program, acknowledged (design 5.16 ack); next(): the default action's rule
    return keep ? KEEP_UNREAD : undefined;
  }

  /** protocol tools (#52): message id -> the names of its offered tools in the set ([] = none); absent = not arranged yet */
  readonly #offered = new Map<number, string[] | null>();
  /** protocol tools (#52): route the received messages also without a message event handler (tools shown, or tools served) */
  #protocolRoute = false;

  /** Put the tools a message offers in the set (asking its subject = the sender), then hand the message out again. */
  #offer(entry: InboundMessage, env: Envelope): void {
    // null = asking the subject (not decided); [] or the names only once the answer is in
    this.#offered.set(entry.id, null);
    // decided only while the message is still noted (an acknowledgement or a broker switch takes the note away)
    const decide = (names: string[]): void => {
      if (this.#offered.has(entry.id)) this.#offered.set(entry.id, names);
    };
    const offer = { protocol: env.protocol, ...(env.version !== undefined ? { version: env.version } : {}), subject: entry.from_id, tools: env.tools ?? [] };
    void this.#c.protocolTools
      .ensure(offer)
      .then(
        (r) => {
          decide(r.names);
          if (r.missing.length > 0) this.#log(`protocol tools: message #${entry.id} (${env.protocol}): not in the set: ${r.missing.join(", ")} (${r.reason ?? "unknown"})`);
        },
        (e) => {
          // no tool in the set: the usual unread notice (never left undecided)
          decide([]);
          this.#log(`protocol tools: message #${entry.id} (${env.protocol}): ${e instanceof Error ? e.message : String(e)}`);
        }
      )
      .then(() => (this.#closed ? undefined : this.#c.redeliverOne(entry.id)))
      .catch((e) => this.#log(`protocol tools: message #${entry.id}: redeliver failed: ${e instanceof Error ? e.message : String(e)}`));
  }

  /**
   * Subject side (#52): serve the tools of a protocol. This client then answers the `list` and `call` envelopes of
   * that protocol (those messages are acknowledged and not shown). Returns the remover.
   */
  serveProtocolTools(protocol: string, tools: ServedProtocolTool[]): () => void {
    this.#protocolRoute = true;
    this.#syncInbox();
    return this.#c.protocolTools.serve(protocol, tools);
  }

  /**
   * Subject side (#52): send a message that offers tools of a protocol (an `event` envelope with `tools`). The receiver
   * gets a protocol notice, asks this client for the definitions and shows the tools in its session.
   */
  async sendProtocolEvent(args: { to: string; message: string; protocol: string; version?: string; tools: string[] }): Promise<SendResult> {
    this.#ready();
    if (!Array.isArray(args.tools) || args.tools.length === 0) throw new CodedError(`${INVALID_ARGUMENT}: tools must be a non-empty array of tool ids`, INVALID_ARGUMENT);
    const envelope: Envelope = {
      v: 1,
      kind: "event",
      id: randomBytes(8).toString("hex"),
      protocol: String(args.protocol),
      ...(args.version !== undefined ? { version: String(args.version) } : {}),
      tools: args.tools.map(String),
    };
    try {
      return await this.#c.sendEnvelope(String(args.to), String(args.message), envelope);
    } catch (e) {
      throw toCoded(e);
    }
  }

  #syncInbox(): void {
    const any = this.#protocolRoute || (Object.keys(this.#msgHandlers) as MessageEventName[]).some((k) => this.#msgHandlers[k].length > 0);
    // the routing takes in the list / call exchanges: the subject is asked at the protocol notice (#52)
    if (any) this.#c.routeProtocolNotices();
    if (any && !this.#inboxOff) this.#inboxOff = this.#c.onMessage((m) => this.#routeEvent(m) as Promise<void>);
    else if (!any && this.#inboxOff) {
      this.#inboxOff();
      this.#inboxOff = null;
    }
  }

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

  /**
   * Define a handler of an event (design 5.16). A later handler wraps the earlier ones; `next()` calls the one inside,
   * the innermost `next()` the default action. Returns a function that removes it. Sends nothing to the broker.
   * With attach, the messages kept before the channel confirm go through the handlers again after it, so a handler
   * may see the same id twice (form 110 (3); the channel notice itself is not given twice).
   */
  on(name: "state", handler: StateEventHandler): () => void;
  on(name: MessageEventName, handler: MessageEventHandler): () => void;
  on(name: MessengerEventName, handler: StateEventHandler | MessageEventHandler): () => void {
    if (name === "state") this.#stateHandlers.push(handler as StateEventHandler);
    else if (name in this.#msgHandlers) {
      this.#msgHandlers[name as MessageEventName].push(handler as MessageEventHandler);
      this.#syncInbox();
    } else throw new CodedError(`${INVALID_ARGUMENT}: ` + `unknown event: ${String(name)}`, INVALID_ARGUMENT);
    return () => this.off(name as "state", handler as StateEventHandler);
  }

  off(name: "state", handler: StateEventHandler): void;
  off(name: MessageEventName, handler: MessageEventHandler): void;
  off(name: MessengerEventName, handler: StateEventHandler | MessageEventHandler): void {
    const list: unknown[] | undefined = name === "state" ? this.#stateHandlers : this.#msgHandlers[name as MessageEventName];
    if (!list) return;
    const i = list.lastIndexOf(handler);
    if (i !== -1) list.splice(i, 1);
    if (name !== "state") this.#syncInbox();
  }

  /**
   * Where a set_* goes: "note" before connect; "send" after it. During a connect: wait for it, then send; when the
   * connect fails or is aborted, end with its error (form 90).
   */
  async #route(): Promise<"note" | "send"> {
    if (this.#connected) return "send";
    if (!this.#connecting) return "note";
    await this.#connecting;
    // close() during the connect makes connect reject with ABORTED (spec core-connection scenario 21), so the await above
    // throws that. Left here: a close() that lands after connect resolved but before this line: end like a closed client
    if (this.#closed) throw new CodedError(`${CLOSED}: client closed`, CLOSED);
    return "send";
  }

  get peer(): Readonly<PeerState> {
    return this.#c.peer;
  }

  /** Start: find the broker, register (waiting out NAME_PENDING), open /events. Fails with a coded error (design 5.2). */
  connect(options: { signal?: AbortSignal } = {}): Promise<void> {
    // a second call during the start gets the same Promise (spec core-connection scenario 19); its signal is ignored
    if (this.#connecting) return this.#connecting;
    const inner = this.#c.connect(options.signal ? { signal: options.signal } : undefined);
    const w: Promise<void> = inner.then(
      () => {
        if (!this.#closed) this.#connected = true;
      },
      (e) => {
        throw toCoded(e);
      }
    );
    this.#connecting = w;
    const done = (): void => {
      if (this.#connecting === w) this.#connecting = null;
    };
    w.then(done, done);
    return w;
  }

  close(): Promise<void> {
    return this.#close();
  }

  /** `error`: the error of the `closed` state event (attach's give up: CHANNEL_UNCONFIRMED, form 124 (1)) */
  #close(error?: CodedError): Promise<void> {
    this.#closed = true;
    // attach's listeners go with the messenger (form 107 (2)); a second attach stays ALREADY_ATTACHED
    this.#detach?.();
    // protocol tools (#52): every exchange that waits ends here
    this.#c.protocolTools.stop();
    return this.#c.close(error);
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
  async set_protocol(
    arg: string | ProtocolArg
  ): Promise<ProtocolInfo | { repo: string; version?: string; name?: string; ref?: string }> {
    const repo = protocolOf(arg);
    const version = typeof arg === "object" ? optionalOf(arg, "version") : undefined;
    const name = typeof arg === "object" ? optionalOf(arg, "name") : undefined;
    const ref = typeof arg === "object" ? optionalOf(arg, "ref") : undefined;
    if ((await this.#route()) === "send") return this.#c.setProtocol(repo, version, name, ref);
    const note: { repo: string; version?: string; name?: string; ref?: string } = { repo };
    if (version !== undefined) note.version = version;
    if (name !== undefined) note.name = name;
    if (ref !== undefined) note.ref = ref;
    const i = this.#startup.protocols.findIndex((p) => p.repo === repo && p.name === name);
    if (i === -1) this.#startup.protocols.push(note);
    else this.#startup.protocols[i] = note;
    return { ...note };
  }

  /**
   * Before connect: drops the noted protocols (all, or those named `name`: a note naming an index entry by its name,
   * another by its repo being `name` or ending with `/name`; design 形96 (1)). After: like the
   * tool. Resolves with the number removed.
   */
  async unset_protocol(arg?: string | { name?: string }): Promise<{ removed: number }> {
    const name = optionalOf(arg, "name");
    if ((await this.#route()) === "send") return { removed: await this.#c.unsetProtocolCount(name) };
    const before = this.#startup.protocols.length;
    this.#startup.protocols =
      name === undefined
        ? []
        : this.#startup.protocols.filter((p) =>
            p.name !== undefined ? p.name !== name : p.repo !== name && !p.repo.endsWith(`/${name}`)
          );
    return { removed: before - this.#startup.protocols.length };
  }

  /**
   * The definitions connect loaded from `protocols` / the noted `set_protocol` (決25 の段 (3)), in order: `{ name,
   * version, ref (commit sha, or "local"), json, markdown }`. Not reloaded (read at connect only); [] before connect.
   */
  protocols(): LoadedDefinition[] {
    return this.#c.startupProtocols();
  }

  /** Before connect: notes the pin (first in the resolution order; `set_broker()` drops it). After: like the tool. */
  async set_broker(arg?: string | { url?: string; persist?: boolean }): Promise<BrokerInfo | { url: string | null }> {
    const url = optionalOf(arg, "url");
    const persist = typeof arg === "object" && arg !== null && arg.persist === true;
    if ((await this.#route()) === "send") return this.#c.setBroker(url, { persist });
    // "host:port" → http://host:port, as after connect (design 形123 (6)); a bad value fails here with INVALID_BROKER_URL
    this.#startup.pin = url === undefined ? null : normalizeBrokerUrl(url, DEFAULT_HTTP_PORT);
    this.#startup.persist = persist; // saved once connect is over (形96 (2)); the last call wins
    return { url: this.#startup.pin };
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
    const scope = (typeof args.scope === "string" ? args.scope : "all") as PeerScope;
    const protocol = args.protocol === undefined || args.protocol === "" ? undefined : String(args.protocol);
    const version = protocol === undefined || args.version === undefined || args.version === "" ? undefined : normalizeVersion(String(args.version));
    return this.#c.listPeers(scope, { protocol, version });
  }

  async send_message(args: { to: string; message: string; delivery?: "pull" | "push"; meta?: MessageMeta; await_reply?: boolean }): Promise<SendMessageResult> {
    this.#ready();
    const r: SendMessageResult = await this.#c.send(String(args.to), String(args.message), args.delivery, args.meta);
    const awaitReply = (args.await_reply as unknown) === true || (args.await_reply as unknown) === "true";
    if (!awaitReply) return r;
    try {
      r.watch = await this.watch_peer({ to: r.to_id ?? args.to });
    } catch (e) {
      // the data field keeps the 0.14.0 text ("Failed to watch: …"), without the code prefix of the thrown error
      r.watch = { error: (e instanceof Error ? e.message : String(e)).replace(/^[A-Z_]+: (?=Failed to )/, "") };
    }
    return r;
  }

  async send_ping(args: { to: string; subject?: string }): Promise<SendResult> {
    this.#ready();
    return this.#c.ping(String(args.to), args.subject === undefined ? undefined : String(args.subject));
  }

  async check_messages(): Promise<{ messages: InboundMessage[] }> {
    this.#ready();
    const messages = await this.#c.checkMessages();
    this.#taken();
    return { messages };
  }

  async get_protocol(args: { name: string; version?: string }): Promise<ProtocolDetail> {
    this.#ready();
    return this.#c.getProtocol(String(args.name), args.version === undefined ? undefined : String(args.version));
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
      if (!r.ok) throw new CodedError(`${REQUEST_FAILED}: Failed to watch: ${r.error ?? "unknown error"}`, REQUEST_FAILED);
      return { target_id: r.target_id, target_name: r.target_name };
    } catch (e) {
      if (isMissingRoute(e, WATCH_ROUTE)) throw new CodedError(`${BROKER_TOO_OLD}: ${unsupportedMessage(WATCH_ROUTE)}`, BROKER_TOO_OLD);
      if (e instanceof CodedError) throw e;
      throw new CodedError(`${REQUEST_FAILED}: Failed to watch: ${e instanceof Error ? e.message : String(e)}`, REQUEST_FAILED);
    }
  }

  async unwatch_peer(args: { to: string }): Promise<UnwatchResult> {
    this.#ready();
    try {
      const r = await this.#c.unwatchPeer(String(args.to));
      if (!r.ok) throw new CodedError(`${REQUEST_FAILED}: Failed to unwatch: ${r.error ?? "unknown error"}`, REQUEST_FAILED);
      return { removed: r.removed ?? 0 };
    } catch (e) {
      if (isMissingRoute(e, UNWATCH_ROUTE)) throw new CodedError(`${BROKER_TOO_OLD}: ${unsupportedMessage(UNWATCH_ROUTE)}`, BROKER_TOO_OLD);
      if (e instanceof CodedError) throw e;
      throw new CodedError(`${REQUEST_FAILED}: Failed to unwatch: ${e instanceof Error ? e.message : String(e)}`, REQUEST_FAILED);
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
  /** = a handler on message・push・ping・peer_down that does not call next() (design 5.16), in the same stack as on() */
  onMessage: MessengerClient["onMessage"] = (h) => {
    const w: MessageEventHandler = (e) => h(e);
    const names: MessageEventName[] = ["message", "push", "ping", "peer_down"];
    const offs = names.map((n) => this.on(n, w));
    return () => {
      for (const off of offs) off();
    };
  };
  streamState: MessengerClient["streamState"] = (...a) => this.#c.streamState(...a);
  streamError: MessengerClient["streamError"] = (...a) => this.#c.streamError(...a);
}
