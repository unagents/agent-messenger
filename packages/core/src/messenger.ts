import { CONFIRM_TOOL, NAME_TAKEN } from "@unagents/messenger-protocol";
import type { Envelope, MessageMeta, PeerScope, StreamError, StreamHandlers, StreamState, UnwatchResponse, WatchResponse } from "@unagents/messenger-protocol";
import { createBrokerClient } from "./broker.js";
import { createProtocolTools, type ProtocolTools } from "./protocol-toolset.js";
import { isBroker, startLocalBroker } from "./broker-start.js";
import type { BrokerInfo } from "./broker-info.js";
import type { BrokerClient } from "./broker.js";
import { DEFAULT_HTTP_PORT, INVALID_ARGUMENT, KEEPALIVE_TIMEOUT_MS, NOT_CONNECTED, PUSH_BODY_TOO_LONG, pushBodyError, REQUEST_FAILED, RESOLVE_RETRY_MS, SEND_UNCONFIRMED, sendAnswerError, sendUnconfirmedText, STREAM_TOUCH_MS } from "./constants.js";
import { isLocalHost, loadConfig } from "./config.js";
import type { ClientConfig, Env } from "./config.js";
import { createEventStream } from "./event-stream.js";
import { createInbox } from "./inbox.js";
import { postUnwatch, postWatch } from "./peer-watch.js";
import type { InboundMessage, MessageHandler, Notifier } from "./inbox.js";
import { ABORTED, brokerErrorText, CodedError, createPeerState, detectGitRoot, detectTty, postWithNameRetry, registerPeer } from "./peer.js";
import type { PeerState } from "./peer.js";
import {
  createProtocolState,
  getProtocol as getProtocolDef,
  listPeers as listPeersFiltered,
  parseMeta,
  planOutgoing,
  resendDefinitions,
  setProtocol as setProtocolDef,
  unsetProtocol as unsetProtocolDef,
  wireDecls,
} from "./protocols.js";
import type { PeerProtocolFilter, ProtocolDetail, ProtocolInfo, ProtocolPeer } from "./protocols.js";
import { brokerError, hinted } from "./protocol-error.js";
import { discoverBrokers, normalizeBrokerUrl, resolveBroker } from "./resolve.js";
import { readSavedBroker, writeSavedBroker } from "./saved-broker.js";
import type { Logger, ResolvedBroker } from "./resolve.js";
import { createToolRegistry } from "./tools/registry.js";
import type { ToolRegistry } from "./tools/types.js";
import { VERSION } from "./version.js";
import { toLoadedDefinition } from "./load.js";
import type { LoadedDefinition } from "./load.js";

/** connect() step 2 codes (design 5.2) */
export const BROKER_UNREACHABLE = "BROKER_UNREACHABLE";
export const BROKER_START_FAILED = "BROKER_START_FAILED";
export const BROKER_TOO_OLD = "BROKER_TOO_OLD";
export const PROTOCOL_LOAD_FAILED = "PROTOCOL_LOAD_FAILED";
/** connect() after close() (design 形95) */
export const CLOSED = "CLOSED";
/** A send / read method of AgentMessenger called before connect (design 5.2, 5.10). */
export { NOT_CONNECTED, SEND_UNCONFIRMED };

/**
 * Library API: connect one peer to the broker (resolution, heartbeat, re-resolution) and
 * talk to other peers. No stdio, no process.exit, no session socket (those belong to the
 * stdio host in `client.ts` / `hosts/stdio.ts`). Creating a client does no I/O.
 */

export interface MessengerClientOptions {
  /** Environment to read configuration from (default `process.env`). */
  env?: Env;
  /** Log sink (default: stderr, prefixed `[agent-messenger] `). */
  log?: Logger;
  /** Already loaded configuration (used by startClient). Default `loadConfig(env, log)`. */
  config?: ClientConfig;
  /** Initial peer name (default: config name, `AGENT_MESSENGER_NAME`). */
  name?: string;
  /** Initial peer summary (default empty). */
  summary?: string;
  /**
   * Several names in one process (design 形120 (1)): give each messenger of the process its own integer from 1 to
   * 400. Its registration is sent with the integer `pid` = `process.pid + instanceId × 10,000,000` (the real pid is
   * `pid % 10,000,000`), so the broker
   * (which replaces an earlier registration of the same pid and hostname) keeps all of them. Default: none, the
   * registration is sent with `process.pid` and a second messenger of the process replaces the first one's registration.
   */
  instanceId?: number;
  /** Broker URLs to try instead of the config file's `brokers` (second step of the resolution order). */
  brokers?: string[];
  /** Spawn a local broker when none is running (default false; startClient passes true). */
  autoStartBroker?: boolean;
  /**
   * What to do when a named broker (set_broker, `AGENT_MESSENGER_HOST`, `brokers`) does not answer: `strict` (default)
   * keeps to it; `preferred` goes on to discovery and the local broker (started only with autoStartBroker) when no
   * named broker answers. Wins over `AGENT_MESSENGER_BROKER_POLICY`. See `BrokerPolicy` (Issue #35).
   */
  brokerPolicy?: NonNullable<ClientConfig["brokerPolicy"]>;
  /**
   * Stdio host only (with autoStartBroker): a local broker named by `AGENT_MESSENGER_HOST` that does not answer is
   * started as before (design UC5). Without it the named broker is never started: BROKER_UNREACHABLE (形123 (5)).
   * Library users do not pass this.
   * @internal
   */
  startEnvLocalBroker?: boolean;
  /** Stdio host only. Library users do not pass this. */
  notifier?: Notifier;
  /**
   * Protocol tools on the notifier path (#52; the stdio host sets it, with `notifier`): a message that offers tools
   * puts them in the set (`protocolTools`) before its unread notice goes out, and the list / call exchanges are not
   * shown as messages. The host must show `protocolTools.list()` and send list_changed on `protocolTools.onChange`.
   */
  protocolToolsOnNotices?: boolean;
  /** Test seam: replaces the HTTP broker client (unit tests run the client against in-memory brokers). Not part of the public API. */
  brokerClient?: BrokerClient;
  /** Receiver hooks (design channel-push 5.3): `message` events and stream state changes, for the host. */
  streamHandlers?: Partial<StreamHandlers>;
  /**
   * The link state changed (design 5.2, 5.16 `state`). `failed`: the automatic re-registration got `NAME_TAKEN`
   * (design 7, form 72); the client stops (no retry). The stdio host exits 1; a library only gets told.
   */
  onState?: (event: LinkStateEvent) => void;
  /**
   * Internal (AgentMessenger): the startup steps of design 5.2 that the current stdio host does not take yet — step 3
   * (an old broker fails the start with BROKER_TOO_OLD) and step 5 (load and declare `protocols`, PROTOCOL_LOAD_FAILED).
   */
  startup?: { checkFeatures?: boolean; protocols?: { repo: string; version?: string; name?: string; ref?: string }[]; pin?: string | null; persist?: boolean };
  /** Test seam: shorter stream timings. Not part of the public API. */
  streamTiming?: { keepaliveTimeoutMs?: number; reconnectMinMs?: number; reconnectMaxMs?: number };
}

