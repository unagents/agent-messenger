// Protocol tools (#52): the tools the subject of a protocol puts on a message are shown in the receiving session.
// This module is the part that does not depend on what starts it:
//  - receiver: ask the subject for the definitions (envelope `list` -> `list_result`), keep them as a set per
//    protocol and major.minor, run a call (envelope `call` -> `call_result`) with a time limit;
//  - subject: answer `list` and `call` for the tools it serves.
// It extends what exists (the envelope, send_message, the ToolSet and list_changed); no protocol is special here.
import type { Envelope } from "@unagents/messenger-protocol";
import type { ToolResult } from "./tools/types.js";

const TOOL_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MCP_NAME_MAX = 64;

/** The code of a protocol tool call that got no `call_result` in time. Nothing is sent to the subject then. */
export const PROTOCOL_CALL_TIMEOUT = "PROTOCOL_CALL_TIMEOUT";
/** The code of a protocol tool call for a tool that is not in the set (any more). */
export const PROTOCOL_TOOL_UNKNOWN = "PROTOCOL_TOOL_UNKNOWN";
/** The code of a protocol tool call whose `call` could not be sent. */
export const PROTOCOL_CALL_FAILED = "PROTOCOL_CALL_FAILED";

export const DEFAULT_LIST_TIMEOUT_MS = 5000;
export const DEFAULT_CALL_TIMEOUT_MS = 60000;

/** A tool definition as the subject gives it in a `list_result` (the input schema goes out as it is). */
export interface ProtocolToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** A tool the subject serves: its definition and what runs on a `call`. A string result is a text result. */
export interface ServedProtocolTool extends ProtocolToolDefinition {
  handler(args: Record<string, unknown>, from: { id: string; name: string }): Promise<ToolResult | string> | ToolResult | string;
}

/** What the set shows of one tool (wider than the built-in tools' schema type). */
export interface ProtocolToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { title: string };
}

export interface ProtocolToolsInbound {
  from_id: string;
  from_name: string;
  text: string;
  envelope?: Envelope;
}

/** The tools a message offers: which protocol, whose (the subject to ask), which tool ids. */
export interface ProtocolToolsOffer {
  protocol: string;
  version?: string;
  /** peer id of the subject */
  subject: string;
  tools: string[];
}

export interface EnsureResult {
  /** the names (as shown in the set) of the offered tools that are in the set now */
  names: string[];
  /** offered tool ids that are not in the set (no definition came, or it was refused) */
  missing: string[];
  /** why, when `missing` is not empty */
  reason?: string;
}

export interface ProtocolToolsOptions {
  /** Send one message with an envelope (pull). Resolves with the receiver's id when the broker gave one. */
  send(to: string, text: string, envelope: Envelope): Promise<{ to_id?: string } | void>;
  log?(line: string): void;
  listTimeoutMs?: number;
  callTimeoutMs?: number;
  /** envelope ids (tests) */
  newId?(): string;
  /** true = this shown name belongs to somebody else (a built-in tool): a protocol tool never takes it */
  reserved?(name: string): boolean;
}

export interface ProtocolTools {
  /** Receiver: make the offered tools part of the set (asks the subject only for the ones not there yet). */
  ensure(offer: ProtocolToolsOffer): Promise<EnsureResult>;
  /**
   * Receiver, at the protocol notice (before the message is fetched): ask the subject which tools it gives for this
   * protocol and keep the definitions aside. Nothing is put in the set here; `ensure` takes them from there.
   */
  prepare(offer: Omit<ProtocolToolsOffer, "tools">): Promise<void>;
  /** The tools of all sets. */
  list(): ProtocolToolDescriptor[];
  has(name: string): boolean;
  /** Call one tool of a set: `call` to the subject (or to `args.server`), then wait for its `call_result`. */
  call(name: string, args: Record<string, unknown> | undefined, opts?: { signal?: AbortSignal }): Promise<ToolResult>;
  /** Subject: serve tools of a protocol (answers `list` and `call`). Returns the remover. */
  serve(protocol: string, tools: ServedProtocolTool[]): () => void;
  /**
   * A received message. true = it was part of a `list` / `call` exchange and is done (acknowledge it, show nothing).
   * false = not ours: it stays a usual message (also a `call_result` that came after its call gave up).
   */
  handleInbound(m: ProtocolToolsInbound): boolean;
  /** The set changed (a tool was added). Returns the remover. */
  onChange(fn: () => void): () => void;
  /** Give up every exchange that waits (close). */
  stop(): void;
}

interface Pending {
  kind: "list_result" | "call_result";
  to: string;
  toId?: string;
  done(m: ProtocolToolsInbound): void;
}

