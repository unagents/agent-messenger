import { createHash } from "node:crypto";
import type { Envelope, MessageMeta, ProtocolDecl, ProtocolDefinition } from "@unagents/messenger-protocol";
import {
  ENVELOPE_ID_PATTERN,
  ENVELOPE_MAX_BYTES,
  ENVELOPE_TOOL_PATTERN,
  ENVELOPE_VERSION,
  INVALID_ENVELOPE,
  PROTOCOL_DOC_MAX_BYTES,
  PROTOCOL_MANIFEST_MAX_BYTES,
  PROTOCOL_META_MAX_LENGTH,
  PROTOCOL_NAME_PATTERN,
  PROTOCOL_TOTAL_MAX_BYTES,
  canonicalJSON,
} from "@unagents/messenger-protocol";

/** `major.minor.patch[-prerelease][+build]`. Also matches the `0.0.0+<sha7>` form of a repo without tags. */
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const HASH_PATTERN = /^[0-9a-f]{64}$/;

/** Longest `version`, `source` and `ref` the broker accepts. */
const MAX_FIELD_LENGTH = 1024;

/** `sha256(canonicalJSON({manifest, doc}))` as lower-case hex (design 5.4). */
export function protocolHash(manifest: unknown, doc: string): string {
  return createHash("sha256").update(canonicalJSON({ manifest, doc })).digest("hex");
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export type DefinitionCheck = { ok: true } | { ok: false; code: "INVALID_DEFINITION" | "TOO_LARGE"; error: string };

/** Shape and size check of a definition sent to `/set-protocol` (design 5.4, 7.2). The hash is checked separately. */
export function checkDefinition(name: unknown, version: unknown, def: unknown): DefinitionCheck {
  const bad = (error: string): DefinitionCheck => ({ ok: false, code: "INVALID_DEFINITION", error });
  if (typeof name !== "string" || !PROTOCOL_NAME_PATTERN.test(name)) {
    return bad(`invalid protocol name (expected ${String(PROTOCOL_NAME_PATTERN)})`);
  }
  if (typeof version !== "string" || version.length > MAX_FIELD_LENGTH || !VERSION_PATTERN.test(version)) {
    return bad("invalid version (expected semver, e.g. 1.2.0 or 0.0.0+abc1234)");
  }
  if (!isPlainObject(def)) return bad("missing definition");
  const { manifest, doc, source, ref } = def as Partial<Record<keyof ProtocolDefinition, unknown>>;
  if (!isPlainObject(manifest)) return bad("definition.manifest must be an object");
  if (typeof doc !== "string") return bad("definition.doc must be a string");
  if (typeof source !== "string" || !source || source.length > MAX_FIELD_LENGTH) return bad("definition.source must be a non-empty string");
  if (typeof ref !== "string" || !ref || ref.length > MAX_FIELD_LENGTH) return bad("definition.ref must be a non-empty string");
  if (manifest.name !== name) return bad(`protocol.json "name" must equal "${name}"`);
  if (manifest.description !== undefined && typeof manifest.description !== "string") return bad('protocol.json "description" must be a string');
  if (manifest.messages !== undefined) {
    if (!isPlainObject(manifest.messages)) return bad('protocol.json "messages" must be an object');
    for (const [k, schema] of Object.entries(manifest.messages)) {
      if (!isPlainObject(schema)) return bad(`protocol.json messages.${k} must be an object (JSON Schema)`);
    }
  }
  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest));
  const docBytes = Buffer.byteLength(doc);
  if (manifestBytes > PROTOCOL_MANIFEST_MAX_BYTES) {
    return { ok: false, code: "TOO_LARGE", error: `protocol.json is ${manifestBytes} bytes (limit ${PROTOCOL_MANIFEST_MAX_BYTES})` };
  }
  if (docBytes > PROTOCOL_DOC_MAX_BYTES) {
    return { ok: false, code: "TOO_LARGE", error: `PROTOCOL.md is ${docBytes} bytes (limit ${PROTOCOL_DOC_MAX_BYTES})` };
  }
  if (manifestBytes + docBytes > PROTOCOL_TOTAL_MAX_BYTES) {
    return { ok: false, code: "TOO_LARGE", error: `definition is ${manifestBytes + docBytes} bytes (limit ${PROTOCOL_TOTAL_MAX_BYTES})` };
  }
  return { ok: true };
}

/** Well-formed declarations of an untrusted list (heartbeat / register); one per name, the first wins. */
export function sanitizeDecls(list: unknown): ProtocolDecl[] {
  if (!Array.isArray(list)) return [];
  const out: ProtocolDecl[] = [];
  for (const d of list) {
    if (!isPlainObject(d)) continue;
    const { name, version, hash } = d;
    if (typeof name !== "string" || !PROTOCOL_NAME_PATTERN.test(name)) continue;
    if (typeof version !== "string" || version.length > MAX_FIELD_LENGTH || !VERSION_PATTERN.test(version)) continue;
    if (typeof hash !== "string" || !HASH_PATTERN.test(hash)) continue;
    if (out.some((o) => o.name === name)) continue;
    out.push({ name, version, hash });
  }
  return out;
}