export interface SendResult {
  to_id: string;
  to_name: string;
  message_id: number;
  /** Set when the text was prefixed with a protocol version warning (design 6.4); the same line the tool reports. */
  warning?: string;
}

export interface MessengerClient {
  readonly peer: PeerState;
  /** For tool hosts (MCP SDK, toolkit). Context = { broker, peer, inbox }. */
  readonly registry: ToolRegistry;
  /** @internal (attach, form 114 (1)): called when the inbox first fetches from another broker (ids are per broker). */
  onBrokerSwitch(fn: () => void): () => void;
  /** @internal (attach, form 114 (2)): called after the inbox acknowledged a message the handlers took. */
  onAcked(fn: (id: number) => void): () => void;
  /** `signal` stops a NAME_PENDING wait (ABORTED), like close() does (design 5.2, form 73). */
  connect(options?: { signal?: AbortSignal }): Promise<void>;
  /** `error` (@internal, attach's give up, form 124 (1)): the error of the `closed` state event. */
  /** `handover`: skip /unregister so that a successor registering the same name takes over the id and the unread. */
  close(error?: CodedError, opts?: { handover?: boolean }): Promise<void>;
  /** `meta` tags the message with a protocol (both fields required, else INVALID_META). */
  send(to: string, text: string, delivery?: "pull" | "push", meta?: MessageMeta): Promise<SendResult>;
  ping(to: string, subject?: string): Promise<SendResult>;
  listPeers(scope?: PeerScope, filter?: PeerProtocolFilter): Promise<ProtocolPeer[]>;
  /** Serve the protocol of a repo (GitHub / Gitea / local path): read, check and register its definition. */
  /** `name` (@internal AgentMessenger): the entry of the repo's `.protocol/protocol.json` (index) to load (決25). */
  setProtocol(repo: string, version?: string, name?: string, ref?: string): Promise<ProtocolInfo>;
  /** Stop serving `name`, or every protocol when omitted. */
  unsetProtocol(name?: string): Promise<void>;
  /** @internal AgentMessenger: the definitions the last connect loaded (step 5), in order. */
  startupProtocols(): LoadedDefinition[];
  /** @internal AgentMessenger: like unsetProtocol, resolving with the number removed. */
  unsetProtocolCount(name?: string): Promise<number>;
  /** The definition the broker holds for `name` (latest version when omitted). */
  getProtocol(name: string, version?: string): Promise<ProtocolDetail>;
  /** The broker in use, where it came from, the saved one and the brokers discovery finds right now. */
  getBroker(): Promise<BrokerInfo>;
  /**
   * Switch to the broker at `url` for this session (pinned; wins over `AGENT_MESSENGER_HOST`), keeping name, summary
   * and protocol declarations. Without `url` the pin is dropped and the broker is resolved again.
   * `persist` saves the choice in `client.json` (without `url`: removes the saved one).
   */
  setBroker(url?: string, opts?: { persist?: boolean }): Promise<BrokerInfo>;
  setName(name: string): Promise<void>;
  setSummary(summary: string): Promise<void>;
  checkMessages(): Promise<InboundMessage[]>;
  onMessage(handler: MessageHandler): () => void;
  /** State of the `/events` receiver and its last error (`BROKER_TOO_OLD` in `old_broker`). */
  streamState(): { state: StreamState; error: StreamError | null };
  /** An Error `<CODE>: <message>` for tools to return while the broker is too old; `null` otherwise. */
  streamError(): Error | null;
  /** @internal AgentMessenger.state(): the link state and its error (design 5.2). */
  linkState(): LinkStateEvent;
  /** @internal AgentMessenger.watch_peer / unwatch_peer: the broker's answer as is (a missing route throws). */
  watchPeer(to: string): Promise<WatchResponse>;
  unwatchPeer(to: string): Promise<UnwatchResponse>;
  /** @internal AgentMessenger.redeliverKept: hand the messages left unread by the events to them again (form 106). */
  redeliverKept(): Promise<void>;
  /** @internal protocol tools (#52): hand one kept message to the events again (its tools are in the set now). */
  redeliverOne(id: number): Promise<void>;
  /** @internal AgentMessenger (#52): its routing takes in the list / call exchanges, so the subject is asked at the protocol notice. */
  routeProtocolNotices(): void;
  /** @internal protocol tools (#52): the sets of this client and the tools it serves. */
  protocolTools: ProtocolTools;
  /** @internal protocol tools (#52): one pull message with an envelope, sent as it is. */
  sendEnvelope(to: string, text: string, envelope: Envelope): Promise<SendResult>;
}

/** The link as the host sees it (design 5.2). `failed`: the automatic re-registration lost the name (形72). */
export type LinkState = "idle" | "starting" | "connected" | "reconnecting" | "old_broker" | "failed" | "closed";
export interface LinkStateEvent {
  state: LinkState;
  error: CodedError | null;
}

function abortedError(): CodedError {
  return new CodedError(`${ABORTED}: connect stopped`, ABORTED);
}

/** `p`, or ABORTED as soon as `signal` aborts (the work behind `p` is left to finish on its own; design 形94). */
function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortedError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortedError());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      }
    );
  });
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function ensureBroker(
  cfg: ClientConfig,
  env: Env,
  broker: BrokerClient,
  resolved: ResolvedBroker,
  log: Logger,
  autoStart: boolean,
  signal?: AbortSignal,
  named = false
) {
  // only a broker health counts; a JSON 200 from another program is not "already running" (Issue #34)
  if (isBroker(await broker.health())) {
    log("Broker already running");
    return;
  }
  if (!resolved.isLocal) {
    throw new CodedError(
      `${BROKER_UNREACHABLE}: Remote broker at ${broker.getUrl()} is not reachable. Start it on the broker host: agent-messenger broker`,
      BROKER_UNREACHABLE
    );
  }
  if (!autoStart) {
    throw new CodedError(`${BROKER_UNREACHABLE}: Local broker at ${broker.getUrl()} is not reachable (autoStartBroker is off)`, BROKER_UNREACHABLE);
  }
  // a local broker named by AGENT_MESSENGER_HOST or set_broker before connect is never started, like options.brokers (design 形123 (5)(9))
  if (named) {
    throw new CodedError(`${BROKER_UNREACHABLE}: Named broker at ${broker.getUrl()} is not reachable (a named broker is not started locally)`, BROKER_UNREACHABLE);
  }
  // a stopped connect never starts the local broker (design 形98 (1))
  if (signal?.aborted) throw abortedError();
  // one start per host and port, shared by every session (Issue #34): lock, health re-checks, bounded waits
  await startLocalBroker({ url: broker.getUrl(), brokerCmd: cfg.brokerCmd, stateDir: cfg.stateDir, env, health: () => broker.health(), log, signal, aborted: abortedError });
}

