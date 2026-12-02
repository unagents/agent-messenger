import type { ProtocolDefinition } from "@unagents/messenger-protocol";
import { CodedError } from "./peer.js";
import { errorMessage } from "./protocol-error.js";
import { defaultFetcher, loadProtocol as loadFromRepo } from "./repo.js";
import type { Fetcher } from "./repo.js";

/** Same value as `PROTOCOL_LOAD_FAILED` of messenger.ts (kept here so the two files do not import each other). */
const PROTOCOL_LOAD_FAILED = "PROTOCOL_LOAD_FAILED";

/** A definition read by `loadProtocol` or by connect (決25 の段 (3)). */
export interface LoadedDefinition {
  name: string;
  version: string;
  /** The commit sha read (a remote repo), or `"local"` (a local path). */
  ref: string;
  /** protocol.json, parsed */
  json: Record<string, unknown>;
  /** PROTOCOL.md ("" when the definition has none) */
  markdown: string;
}

/**
 * Arguments of `loadProtocol`: `protocol` (GitHub / Gitea / local path, like `set_protocol`; design 形121 (1)). `repo`
 * is an alias of `protocol`; `path` (a local dir) is kept too.
 */
export interface LoadProtocolOptions {
  protocol?: string;
  /** Alias of `protocol`. */
  repo?: string;
  path?: string;
  /** The protocol listed in `.protocol/protocol.json` (may be omitted when it lists one). */
  name?: string;
  /** The git ref to read (default: the default branch). Remote repos only. */
  ref?: string;
  /** With the index: only checked against protocol.json's version. Without: the tag (as before). */
  version?: string;
  /** Resolves a relative `repo` / `path` (default: `process.cwd()`). */
  cwd?: string;
  /** Test seam: the GET used for remote repos. */
  fetcher?: Fetcher;
}

export function toLoadedDefinition(name: string, version: string, d: ProtocolDefinition): LoadedDefinition {
  return { name, version, ref: d.ref, json: structuredClone(d.manifest) as Record<string, unknown>, markdown: d.doc };
}

/**
 * Read and check a protocol definition without a broker (決25 の段 (3)). Fails with a `CodedError` whose code is
 * `PROTOCOL_LOAD_FAILED`; the message carries the cause's code (e.g. `VERSION_MISMATCH`, `REPO_UNREACHABLE`).
 */
export async function loadProtocol(options: LoadProtocolOptions): Promise<LoadedDefinition> {
  const o = options ?? ({} as LoadProtocolOptions);
  const given = (v: unknown) => typeof v === "string" && v.trim() !== "";
  const hasProtocol = given(o.protocol);
  const hasAlias = given(o.repo);
  const hasRepo = hasProtocol || hasAlias;
  const hasPath = given(o.path);
  const repo = hasProtocol ? String(o.protocol) : hasAlias ? String(o.repo) : "";
  const label = hasRepo ? repo : hasPath ? String(o.path) : "(none)";
  try {
    if (hasProtocol && hasAlias && o.protocol !== o.repo) throw new Error(`protocol and repo name the same thing (repo is an alias); got different values ("${o.protocol}", "${o.repo}")`);
    if (hasRepo === hasPath) throw new Error("give one of protocol (or its alias repo) or path");
    const cwd = o.cwd ?? process.cwd();
    let arg = hasRepo ? repo : String(o.path);
    // a `path` is always a local dir (a relative one against cwd), never a remote repo
    if (hasPath && !arg.startsWith("/") && !arg.startsWith("file://")) arg = `./${arg}`;
    const loaded = await loadFromRepo(arg, o.version, cwd, o.fetcher ?? defaultFetcher, o.name, o.ref);
    return toLoadedDefinition(loaded.name, loaded.version, loaded.definition);
  } catch (e) {
    throw new CodedError(`${PROTOCOL_LOAD_FAILED}: ${label}: ${errorMessage(e)}`, PROTOCOL_LOAD_FAILED);
  }
}
