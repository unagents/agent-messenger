/**
 * Issue #36 (BR-F): what the CLI's `send` makes of the broker's answer. A 2xx that is not an answer of the protocol
 * is neither "sent" nor "refused"; a failure after the request left is said as SEND_UNCONFIRMED.
 *
 * Pure functions only: no process, no network.
 */
import { describe, expect, it } from "vitest";
import { sendAnswerState, sendFailureText } from "../src/commands.js";

describe("cli send: the answer to /send-message (#36)", () => {
  it.each([
    ["the broker's answer", { ok: true, to_id: "abc", to_name: "n", message_id: 7 }],
    ["without to_name", { ok: true, to_id: "abc", message_id: 7 }],
  ])("sent (%s)", (_name, r) => {
    expect(sendAnswerState(r)).toBe("sent");
  });

  it("refused: ok false with an error text", () => {
    expect(sendAnswerState({ ok: false, error: "Peer \"x\" not found" })).toBe("refused");
  });

  it.each([
    ["an empty object", {}],
    ["ok true alone", { ok: true }],
    ["no message_id", { ok: true, to_id: "abc" }],
    ["message_id as text", { ok: true, to_id: "abc", message_id: "7" }],
    ["to_id as a number", { ok: true, to_id: 1, message_id: 7 }],
    ["ok false without an error", { ok: false }],
    ["ok false with an error object", { ok: false, error: { code: 1 } }],
    ["an array", []],
    ["null", null],
    ["a string", "ok"],
    ["undefined", undefined],
  ])("unknown (%s): neither sent nor refused", (_name, r) => {
    expect(sendAnswerState(r)).toBe("unknown");
  });
});

describe("cli send: the text of a failure (#36)", () => {
  it("requestSent true: SEND_UNCONFIRMED, with the cause, and says it was not resent", () => {
    const t = sendFailureText(Object.assign(new Error("Broker error (/send-message): 500 x"), { requestSent: true }));
    expect(t).toMatch(/^SEND_UNCONFIRMED: /);
    expect(t).toContain("Broker error (/send-message): 500 x");
    expect(t).toContain("it was not resent");
  });

  it.each([
    ["requestSent false", Object.assign(new Error("connect ECONNREFUSED"), { requestSent: false }), "connect ECONNREFUSED"],
    ["no requestSent (a 4xx refusal)", new Error("Broker error (/send-message): 403 no"), "Broker error (/send-message): 403 no"],
    ["requestSent that is not the boolean true", Object.assign(new Error("e"), { requestSent: "true" }), "e"],
    ["not an Error", "plain", "plain"],
  ])("%s: the cause as it is, not SEND_UNCONFIRMED", (_name, e, text) => {
    expect(sendFailureText(e)).toBe(text);
  });
});