/** `meta` of `/send-message`: both fields strings of at most `PROTOCOL_META_MAX_LENGTH` characters. Returns the clean copy, or null. */
export function checkMeta(meta: unknown): MessageMeta | null {
  if (!isPlainObject(meta)) return null;
  const { protocol, version } = meta;
  if (typeof protocol !== "string" || typeof version !== "string") return null;
  if (protocol.length > PROTOCOL_META_MAX_LENGTH || version.length > PROTOCOL_META_MAX_LENGTH) return null;
  return { protocol, version };
}

/** Envelope kinds (design 5.18). Internal: not a public name of the protocol package. */
const ENVELOPE_KINDS: readonly string[] = ["list", "list_result", "call", "call_result", "event"];

/**
 * Check an envelope (design 5.18). Returns the copy with only the known keys, or an error text.
 * `list_result` / `call_result` need `reply_to`; `call` / `call_result` need `tool`.
 */
export function checkEnvelope(envelope: unknown): { ok: true; envelope: Envelope } | { ok: false; error: string } {
  const bad = (why: string) => ({ ok: false as const, error: `${INVALID_ENVELOPE}: ${why}` });
  if (!isPlainObject(envelope)) return bad("expected an object");
  // the size is measured on the envelope as received (before unknown keys are dropped)
  let raw: string;
  try {
    raw = JSON.stringify(envelope);
  } catch {
    return bad("not JSON");
  }
  if (Buffer.byteLength(raw, "utf8") > ENVELOPE_MAX_BYTES) return bad(`over ${ENVELOPE_MAX_BYTES} bytes`);
  const { v, kind, id, reply_to, protocol, version, tool, tools, error } = envelope;
  if (v !== ENVELOPE_VERSION) return bad(`v must be ${ENVELOPE_VERSION}`);
  if (typeof kind !== "string" || !ENVELOPE_KINDS.includes(kind)) return bad("unknown kind");
  if (typeof id !== "string" || !ENVELOPE_ID_PATTERN.test(id)) return bad("invalid id");
  if (reply_to !== undefined && (typeof reply_to !== "string" || !ENVELOPE_ID_PATTERN.test(reply_to))) return bad("invalid reply_to");
  if (typeof protocol !== "string" || !PROTOCOL_NAME_PATTERN.test(protocol)) return bad("invalid protocol");
  if (version !== undefined && (typeof version !== "string" || version.length > PROTOCOL_META_MAX_LENGTH)) return bad("invalid version");
  if (tool !== undefined && (typeof tool !== "string" || !ENVELOPE_TOOL_PATTERN.test(tool))) return bad("invalid tool");
  // tools (#52): ids the subject puts on an event. Stored as is; the notice of the message becomes a protocol notice.
  if (tools !== undefined) {
    if (kind !== "event") return bad("tools is only for kind event");
    if (!Array.isArray(tools) || tools.length === 0) return bad("tools must be a non-empty array");
    if (tools.some((t) => typeof t !== "string" || !ENVELOPE_TOOL_PATTERN.test(t))) return bad("invalid tools");
    if (new Set(tools).size !== tools.length) return bad("duplicate tools");
  }
  if (error !== undefined && error !== true) return bad("error must be true");
  if ((kind === "list_result" || kind === "call_result") && reply_to === undefined) return bad(`${kind} needs reply_to`);
  if ((kind === "call" || kind === "call_result") && tool === undefined) return bad(`${kind} needs tool`);
  const out: Envelope = {
    v: ENVELOPE_VERSION,
    kind: kind as Envelope["kind"],
    id,
    ...(reply_to !== undefined ? { reply_to: reply_to as string } : {}),
    protocol,
    ...(version !== undefined ? { version: version as string } : {}),
    ...(tool !== undefined ? { tool: tool as string } : {}),
    ...(tools !== undefined ? { tools: [...(tools as string[])] } : {}),
    ...(error === true ? { error: true as const } : {}),
  };
  return { ok: true, envelope: out };
}

/** `0.0.0+<sha>`: a repo without tags; counts as the lowest version. */
function isTagless(v: string): boolean {
  return v.startsWith("0.0.0+");
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/;

/** semver precedence (build metadata ignored); `0.0.0+sha` is below everything. Negative when `a` < `b`. */
export function compareVersions(a: string, b: string): number {
  const ta = isTagless(a);
  const tb = isTagless(b);
  if (ta || tb) return ta && tb ? 0 : ta ? -1 : 1;
  const ma = SEMVER.exec(a);
  const mb = SEMVER.exec(b);
  if (!ma || !mb) return a < b ? -1 : a > b ? 1 : 0;
  for (let i = 1; i <= 3; i++) {
    const x = BigInt(ma[i]!);
    const y = BigInt(mb[i]!);
    if (x !== y) return x < y ? -1 : 1;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (pa === undefined && pb === undefined) return 0;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  const ia = pa.split(".");
  const ib = pb.split(".");
  for (let i = 0; i < Math.min(ia.length, ib.length); i++) {
    const x = ia[i]!;
    const y = ib[i]!;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const dx = BigInt(x);
      const dy = BigInt(y);
      if (dx !== dy) return dx < dy ? -1 : 1;
    } else if (nx !== ny) {
      return nx ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return ia.length === ib.length ? 0 : ia.length < ib.length ? -1 : 1;
}
