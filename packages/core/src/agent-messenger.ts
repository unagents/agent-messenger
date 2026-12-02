import { createMessengerClient } from "./messenger.js";
import type { MessengerClient, MessengerClientOptions } from "./messenger.js";
import type { PeerState } from "./peer.js";

/** Options of `AgentMessenger` (design 5.2). Same as the library options of `createMessengerClient` for now. */
export type AgentMessengerOptions = MessengerClientOptions;

function valueOf(arg: unknown, key: string): string {
  const v = typeof arg === "string" ? arg : arg !== null && typeof arg === "object" ? (arg as Record<string, unknown>)[key] : undefined;
  if (typeof v !== "string") throw new TypeError(`${key} must be a string (got ${typeof v})`);
  return v;
}

/**
 * The peer as a class (design 5.2, core stage 2). Creating it does no I/O. Before `connect` the `set_*` methods only
 * note the value (nothing goes to the broker); `connect` registers with it. The camelCase methods stay as the copies of
 * the current library API (same arguments and results).
 */
export class AgentMessenger {
  readonly #c: MessengerClient;
  #connected = false;

  constructor(options: AgentMessengerOptions = {}) {
    this.#c = createMessengerClient(options);
  }

  get peer(): Readonly<PeerState> {
    return this.#c.peer;
  }

  /** Start: find the broker, register (waiting out NAME_PENDING), open /events. Fails with a coded error (design 5.2). */
  async connect(options: { signal?: AbortSignal } = {}): Promise<void> {
    await this.#c.connect(options.signal ? { signal: options.signal } : undefined);
    this.#connected = true;
  }

  close(): Promise<void> {
    return this.#c.close();
  }

  /** Before connect: noted (the registration uses it). After: sent to the broker, like the tool. */
  async set_name(arg: string | { name: string }): Promise<{ name: string }> {
    const name = valueOf(arg, "name");
    if (!this.#connected) this.#c.peer.name = name;
    else await this.#c.setName(name);
    return { name };
  }

  async set_summary(arg: string | { summary: string }): Promise<{ summary: string }> {
    const summary = valueOf(arg, "summary");
    if (!this.#connected) this.#c.peer.summary = summary;
    else await this.#c.setSummary(summary);
    return { summary };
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
