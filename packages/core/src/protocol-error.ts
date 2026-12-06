import type { ProtocolErrorCode } from "@unagents/messenger-protocol";
import { CodedError } from "./peer.js";

/** An Error whose message is `<CODE>: <detail>` (design 7.2) and whose `code` property is the code. */
export function protocolError(code: ProtocolErrorCode, detail: string): CodedError {
  return new CodedError(`${code}: ${detail}`, code);
}

/** The protocol error code of `e`, or `null` when it is not a protocol error. */
export function protocolErrorCode(e: unknown): string | null {
  if (e instanceof Error) {
    const c = (e as Error & { code?: unknown }).code;
    if (typeof c === "string" && e.message.startsWith(`${c}: `)) return c;
  }
  return null;
}

/** Codes of the connection tools (`set_broker`), raised like protocol errors: message `<CODE>: <detail>`. */
export type BrokerErrorCode = "INVALID_BROKER_URL" | "BROKER_UNREACHABLE" | "BROKER_SWITCH_FAILED" | "BROKER_SWITCH_BUSY" | "SAVE_FAILED";

export function brokerError(code: BrokerErrorCode, detail: string): CodedError {
  return new CodedError(`${code}: ${detail}`, code);
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * An Error that the tools show as it is (their text stays), but that the public methods give out as a CodedError with
 * `code` (message `<CODE>: …`; see `toCoded`).
 */
export function hinted(code: string, message: string): Error {
  return Object.assign(new Error(message), { codeHint: code });
}

/** The error a public method of AgentMessenger throws: a CodedError whose message starts with `<CODE>: ` (spec messenger-methods). */
export function toCoded(e: unknown, fallback = "UNKNOWN"): CodedError {
  if (e instanceof CodedError) return e;
  const x = e as { codeHint?: unknown; code?: unknown } | null;
  const code = typeof x?.codeHint === "string" ? x.codeHint : typeof x?.code === "string" ? x.code : fallback;
  let msg = errorMessage(e);
  if (!msg.startsWith(`${code}: `)) {
    const stripped = msg.replace(/^Failed[^:]*: /, "");
    msg = stripped.startsWith(`${code}: `) ? stripped : `${code}: ${msg}`;
  }
  const out = new CodedError(msg, code);
  if (e instanceof Error && e.cause !== undefined) (out as Error & { cause?: unknown }).cause = e.cause;
  const be = (e as { brokerError?: unknown } | null)?.brokerError;
  if (be !== undefined) Object.assign(out, { brokerError: be });
  return out;
}