export function createMessengerClient(options: MessengerClientOptions = {}): MessengerClient {
  const env: Env = options.env ?? (process.env as Env);
  const log: Logger = options.log ?? ((msg: string) => console.error(`[agent-messenger] ${msg}`));
  const cfg0: ClientConfig = options.config ?? loadConfig(env, options.log); // 形97 (5): the caller's log, else stderr
  // options.brokerPolicy wins over AGENT_MESSENGER_BROKER_POLICY; anything but "preferred" is strict (Issue #35)
  const cfg: ClientConfig =
    options.brokerPolicy === undefined ? cfg0 : { ...cfg0, brokerPolicy: options.brokerPolicy === "preferred" ? "preferred" : "strict" };
  const autoStart = options.autoStartBroker === true;
  /** a broker named by AGENT_MESSENGER_HOST is named like options.brokers, except for the stdio host (UC5) */
  const envNamed = options.startEnvLocalBroker !== true;
  const notifier = options.notifier;
  const broker = options.brokerClient ?? createBrokerClient(cfg.token);
  const peer = createPeerState({ name: options.name ?? cfg.name, summary: options.summary, instanceId: options.instanceId });
  const protocols = createProtocolState();
  /** protocol tools on the notifier path (#52): only a host that shows the set asks for it */
  const toolsOnNotices = options.protocolToolsOnNotices === true && notifier !== undefined;
  /**
   * Ask the subject at the protocol notice (#52) only where the answer is taken in: the notifier path above, or
   * AgentMessenger's routing (`routeProtocolNotices`). Elsewhere (the web host) the list_result would be shown as a message.
   */
  let prepareAtNotice = toolsOnNotices;
  const inbox = createInbox({ broker, peer, log, notifier, protocols, ...(toolsOnNotices ? { intercept: interceptProtocol } : {}) });
  /**
   * Notifier path (#52): a part of a list / call exchange is done here; a message that offers tools is held until
   * the subject's definitions are in the set (or the wait gave up), then its notice goes out.
   */
  function interceptProtocol(entry: InboundMessage): "consumed" | "hold" | undefined {
    if (protocolTools.handleInbound(entry)) return "consumed";
    const env = entry.envelope;
    if (!env || env.kind !== "event" || !Array.isArray(env.tools) || env.tools.length === 0) return undefined;
    const offer = { protocol: env.protocol, ...(env.version !== undefined ? { version: env.version } : {}), subject: entry.from_id, tools: env.tools };
    // not awaited: the subject's list_result is a message behind this one
    void protocolTools
      .ensure(offer)
      .then(
        (r) => {
          if (r.missing.length > 0) log(`protocol tools: message #${entry.id} (${env.protocol}): not in the set: ${r.missing.join(", ")} (${r.reason ?? "unknown"})`);
          return r.names;
        },
        (e): string[] => {
          // no tool in the set: the usual unread notice (never left held)
          log(`protocol tools: message #${entry.id} (${env.protocol}): ${errorMessage(e)}`);
          return [];
        }
      )
      .then((names) => inbox.release(entry, names))
      .catch((e) => log(`protocol tools: message #${entry.id}: release failed: ${errorMessage(e)}`));
    return "hold";
  }
  const registry = createToolRegistry({
    broker,
    peer,
    inbox,
    protocols,
    connection: { get: () => getBroker(), set: (url, persist) => setBroker(url, { persist: persist === true }) },
    names: { setName: (name) => client.setName(name), setSummary: (summary) => client.setSummary(summary) },
  });
  const protocolEnv = { broker, peer, protocols };

  let connectPromise: Promise<void> | null = null;
  let closePromise: Promise<void> | null = null;
  let closed = false;
  /** set when the automatic re-registration got NAME_TAKEN: the client stopped */
  let failed: CodedError | null = null;
  /** aborted by close(): stops a NAME_PENDING wait (design 7, form 47) */
  const closeAbort = new AbortController();
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** `set_broker(url)` pin: first in the resolution order until `set_broker()` or the grace period after a failure ends it. */
  let pin: string | null = null;
  /** The pin came from set_broker before connect: it names the broker and is never dropped by a failure (design 形123 (3)). */
  let pinNamed = false;
  /** how the current broker was found */
  let current: ResolvedBroker | null = null;
  /** the link state (design 5.2); every change goes to options.onState */
  let link: LinkStateEvent = { state: "idle", error: null };
  function setLink(state: LinkState, error: CodedError | null = null) {
    if (link.state === state && link.error?.code === error?.code && link.error?.message === error?.message) return;
    link = { state, error };
    log(`state: ${state}${error ? ` (${error.message.startsWith(`${error.code}: `) ? error.message : `${error.code}: ${error.message}`})` : ""}`);
    if (options.onState) {
      try {
        options.onState({ state, error });
      } catch (err) {
        log(`onState failed: ${errorMessage(err)}`);
      }
    }
  }
  function linkErr(e: StreamError | null): CodedError | null {
    return e ? new CodedError(`${e.code}: ${e.message}`, e.code) : null;
  }
  /** bumped by each broker resolution; an older one (a stopped connect) does not set the URL (design 形98 (2)) */
  let resolveGen = 0;
  /** the signal of the connect in progress (null when none): a re-resolve during the start stops with it (形100 (3)) */
  let startSig: AbortSignal | null = null;
  /** aborts startSig when the start fails for any reason (形105 (1)) */
  let startFail: AbortController | null = null;
  /** settles with the error of the start in progress when it fails: a setName it stopped ends with that code (形111) */
  let startFailed: Promise<unknown> | null = null;

  // --- Link health + re-resolve ---
  //
  // A failed poll / heartbeat starts a grace period in which the previous URL keeps being retried (the
  // poll loop does that every second), so a flapping broker does not push the session into a local
  // fallback. When the grace is over the full resolution (env → config → discovery → local) runs again.
  // A heartbeat the broker rejects (it forgot us) re-runs the resolution at once.
  let failSince: number | null = null;
  let lastResolveAttempt = 0;
  let resolving = false;
  /** the re-resolution in progress (close() waits for it) */
  let inflightReresolve: Promise<void> | null = null;
  let streamRestartPending = false;
  /** the stream was closed by bye(replaced): reconnect after the next registration check (design 形80) */
  let streamReplaced = false;
  /** a fetch was skipped while resolving: run it when the resolution is over */
  let fetchPending = false;
  /** registration generation: +1 on every successful /register; a failure seen under an older one is already handled */
  let regGen = 0;
  /** the generation of the id the stream connected with */
  let streamGen = 0;

  const handlers = options.streamHandlers ?? {};
  /** protocol tools (#52): the sets of this client and the tools it serves. Requests go out as pull messages with an envelope. */
  const protocolTools: ProtocolTools = createProtocolTools({
    send: async (to, text, envelope) => {
      const r = (await sendMode(to, text, "pull", undefined, envelope)) as unknown as { to_id?: unknown } | undefined;
      return r && typeof r.to_id === "string" ? { to_id: r.to_id } : undefined;
    },
    log,
    // a protocol tool never takes the name of a built-in tool (the registry's, or the channel confirm)
    reserved: (name) => name === CONFIRM_TOOL || registry.list().some((t) => t.name === name),
  });
  /** startup step 6: watches the stream state until the first hello */
  let startWatch: ((s: StreamState, e?: StreamError) => void) | null = null;
  const stream = createEventStream({
    getUrl: () => broker.getUrl(),
    getOwner: () => ({ pid: peer.pid ?? process.pid, hostname: peer.hostname }),
    getPeerId: () => {
      streamGen = regGen;
      return peer.id;
    },
    token: cfg.token,
    log,
    health: () => broker.health(),
    onHello: () => fetchMessages(), // what arrived while disconnected
    onMessage: async (ev) => {
      if (handlers.onEvent) {
        try {
          handlers.onEvent(ev);
        } catch (e) {
          log(`onEvent failed: ${errorMessage(e)}`);
        }
      }
      // a protocol notice (#52): the tools are arranged with the subject at the notice, before the message is fetched.
      // Not awaited: the subject's answer (list_result) comes as a notice on this same stream
      if (ev.protocol && prepareAtNotice) {
        const p = ev.protocol;
        void protocolTools
          .prepare({ protocol: p.name, ...(p.version !== undefined ? { version: p.version } : {}), subject: p.subject_id })
          .catch((e) => log(`protocol tools: prepare failed: ${errorMessage(e)}`));
      }
      await fetchMessages();
    },
    onState: (s, e) => {
      // 0.14.3: no stream open = the broker hears nothing from us but the 15 s heartbeat: touch it every second
      if (s === "streaming") {
        streamedOnce = true;
        stopTouch();
      } else if (s === "backoff" && e?.code === "UNAUTHORIZED") stopTouch();
      else if (streamedOnce) startTouch();
      // the stream is the link now: a lost stream starts the grace period, a hello ends it
      if (s === "backoff" && e?.code === "STREAM_LOST") noteFailure();
      else if (s === "streaming") noteOk();
      if (startWatch) startWatch(s, e);
      // after the start: streaming → connected, old_broker → old_broker, the rest → reconnecting (design 5.2)
      if (link.state === "connected" || link.state === "reconnecting" || link.state === "old_broker") {
        const err = linkErr(e ?? null);
        setLink(s === "streaming" ? "connected" : s === "old_broker" ? "old_broker" : "reconnecting", s === "streaming" ? null : err);
      }
      if (handlers.onStreamState) handlers.onStreamState(s, e);
    },
    onUnknownPeer: () => reresolveFor(streamGen, "events: unknown peer"),
    onReplaced: () => {
      streamReplaced = true;
    },
    beforeConnect: () => recoverLoop(),
    ...options.streamTiming,
  });

  /** A heartbeat while the stream is down (answer ignored: the regular heartbeat acts on a rejection). */
  let touchTimer: ReturnType<typeof setTimeout> | null = null;
  /** the first hello came: from then on a stream that is not open is a re-opening, not the start (the start's wait is bounded by connect) */
  let streamedOnce = false;
  let touching = false;
  function touch() {
    if (touching || closed || failed || resolving || streamReplaced || !peer.id) return;
    touching = true;
    broker
      .post("/heartbeat", { id: peer.id, pid: peer.pid ?? process.pid, hostname: peer.hostname })
      .catch(() => {})
      .finally(() => {
        touching = false;
      });
  }
  // a chain of timeouts, not an interval (the stream replaced the poll: the heartbeat is the only interval)
  function touchTick() {
    if (!touchTimer) return;
    touchTimer = setTimeout(touchTick, STREAM_TOUCH_MS);
    touch();
  }
  function startTouch() {
    if (touchTimer || closed || failed || !peer.id) return;
    touchTimer = setTimeout(touchTick, STREAM_TOUCH_MS);
    touch();
  }
  function stopTouch() {
    if (touchTimer) clearTimeout(touchTimer);
    touchTimer = null;
  }

  function noteFailure() {
    if (failSince !== null) return;
    failSince = Date.now();
    log(`Broker ${broker.getUrl()} unreachable — retrying it for ${cfg.graceMs} ms before re-resolving`);
  }

  function noteOk() {
    if (failSince === null) return;
    failSince = null;
    log(`Broker ${broker.getUrl()} reachable again`);
  }

  /** `sig`: the start's signal when the re-resolve was asked for (a queued one keeps it; 形108 (1)) */
  async function doReresolve(reason: string, sig: AbortSignal | null) {
    resolving = true;
    lastResolveAttempt = Date.now();
    try {
      const prev = broker.getUrl();
      const prevId = peer.id;
      log(`Re-resolving broker (${reason})`);
      const g = ++resolveGen;
      // an older resolution (a newer one or set_broker() began) or a stopped start: leave at once, no register (形100)
      const stale = () => g !== resolveGen || (sig !== null && sig.aborted);
      const r = await resolveBroker(cfg, broker, log, options.brokers, pin, () => !stale());
      if (stale()) return;
      current = r;
      // close() stops it too, also after the start is over (the start's signal no longer follows close() then)
      const stop = sig === null ? closeAbort.signal : AbortSignal.any([sig, closeAbort.signal]);
      await ensureBroker(cfg, env, broker, r, log, autoStart, stop, (r.kind === "set_broker" && pinNamed) || (r.kind === "env" && envNamed));
      if (closed) return; // close() won the race: never re-register after it
      if (stale()) return;
      // register into a copy: the id is taken over only while this resolution is still current (形108 (2))
      const reg = { ...peer, id: null as string | null };
      // "Registered as peer" only for a registration taken over below (a taken-back one is not the session's)
      const regLog = (m: string) => {
        if (!m.startsWith("Registered as peer ")) log(m);
      };
      await registerPeer(broker, reg, regLog, wireDecls(protocols), undefined, stop);
      if (closed || stale()) {
        // stopped (a failed / stopped start, close(), or a newer resolution) while /register was answered: take this
        // registration back. The id the session holds now (the start's own, which undoStart takes back, or a newer
        // resolution's) is left alone (形108 (2)(3))
        if (reg.id && reg.id !== peer.id) await broker.post("/unregister", { id: reg.id }).catch(() => {});
        return;
      }
      peer.id = reg.id;
      regGen = regGen + 1;
      log(`Registered as peer ${peer.id}`);
      // a re-registered peer starts without bodies at the broker: send every definition again (design 5.5)
      await resendDefinitions(protocolEnv, log);
      log(`broker=${broker.getUrl()} (${r.isLocal ? "local" : "remote"}, via ${r.source})${prev === broker.getUrl() ? "" : ` — was ${prev}`}`);
      failSince = null;
      // a new broker, a new id (the stream still holds the old one) or a stream closed by bye(replaced): reconnect
      if (prev !== broker.getUrl() || prevId !== peer.id || streamReplaced) streamRestartPending = true;
    } catch (e) {
      if (sig !== null && sig.aborted) return; // a stopped start's re-resolve: any error, not a failure (形100 (3)・形105 (2))
      if (e instanceof CodedError && e.code === NAME_TAKEN && !closed) {
        // the name is someone else's now: stop here, no retry (agent-messenger does not act on its own)
        failWith(e);
        return;
      }
      log(`Re-resolve failed: ${errorMessage(e)}`);
      noteFailure(); // keeps the recover loop retrying
    } finally {
      resolving = false;
    }
  }

  /** Stop after a re-registration that lost the name: no heartbeat, no stream, the host is told once. */
  function failWith(e: CodedError) {
    if (failed) return;
    failed = e;
    log(`Re-registration failed, stopped: ${e.message}`);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    stopTouch();
    stream.stop();
    if (!closed) setLink("failed", e);
  }

  /** setName and the automatic re-registration run one at a time (both may change peer.id). */
  let nameChain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = nameChain.then(fn, fn);
    nameChain = p.catch(() => {});
    return p;
  }

  /**
   * `seen`: the registration generation the failure was seen under. The job runs in turn with setName (形74); when its
   * turn comes it checks again (形92): a registration that finished meanwhile (setName took a name over) makes it stale,
   * and so does a bye(replaced) check whose mark setName already cleared.
   */
  async function reresolve(reason: string, seen: number = regGen, replacedCheck = false) {
    if (resolving || closed || failed) return;
    const sig = startSig; // asked for inside the start: it stops with the start, also while it waits in turn
    const p = serial(() => {
      if (closed || failed || (sig !== null && sig.aborted)) return Promise.resolve();
      if (seen !== regGen || (replacedCheck && !streamReplaced)) {
        log(`Re-resolve skipped (${reason}): already registered again`);
        return Promise.resolve();
      }
      return doReresolve(reason, sig);
    });
    inflightReresolve = p;
    try {
      await p;
    } finally {
      if (inflightReresolve === p) inflightReresolve = null;
      restartStreamIfPending();
      if (fetchPending) void fetchMessages();
    }
  }

  /**
   * A failure that says the broker forgot us, seen while registration generation `seen` was current. When a
   * re-registration has finished since then, it is already handled: do nothing. When one is running, wait for it.
   */
  async function reresolveFor(seen: number, reason: string, replacedCheck = false) {
    if (seen !== regGen) {
      log(`Re-resolve skipped (${reason}): already registered again`);
      return;
    }
    if (inflightReresolve !== null) {
      await inflightReresolve;
      return;
    }
    await reresolve(reason, seen, replacedCheck);
  }

  /** The broker changed (fallback → real, set_broker): connect the stream to the new one. */
  function restartStreamIfPending() {
    if (!streamRestartPending || closed || failed) return;
    streamRestartPending = false;
    streamReplaced = false;
    stream.restart();
  }

  /** Fetch bodies through /poll-messages + ack (the existing path) after `hello` / a `message` event. */
  async function fetchMessages() {
    if (closed) return;
    if (resolving) {
      // a `message` event / hello during a re-resolution: fetch once it is over (the broker counts it delivered already)
      fetchPending = true;
      return;
    }
    fetchPending = false;
    try {
      await inbox.poll(true);
      noteOk();
    } catch (e) {
      log(`Poll error: ${errorMessage(e)}`);
      noteFailure();
    }
  }

  /** Runs before every stream (re)connect: re-resolve after the grace period, or at once on an old broker. */
  async function recoverLoop() {
    if (resolving || closed || failed) return;
    const now = Date.now();
    const graceOver = failSince !== null && now - failSince >= cfg.graceMs;
    if (stream.state() === "old_broker" && !graceOver) {
      if (now - lastResolveAttempt < RESOLVE_RETRY_MS) return;
      await reresolve("broker too old (no /events)");
      return;
    }
    if (!graceOver || now - lastResolveAttempt < RESOLVE_RETRY_MS) return;
    if (pin !== null && !pinNamed) {
      // the grace period was spent retrying the pinned broker: give the pin up, resolve from the top (it does not come back by itself)
      log(`Pinned broker ${pin} unreachable for ${cfg.graceMs} ms — pin dropped, resolving again`);
      pin = null;
    }
    // a pin from set_broker before connect stays: reresolve keeps the same URL and retries it (design 形123 (3))
    await reresolve("connection failure");
  }

  async function heartbeat() {
    if (resolving || closed || failed) return;
    const seen = regGen;
    if (streamReplaced) {
      // bye(replaced): the id may now be another process's (name inherited; its heartbeat would still succeed), so
      // check by registering again: a new id → the stream reconnects with it; NAME_TAKEN → failed (design 形80・形72).
      // A broker that does not answer: the usual path of a lost link (grace, then the full resolution; 形93), so no
      // resolution or local broker start happens before the grace is over
      if (!(await broker.health())) {
        noteFailure();
        await recoverLoop();
        return;
      }
      if (closed || failed) return;
      await reresolveFor(seen, "events: bye(replaced)", true);
      return;
    }
    try {
      const decls = wireDecls(protocols);
      const r = await broker.post("/heartbeat", { id: peer.id as string, pid: peer.pid ?? process.pid, hostname: peer.hostname, ...(decls === undefined ? {} : { protocols: decls }) });
      if (r && r.ok === false) {
        log(`Heartbeat rejected (${r.error}) — re-registering`);
        await reresolveFor(seen, "heartbeat rejected");
      } else {
        noteOk();
        // the broker lacks the body of some declarations (restart, GC): send them again (design 5.5)
        if (r && r.ok && Array.isArray(r.resend) && r.resend.length > 0) await resendDefinitions(protocolEnv, log, r.resend);
      }
    } catch {
      // broker down: start the grace period; each heartbeat tick checks whether it is over (the stream may sit in a
      // long backoff, so the grace must not wait for its next reconnect)
      noteFailure();
      await recoverLoop();
    }
  }

  /** closeAbort, plus the caller's connect signal when given; `dispose` removes the listeners once connect is over */
  function connectSignal(signal?: AbortSignal): { signal: AbortSignal; dispose: () => void } {
    if (!signal) return { signal: closeAbort.signal, dispose: () => {} };
    const ac = new AbortController();
    const stop = () => ac.abort();
    if (signal.aborted || closeAbort.signal.aborted) {
      ac.abort();
      return { signal: ac.signal, dispose: () => {} };
    }
    signal.addEventListener("abort", stop, { once: true });
    closeAbort.signal.addEventListener("abort", stop, { once: true });
    return {
      signal: ac.signal,
      dispose: () => {
        signal.removeEventListener("abort", stop);
        closeAbort.signal.removeEventListener("abort", stop);
      },
    };
  }

  /** The definitions step 5 of the last connect loaded (read by AgentMessenger.protocols(); not reloaded). */
  let startupLoaded: LoadedDefinition[] = [];

  /** Step 5 (design 5.2): load and declare the noted protocols in order; on a failure undo the start and throw. */
  async function loadStartupProtocols(list: { repo: string; version?: string; name?: string; ref?: string }[], sig: AbortSignal): Promise<void> {
    startupLoaded = [];
    for (const p of list) {
      if (closed) return;
      // a load in progress is waited out (cutting it loose would leave a declaration behind): check between loads
      if (sig.aborted) {
        startupLoaded = [];
        await undoStart();
        throw abortedError();
      }
      try {
        const info = await setProtocolDef(protocolEnv, p.repo, p.version, p.name, p.ref);
        const d = protocolEnv.protocols.declared.find((x) => x.decl.name === info.name);
        if (d) startupLoaded.push(toLoadedDefinition(info.name, info.version, d.definition));
      } catch (e) {
        startupLoaded = [];
        await undoStart();
        const err = new CodedError(`${PROTOCOL_LOAD_FAILED}: ${p.repo}: ${errorMessage(e)}`, PROTOCOL_LOAD_FAILED);
        (err as Error & { cause?: unknown }).cause = e;
        throw err;
      }
    }
  }

  /** Undo a start that failed after the registration: take back the declarations and the registration (best effort). */
  async function undoStart(): Promise<void> {
    // the start has failed: stop its re-resolve before the undo, so a late /register cannot slip past it (形105 (1))
    startFail?.abort();
    stopTouch();
    if (!peer.id) return;
    if (protocols.declared.length > 0) await unsetProtocolDef(protocolEnv).catch(() => {});
    await broker.post("/unregister", { id: peer.id }).catch(() => {});
    peer.id = null;
  }

  async function doConnect(signal?: AbortSignal): Promise<void> {
    // the caller's signal (and close()) stop every step of the start at once with ABORTED (design 形94); the
    // listeners go when connect is over
    const cs = connectSignal(signal);
    // a start that fails for any reason (not only its signal) stops the re-resolve it began too (形105 (1))
    const sf = new AbortController();
    startFail = sf;
    let noteFail: (e: unknown) => void = () => {};
    const sfErr = new Promise<unknown>((r) => (noteFail = r));
    startFailed = sfErr;
    const ss0 = AbortSignal.any([cs.signal, sf.signal]);
    startSig = ss0;
    setLink("starting");
    try {
      await startSteps(cs.signal);
      if (closed) throw abortedError(); // close() came during the start: connect ends with ABORTED (spec core-connection scenario 21)
      // a hello already ended the start; old_broker after it is the stream's own change
      const ss = stream.state();
      setLink(ss === "old_broker" ? "old_broker" : ss === "backoff" ? "reconnecting" : "connected", ss === "old_broker" || ss === "backoff" ? linkErr(stream.error()) : null);
    } catch (e) {
      noteFail(e);
      sf.abort();
      // a failed start leaves the link idle (connect may be called again), with the error
      if (!closed) setLink("idle", e instanceof CodedError ? e : new CodedError(`UNKNOWN: ${errorMessage(e)}`, "UNKNOWN"));
      throw e;
    } finally {
      cs.dispose();
      if (startSig === ss0) startSig = null;
      if (startFail === sf) startFail = null;
      if (startFailed === sfErr) startFailed = null;
    }
  }

  async function startSteps(sig: AbortSignal): Promise<void> {
    // a pin noted before connect (AgentMessenger set_broker) becomes the session pin, like set_broker after connect
    // "host:port" is normalized to http://host:port like set_broker after connect (design 形123 (6))
    // every connect takes the pin again from the value noted before it: a set_broker after a failed connect counts
    // (design 形123 (8))
    if (options.startup) {
      pin = options.startup.pin ? normalizeBrokerUrl(options.startup.pin, DEFAULT_HTTP_PORT) : null;
      pinNamed = pin !== null;
    }
    const g = ++resolveGen;
    const resolved = await abortable(resolveBroker(cfg, broker, log, options.brokers, pin, () => g === resolveGen && !sig.aborted), sig);
    current = resolved;
    await abortable(ensureBroker(cfg, env, broker, resolved, log, autoStart, sig, (resolved.kind === "set_broker" && pinNamed) || (resolved.kind === "env" && envNamed)), sig);
    if (options.startup?.checkFeatures) {
      const h = await abortable(broker.health(), sig);
      if (!h) throw new CodedError(`${BROKER_UNREACHABLE}: Broker at ${broker.getUrl()} is not reachable`, BROKER_UNREACHABLE);
      if (!(h.features ?? []).includes("events")) {
        throw new CodedError(`${BROKER_TOO_OLD}: broker at ${broker.getUrl()} does not serve /events (upgrade it)`, BROKER_TOO_OLD);
      }
    }

    peer.gitRoot = detectGitRoot(peer.cwd);
    peer.tty = detectTty();
    log(`v${VERSION} host=${peer.hostname} broker=${broker.getUrl()} (${resolved.isLocal ? "local" : "remote"}, via ${resolved.source})`);
    log(`cwd=${peer.cwd} git_root=${peer.gitRoot ?? "(none)"} tty=${peer.tty ?? "(unknown)"} name=${peer.name || "(unset)"}`);

    await registerPeer(broker, peer, log, wireDecls(protocols), undefined, sig);
    regGen = regGen + 1;
    if (closed) return; // close() won the race: it unregisters, no timers
    if (sig.aborted) {
      await undoStart();
      throw abortedError();
    }
    if (options.startup?.protocols?.length) {
      await loadStartupProtocols(options.startup.protocols, sig);
      if (closed) return;
      if (sig.aborted) {
        await undoStart();
        throw abortedError();
      }
    }

    // Messages arrive on the /events stream (no polling timer). The heartbeat stays: a safety net for a silent
    // disconnect; if the broker no longer knows us (restart, stale cleanup), re-register.
    if (options.startup) {
      // step 6 (design 5.2, 形96 (3)): wait for hello, at most the keepalive timeout; undo the start on a failure
      const w = waitHello();
      stream.start();
      try {
        await abortable(w.promise, sig);
      } catch (e) {
        w.cancel();
        if (closed) return;
        stream.stop();
        await undoStart();
        throw e;
      }
      if (closed) return;
      if (options.startup.persist) {
        // set_broker({ persist: true }) before connect: saved once connect is over (形96 (2))
        const pinned = options.startup.pin;
        try {
          writeSavedBroker(cfg, pinned ? normalizeBrokerUrl(pinned, DEFAULT_HTTP_PORT) : null);
        } catch (e) {
          log(`Could not save the broker: ${errorMessage(e)}`);
        }
      }
    } else {
      stream.start();
    }
    heartbeatTimer = setInterval(heartbeat, cfg.heartbeatIntervalMs);
  }

  /** Step 6: the first hello, or BROKER_TOO_OLD / UNAUTHORIZED from the stream, or STREAM_LOST after the timeout. */
  function waitHello(): { promise: Promise<void>; cancel: () => void } {
    const ms = options.streamTiming?.keepaliveTimeoutMs ?? KEEPALIVE_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      startWatch = null;
    };
    const promise = new Promise<void>((resolve, reject) => {
      const fail = (code: string, msg: string) => {
        cancel();
        reject(new CodedError(`${code}: ${msg}`, code));
      };
      timer = setTimeout(() => fail("STREAM_LOST", `no hello from /events within ${ms} ms`), ms);
      startWatch = (s, e) => {
        if (s === "streaming") {
          cancel();
          resolve();
        } else if (s === "old_broker") fail(BROKER_TOO_OLD, e?.message ?? "broker does not serve /events");
        else if (s === "backoff" && e?.code === "UNAUTHORIZED") fail("UNAUTHORIZED", e.message);
      };
    });
    return { promise, cancel };
  }

  function connect(opts?: { signal?: AbortSignal }): Promise<void> {
    // a closed client stays closed (design 形95), also when close() came before any connect()
    if (closed) return Promise.reject(new CodedError(`${CLOSED}: client closed`, CLOSED));
    if (connectPromise) return connectPromise;
    const p = doConnect(opts?.signal);
    connectPromise = p;
    p.catch(() => {
      if (connectPromise === p) connectPromise = null;
    });
    return p;
  }

  async function doClose(cp: Promise<void>, error?: CodedError, handover = false): Promise<void> {
    closed = true;
    stopTouch();
    setLink("closed", error ?? null);
    closeAbort.abort();
    inbox.stop();
    try {
      await cp;
    } catch {
      // connect failed; nothing was started
    }
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    // a re-resolution already in progress must finish (it will not register) before we unregister
    if (inflightReresolve) await inflightReresolve.catch(() => {});
    // take back the protocol declarations first (design 5.2: unset-protocol → unregister → close /events)
    if (peer.id && options.startup && protocols.declared.length > 0) {
      await unsetProtocolDef(protocolEnv).catch(() => {});
    }
    // unregister → wait for the answer → close /events, so watchers see reason "unregistered"
    // handover: the registration stays (name, id, unread), so a successor that registers the same name takes it over
    if (peer.id && handover) log("Closed without unregister (handover)");
    if (peer.id && !handover) {
      try {
        await broker.post("/unregister", { id: peer.id });
        log("Unregistered from broker");
      } catch {
        // best effort
      }
    }
    stream.stop();
  }

  function close(error?: CodedError, opts?: { handover?: boolean }): Promise<void> {
    if (closePromise) return closePromise;
    if (!connectPromise) {
      closed = true; // connect() after this rejects with CLOSED (形95)
      setLink("closed", error ?? null);
      closeAbort.abort();
      inbox.stop();
      return Promise.resolve();
    }
    closePromise = doClose(connectPromise, error, opts?.handover === true);
    return closePromise;
  }

  function requireRegistered(): string {
    if (!peer.id) throw new CodedError(`${NOT_CONNECTED}: not registered with the broker yet`, NOT_CONNECTED);
    return peer.id;
  }

  async function sendMode(to: string, text: string, mode: "pull" | "push" | "ping", meta?: MessageMeta, envelope?: Envelope): Promise<SendResult> {
    // a closed client sends nothing: the id is still known here after the unregister (Issue #36)
    if (closed) throw hinted(CLOSED, "client closed");
    const id = requireRegistered();
    if (mode === "ping" && typeof text !== "string") throw hinted(INVALID_ARGUMENT, `ping subject must be a string (got ${typeof text})`);
    // a message with an envelope goes out as it is (no protocol tag added, #52)
    const plan = mode === "ping" || envelope !== undefined ? { text, meta, warning: undefined } : planOutgoing(protocols, to, text, meta);
    // refuse a too-long push before sending, so an old broker without the check never gets it
    const tooLong = pushBodyError(mode, plan.text);
    if (tooLong !== undefined) throw Object.assign(new Error(`Failed to send: ${tooLong}`), { code: PUSH_BODY_TOO_LONG });
    const r = await broker
      .post("/send-message", {
        from_id: id,
        from_name: peer.name,
        to,
        text: plan.text,
        mode,
        ...(plan.meta === undefined ? {} : { meta: plan.meta }),
        ...(envelope === undefined ? {} : { envelope }),
      })
      .then((a) => {
        // a 2xx that is not an answer of the protocol is not a success (Issue #36)
        const bad = sendAnswerError(a);
        if (bad !== undefined) throw bad;
        return a;
      })
      .catch((e: unknown) => {
        // the request left and no answer came back: accepted or not is unknown. Said as such, and never resent here (Issue #36).
        // A send that never left (connection refused) and a broker refusal pass through unchanged.
        const unconfirmed = sendUnconfirmedText(e);
        if (unconfirmed === undefined) throw e;
        throw Object.assign(new Error(`Failed to send: ${unconfirmed}`), { codeHint: SEND_UNCONFIRMED });
      });
    if (!r.ok) throw Object.assign(new Error(`Failed to send: ${r.error}`), r.code === undefined ? { codeHint: REQUEST_FAILED } : { code: r.code });
    const out: SendResult = { to_id: r.to_id, to_name: r.to_name ?? "", message_id: r.message_id };
    if (plan.warning) out.warning = plan.warning;
    return out;
  }

  // --- get_broker / set_broker ---

  async function getBroker(): Promise<BrokerInfo> {
    const url = broker.getUrl();
    const h = url ? await broker.health(url, 2000) : null;
    const found = cfg.discoveryEnabled ? await discoverBrokers(cfg) : [];
    return {
      url,
      id: h?.id ?? "",
      version: h?.version ?? "",
      mesh: h?.mesh === true,
      source: current?.kind ?? "fallback",
      pinned: pin !== null,
      saved: readSavedBroker(cfg),
      discovered: found.map((d) => ({ id: d.id, url: d.url, version: d.version, mesh: d.mesh, fallback: d.fallback })),
    };
  }

  async function doSetBroker(urlArg: string | undefined, persist: boolean): Promise<BrokerInfo> {
    const prev = broker.getUrl();
    let target: string;
    let resolvedAuto: ResolvedBroker | null = null;
    if (urlArg === undefined) {
      // no URL: drop the pin and resolve again (env, saved, discovery, local)
      // a new generation: a re-resolve still running does not set its URL over this one (形100 (2))
      const g = ++resolveGen;
      let r: ResolvedBroker;
      try {
        r = await resolveBroker(cfg, broker, log, options.brokers, null, () => g === resolveGen);
      } catch (e) {
        if ((e as { code?: string }).code !== "BROKER_UNREACHABLE") throw e;
        // same wording as the other set_broker errors (`...; still connected to <prev>`)
        throw brokerError("BROKER_UNREACHABLE", `${errorMessage(e).replace(/^BROKER_UNREACHABLE: /, "")}; still connected to ${prev || "(none)"}`);
      }
      broker.setUrl(prev);
      target = r.url;
      resolvedAuto = r;
    } else {
      target = normalizeBrokerUrl(urlArg, DEFAULT_HTTP_PORT);
    }

    if (target !== prev) {
      if (!(await broker.health(target, 2000))) {
        throw brokerError("BROKER_UNREACHABLE", `Broker ${target} is not reachable; still connected to ${prev || "(none)"}`);
      }
      if (peer.id) {
        await inbox.carryOver(); // unread messages of the old broker stay readable here
        await broker.post("/unregister", { id: peer.id }).catch(() => {}); // best effort
        broker.setUrl(target);
        try {
          if (closed) throw hinted(CLOSED, "client closed");
          await registerPeer(broker, peer, log, wireDecls(protocols));
          regGen = regGen + 1;
          await resendDefinitions(protocolEnv, log);
        } catch (e) {
          broker.setUrl(prev);
          try {
            await registerPeer(broker, peer, log, wireDecls(protocols));
            regGen = regGen + 1;
            await resendDefinitions(protocolEnv, log);
          } catch (e2) {
            log(`Could not register again on ${prev}: ${errorMessage(e2)}`);
          }
          throw brokerError("BROKER_SWITCH_FAILED", `Could not register with ${target} (${errorMessage(e)}); back on ${prev}`);
        }
      } else {
        broker.setUrl(target); // not connected yet: connect() will register here
      }
      log(`broker=${target} (via set_broker) — was ${prev || "(none)"}`);
    }

    pin = urlArg === undefined ? null : target;
    pinNamed = false; // set_broker after connect: the pin is given up after the grace period as before
    if (resolvedAuto) {
      current = resolvedAuto;
    } else {
      const host = new URL(target).hostname;
      current = { url: target, host, source: "set_broker", kind: "set_broker", isLocal: isLocalHost(host) };
    }
    failSince = null;
    if (target !== prev) streamRestartPending = true;
    let saveError: unknown = null;
    if (persist) {
      try {
        writeSavedBroker(cfg, urlArg === undefined ? null : target);
      } catch (e) {
        saveError = e;
      }
    }
    if (saveError !== null) throw brokerError("SAVE_FAILED", `Switched to ${target}, but could not save it: ${errorMessage(saveError)}`);
    return getBroker();
  }

  async function setBroker(url?: string, opts: { persist?: boolean } = {}): Promise<BrokerInfo> {
    if (closed) throw hinted(CLOSED, "client closed");
    if (resolving) throw brokerError("BROKER_SWITCH_BUSY", "Broker switch in progress; try again");
    resolving = true; // poll / heartbeat / re-resolve stand still meanwhile
    lastResolveAttempt = Date.now();
    const p = doSetBroker(url, opts.persist === true);
    inflightReresolve = p.then(
      () => {},
      () => {}
    );
    try {
      return await p;
    } finally {
      resolving = false;
      if (inflightReresolve !== null) inflightReresolve = null;
      restartStreamIfPending();
      if (fetchPending) void fetchMessages();
    }
  }

  // the broker answered `unknown peer` to a protocol call: register again (which also re-sends the definitions)
  // when the stream (or a heartbeat) already started one, wait for it; when one already finished since the call
  // went out (`seen` is older), the retry uses the new id as is
  protocols.reregister = (seen: number) => reresolveFor(seen, "protocol call: unknown peer");
  protocols.generation = () => regGen;

  const client: MessengerClient = {
    peer,
    registry,
    onBrokerSwitch: (fn) => inbox.onBrokerSwitch(fn),
    connect,
    close,
    async send(to, text, delivery, meta) {
      requireRegistered();
      const d = delivery === undefined ? "pull" : String(delivery);
      if (d !== "pull" && d !== "push") throw hinted(INVALID_ARGUMENT, `Invalid delivery: ${d} (use "pull" or "push")`);
      return sendMode(to, text, d, parseMeta(meta));
    },
    ping(to, subject) {
      return sendMode(to, subject ?? "", "ping");
    },
    async listPeers(scope = "all", filter) {
      requireRegistered();
      return listPeersFiltered(protocolEnv, scope, filter);
    },
    setProtocol(repo, version, name, ref) {
      return setProtocolDef(protocolEnv, repo, version, name, ref);
    },
    async unsetProtocol(name) {
      await unsetProtocolDef(protocolEnv, name);
    },
    startupProtocols: () => startupLoaded.map((d) => ({ ...d, json: structuredClone(d.json) })),
    unsetProtocolCount: (name) => unsetProtocolDef(protocolEnv, name),
    getProtocol(name, version) {
      return getProtocolDef(protocolEnv, name, version);
    },
    getBroker,
    setBroker,
    setName: (name) => serial(() => doSetName(name)),
    async setSummary(summary) {
      const id = requireRegistered();
      const r = await broker.post("/set-summary", { id, summary });
      if (!r.ok) throw Object.assign(new Error(`Failed: ${r.error}`), { brokerError: r.error, codeHint: REQUEST_FAILED });
      peer.summary = summary;
    },
    checkMessages() {
      requireRegistered();
      return inbox.checkMessages();
    },
    onMessage: inbox.onMessage,
    onAcked: (fn) => inbox.onAcked(fn),
    redeliverKept: () => inbox.redeliverKept(),
    redeliverOne: (id) => inbox.redeliverOne(id),
    routeProtocolNotices: () => {
      prepareAtNotice = true;
    },
    protocolTools,
    sendEnvelope: async (to, text, envelope) => {
      // an older broker drops `tools` without a word (unknown envelope key): the receiver would get an ordinary
      // message and no tool. Refused here instead, before anything is sent (#52)
      if (envelope.tools !== undefined) {
        const h = await broker.health();
        if (!h) throw new CodedError(`${BROKER_UNREACHABLE}: Broker at ${broker.getUrl()} is not reachable`, BROKER_UNREACHABLE);
        if (!(h.features ?? []).includes("protocol-notice")) {
          throw new CodedError(`${BROKER_TOO_OLD}: broker at ${broker.getUrl()} does not send protocol notices (no protocol-notice in /health features; upgrade it)`, BROKER_TOO_OLD);
        }
      }
      return sendMode(to, text, "pull", undefined, envelope);
    },
    streamState: () => ({ state: stream.state(), error: stream.error() }),
    linkState: () => ({ ...link }),
    watchPeer: (to) => postWatch(broker, { id: requireRegistered(), target: to }),
    unwatchPeer: (to) => postUnwatch(broker, { id: requireRegistered(), target: to }),
    streamError() {
      const e = stream.error();
      if (stream.state() !== "old_broker" || !e) return null;
      return new CodedError(`${e.code}: ${e.message}`, e.code);
    },
  };
  return client;

  async function doSetName(name: string): Promise<void> {
    {
      if (closed) throw hinted(CLOSED, "client closed");
      const id = requireRegistered();
      // a setName during the start stops with a failed start too, with the start's code (形111)
      const sfSig = startFail?.signal ?? null;
      const sfErr = startFailed;
      const sig = sfSig ? AbortSignal.any([closeAbort.signal, sfSig]) : closeAbort.signal;
      const startFailure = async (): Promise<never> => {
        const se = await sfErr;
        throw se instanceof CodedError ? new CodedError(se.message, se.code) : new CodedError(`UNKNOWN: ${errorMessage(se)}`, "UNKNOWN");
      };
      const r = await postWithNameRetry(() => broker.post("/set-name", { id, name }), log, undefined, sig).catch((e) => {
        if (sfSig?.aborted && !closeAbort.signal.aborted && sfErr) return startFailure();
        throw e;
      });
      // the start failed while a /set-name was on the way: its answer is not used (形111), also after close() (a closed
      // client does not change on its own: F3 判断 1)
      if (sfSig?.aborted && sfErr) {
        if (r.ok && "id" in r && typeof r.id === "string" && r.id !== id) {
          // the takeover went through: the inherited id must not stay registered
          await broker.post("/unregister", { id: r.id }).catch(() => {});
        }
        return startFailure();
      }
      if (!r.ok) {
        const rc = "code" in r && r.code ? r.code : undefined;
        const text = brokerErrorText(rc ? { error: r.error, code: rc } : { error: r.error });
        throw Object.assign(new CodedError(rc ? text : `SET_NAME_FAILED: ${text}`, rc ?? "SET_NAME_FAILED"), { brokerError: r.error });
      }
      // taking over the name's holder: the broker answers with that registration's id, used from now on
      if ("id" in r && typeof r.id === "string" && r.id !== peer.id) {
        if (closed) {
          // close() did not wait for this setName: the takeover finished after it, so the inherited id must not stay
          try {
            await broker.post("/unregister", { id: r.id });
          } catch {
            // best effort
          }
          throw new CodedError(`${ABORTED}: client closed during setName`, ABORTED);
        }
        log(`Name "${name}" taken over: peer id ${peer.id} -> ${r.id}`);
        peer.id = r.id;
        // a new id is a new registration: the stream must reconnect with it (pushes go to the new id)
        regGen = regGen + 1;
        if (!closed) {
          streamReplaced = false;
          stream.restart();
        }
      }
      peer.name = name;
    }
  }
}