interface ToolSetEntry {
  protocol: string;
  version?: string;
  subject: string;
  tools: Map<string, ProtocolToolDefinition>;
}

/** `1.2` of `1.2.3` / `v1.2.3`; a version that is not semver is its own key. */
export function majorMinor(version: string | undefined): string {
  if (version === undefined) return "";
  const m = /^v?(\d+)\.(\d+)/.exec(version);
  return m ? `${m[1]}.${m[2]}` : version;
}

/** The name a protocol tool has in the set: `<protocol>_<major>-<minor>_<tool>` (characters MCP does not take become `_`). */
export function exposedName(protocol: string, version: string | undefined, tool: string): string {
  // `<protocol>_<major>-<minor>_<tool>` (issue #52, done-condition 2); no version on the envelope: `<protocol>_<tool>`
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");
  const mm = safe(majorMinor(version).replace(/\./g, "-"));
  return mm === "" ? `${safe(protocol)}_${tool}` : `${safe(protocol)}_${mm}_${tool}`;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorResult(code: string, text: string): ToolResult {
  return { content: [{ type: "text", text: `${code}: ${text}` }], isError: true };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The schema shown to the session: the subject's, plus the optional `server` (whom to send the call to). */
function withServer(schema: Record<string, unknown>): Record<string, unknown> {
  const props = isObject(schema.properties) ? schema.properties : {};
  return {
    ...schema,
    type: "object",
    properties: {
      ...props,
      server: { type: "string", description: "Optional. Peer name or id to send this call to. Default: the peer that gave this tool's definition." },
    },
  };
}

export function createProtocolTools(opts: ProtocolToolsOptions): ProtocolTools {
  const log = opts.log ?? (() => {});
  const listTimeoutMs = opts.listTimeoutMs ?? DEFAULT_LIST_TIMEOUT_MS;
  const callTimeoutMs = opts.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  let seq = 0;
  const rand = Math.random().toString(36).slice(2, 10);
  const newId = opts.newId ?? (() => `pt-${rand}-${++seq}`);

  const sets = new Map<string, ToolSetEntry>();
  /** shown name -> set key and tool id */
  const names = new Map<string, { key: string; tool: string }>();
  const pending = new Map<string, Pending>();
  const served = new Map<string, Map<string, ServedProtocolTool>>();
  const listeners = new Set<() => void>();
  /** one `ensure` at a time per set */
  const queues = new Map<string, Promise<unknown>>();
  let stopped = false;
  const stops = new Set<() => void>();

  function changed(): void {
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch {
        // a listener that throws changes nothing in the set
      }
    }
  }

  /** Send a request and wait for its answer. Resolves with the answer, or a string: why none came. */
  async function exchange(to: string, text: string, envelope: Envelope, kind: Pending["kind"], timeoutMs: number, signal?: AbortSignal): Promise<ProtocolToolsInbound | string> {
    if (stopped) return "closed";
    if (signal?.aborted) return "cancelled";
    let finish: (v: ProtocolToolsInbound | string) => void = () => {};
    const answer = new Promise<ProtocolToolsInbound | string>((resolve) => (finish = resolve));
    const entry: Pending = { kind, to, done: (m) => finish(m) };
    pending.set(envelope.id, entry);
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    const onAbort = () => finish("cancelled");
    const onStop = () => finish("closed");
    signal?.addEventListener("abort", onAbort, { once: true });
    stops.add(onStop);
    try {
      try {
        const r = await opts.send(to, text, envelope);
        if (r && typeof r.to_id === "string") entry.toId = r.to_id;
      } catch (e) {
        return `send failed: ${errText(e)}`;
      }
      return await answer;
    } finally {
      // given up (time, cancel, close): nothing more goes to the other side; a late answer stays a usual message
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      stops.delete(onStop);
      pending.delete(envelope.id);
    }
  }

  const keyOf = (protocol: string, version: string | undefined): string => `${protocol}@${majorMinor(version)}`;
  /** what `prepare` got from the subject, per set key: not in the set until a message offers the tool */
  const known = new Map<string, { from: string; defs: Map<string, ProtocolToolDefinition> }>();

  /** `list` to the subject. `want` = only these ids (null = all it gives). The definitions, or a string: why none came. */
  async function ask(o: Omit<ProtocolToolsOffer, "tools">, want: string[] | null): Promise<{ from: string; defs: ProtocolToolDefinition[] } | string> {
    const key = keyOf(o.protocol, o.version);
    const envelope: Envelope = { v: 1, kind: "list", id: newId(), protocol: o.protocol, ...(o.version !== undefined ? { version: o.version } : {}) };
    const answer = await exchange(o.subject, JSON.stringify(want === null ? {} : { tools: want }), envelope, "list_result", listTimeoutMs);
    if (typeof answer === "string") {
      log(`protocol tools: no definitions for ${key} from ${o.subject} (${answer})`);
      return answer;
    }
    const body = parseJson(answer.text);
    const raw = isObject(body) && Array.isArray(body.tools) ? body.tools : null;
    if (!raw) {
      log(`protocol tools: list_result of ${key} from ${o.subject} is not { tools: [...] }`);
      return "bad list_result";
    }
    const defs: ProtocolToolDefinition[] = [];
    for (const d of raw) {
      if (!isObject(d) || typeof d.name !== "string" || !TOOL_ID.test(d.name)) continue;
      defs.push({ name: d.name, description: typeof d.description === "string" ? d.description : "", inputSchema: isObject(d.inputSchema) ? d.inputSchema : { type: "object", properties: {} } });
    }
    return { from: answer.from_id || o.subject, defs };
  }

  async function prepareNow(o: Omit<ProtocolToolsOffer, "tools">): Promise<void> {
    const r = await ask(o, null);
    if (typeof r === "string") return;
    const key = keyOf(o.protocol, o.version);
    let c = known.get(key);
    if (!c) known.set(key, (c = { from: r.from, defs: new Map() }));
    // a definition that is known already stays as it is
    for (const d of r.defs) if (!c.defs.has(d.name)) c.defs.set(d.name, d);
  }

  async function ensureNow(offer: ProtocolToolsOffer): Promise<EnsureResult> {
    const key = keyOf(offer.protocol, offer.version);
    const ids = [...new Set(offer.tools.filter((t) => typeof t === "string" && TOOL_ID.test(t)))];
    const have = () => sets.get(key)?.tools ?? new Map<string, ProtocolToolDefinition>();
    const result = (reason?: string): EnsureResult => {
      const missing = ids.filter((t) => !have().has(t));
      return { names: ids.filter((t) => have().has(t)).map((t) => exposedName(offer.protocol, offer.version, t)), missing, ...(missing.length > 0 && reason ? { reason } : {}) };
    };
    const want = ids.filter((t) => !have().has(t));
    if (want.length === 0) return result();
    // first what the subject gave at the notice; the subject is asked only for the ones still missing
    const c = known.get(key);
    const got: ProtocolToolDefinition[] = [];
    if (c) for (const t of want) if (c.defs.has(t)) got.push(c.defs.get(t) as ProtocolToolDefinition);
    let from = c && got.length > 0 ? c.from : offer.subject;
    let reason: string | undefined;
    const still = want.filter((t) => !got.some((d) => d.name === t));
    if (still.length > 0) {
      const r = await ask(offer, still);
      if (typeof r === "string") reason = r;
      else {
        got.push(...r.defs.filter((d) => still.includes(d.name)));
        if (got.length === r.defs.length || !c) from = r.from;
      }
    }
    let set = sets.get(key);
    let added = 0;
    const refused: string[] = [];
    for (const d of got) {
      const schema = d.inputSchema;
      const shown = exposedName(offer.protocol, offer.version, d.name);
      const other = names.get(shown);
      if (isObject(schema.properties) && "server" in schema.properties) refused.push(`${d.name} (its definition has "server")`);
      else if (shown.length > MCP_NAME_MAX) refused.push(`${d.name} (name over ${MCP_NAME_MAX} characters)`);
      else if (opts.reserved?.(shown)) refused.push(`${d.name} (the name ${shown} is a built-in tool)`);
      else if (other && other.key !== key) refused.push(`${d.name} (the name is taken by ${other.key})`);
      else {
        if (!set) sets.set(key, (set = { protocol: offer.protocol, version: offer.version, subject: from, tools: new Map() }));
        // a tool that is there already keeps its definition
        if (set.tools.has(d.name)) continue;
        set.tools.set(d.name, { name: d.name, description: d.description, inputSchema: schema });
        names.set(shown, { key, tool: d.name });
        added++;
      }
    }
    if (refused.length > 0) log(`protocol tools: not put in the set of ${key}: ${refused.join(", ")}`);
    if (added > 0) changed();
    return result(refused.length > 0 ? `refused: ${refused.join(", ")}` : (reason ?? "not in the list_result"));
  }

  /** one exchange at a time per set: an `ensure` waits for the `prepare` of its notice */
  function queued<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (queues.get(key) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => {});
    queues.set(key, tail);
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return run;
  }

  function ensure(offer: ProtocolToolsOffer): Promise<EnsureResult> {
    return queued(keyOf(offer.protocol, offer.version), () => ensureNow(offer));
  }

  function prepare(offer: Omit<ProtocolToolsOffer, "tools">): Promise<void> {
    return queued(keyOf(offer.protocol, offer.version), () => prepareNow(offer));
  }

  function list(): ProtocolToolDescriptor[] {
    const out: ProtocolToolDescriptor[] = [];
    for (const [shown, at] of names) {
      const set = sets.get(at.key);
      const def = set?.tools.get(at.tool);
      if (!set || !def) continue;
      const of = `${set.protocol}${set.version !== undefined ? `@${set.version}` : ""}`;
      out.push({ name: shown, description: `[protocol ${of}] ${def.description}`, inputSchema: withServer(def.inputSchema), annotations: { title: `${set.protocol}: ${def.name}` } });
    }
    return out;
  }

  async function call(name: string, args: Record<string, unknown> | undefined, o?: { signal?: AbortSignal }): Promise<ToolResult> {
    const at = names.get(name);
    const set = at ? sets.get(at.key) : undefined;
    if (!at || !set) return errorResult(PROTOCOL_TOOL_UNKNOWN, `no protocol tool ${name}`);
    const { server, ...rest } = args ?? {};
    const to = typeof server === "string" && server !== "" ? server : set.subject;
    const envelope: Envelope = { v: 1, kind: "call", id: newId(), protocol: set.protocol, ...(set.version !== undefined ? { version: set.version } : {}), tool: at.tool };
    const answer = await exchange(to, JSON.stringify(rest), envelope, "call_result", callTimeoutMs, o?.signal);
    if (typeof answer === "string") {
      if (answer === "timeout") return errorResult(PROTOCOL_CALL_TIMEOUT, `no result from ${to} within ${callTimeoutMs} ms (a result that comes later arrives as a usual message)`);
      if (answer === "cancelled") return errorResult("CALL_CANCELLED", "the call was cancelled");
      return errorResult(PROTOCOL_CALL_FAILED, answer);
    }
    return { content: [{ type: "text", text: answer.text }], ...(answer.envelope?.error === true ? { isError: true } : {}) };
  }

  function reply(m: ProtocolToolsInbound, kind: "list_result" | "call_result", text: string, extra: Partial<Envelope> = {}): void {
    const req = m.envelope as Envelope;
    const envelope: Envelope = { v: 1, kind, id: newId(), reply_to: req.id, protocol: req.protocol, ...(req.version !== undefined ? { version: req.version } : {}), ...extra };
    Promise.resolve()
      .then(() => opts.send(m.from_id, text, envelope))
      .catch((e) => log(`protocol tools: ${kind} to ${m.from_id} FAILED: ${errText(e)}`));
  }

  function handleInbound(m: ProtocolToolsInbound): boolean {
    const env = m.envelope;
    if (!env || stopped) return false;
    if (env.kind === "list_result" || env.kind === "call_result") {
      const p = env.reply_to === undefined ? undefined : pending.get(env.reply_to);
      if (!p || p.kind !== env.kind) return false;
      // only the one that was asked can answer
      if (m.from_id !== p.to && m.from_id !== p.toId && m.from_name !== p.to) return false;
      p.done(m);
      return true;
    }
    const mine = served.get(env.protocol);
    if (!mine) return false;
    if (env.kind === "list") {
      const body = parseJson(m.text);
      const asked = isObject(body) && Array.isArray(body.tools) ? body.tools.filter((t): t is string => typeof t === "string") : null;
      const defs = [...mine.values()].filter((t) => asked === null || asked.includes(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
      reply(m, "list_result", JSON.stringify({ tools: defs }));
      return true;
    }
    if (env.kind === "call") {
      const tool = env.tool === undefined ? undefined : mine.get(env.tool);
      const name = env.tool ?? "";
      if (!tool) {
        reply(m, "call_result", `${PROTOCOL_TOOL_UNKNOWN}: ${env.protocol} has no tool ${name}`, { tool: name, error: true });
        return true;
      }
      const body = parseJson(m.text);
      Promise.resolve()
        .then(() => tool.handler(isObject(body) ? body : {}, { id: m.from_id, name: m.from_name }))
        .then(
          (r) => {
            if (typeof r === "string") return reply(m, "call_result", r, { tool: name });
            const text = r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
            reply(m, "call_result", text, { tool: name, ...(r.isError ? { error: true as const } : {}) });
          },
          (e) => reply(m, "call_result", errText(e), { tool: name, error: true })
        );
      return true;
    }
    return false;
  }

  return {
    ensure,
    prepare,
    list,
    has: (name) => names.has(name),
    call,
    serve(protocol, tools) {
      const map = new Map(tools.map((t) => [t.name, t] as const));
      served.set(protocol, map);
      return () => {
        if (served.get(protocol) === map) served.delete(protocol);
      };
    },
    handleInbound,
    onChange(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    stop() {
      stopped = true;
      for (const fn of [...stops]) fn();
    },
  };
}
