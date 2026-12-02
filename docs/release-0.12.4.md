# release 0.12.4 (push body limit)

Based on v0.12.3. Only `@unagents/messenger-protocol` and `@unagents/messenger-broker` are versioned 0.12.4 (the broker depends on protocol 0.12.4); the other packages stay 0.12.3.

## What changes

Only `packages/protocol` and `packages/broker`. The client, tools and nuxt are unchanged.

- protocol: `PUSH_BODY_MAX_CHARS = 50`, `PUSH_BODY_TOO_LONG`, `countChars()`, `pushBodyError()`; `SendMessageResponse` failure may carry `code: "PUSH_BODY_TOO_LONG"`.
- broker: `POST /send-message` with `mode: "push"` and a text of **51 or more** characters (Unicode code points, `[...text].length`) is refused with HTTP 200 and `{ ok: false, code: "PUSH_BODY_TOO_LONG", error }`. Exactly 50 is delivered. Nothing is stored or delivered when refused.
- pull and ping have no limit.

Note: the earlier `feature/push-body-limit` branch used 500 (refusing 501+). This release uses 50 (refusing 51+).

## Effect on senders

- 0.10.0 library senders: `send(to, text, "push")` with a text over 50 characters fails (the call throws `Failed to send: PUSH_BODY_TOO_LONG: ...`). Pull sends are not affected.
- 0.12.3 stdio `send_message`: returns an error result (`isError: true`) with text `Failed to send: <error>`. The `code` field is not shown.

## Mesh

The mesh entry points (`/mesh/sync`, `/relay-messages`) are not changed and do not refuse long push messages.
