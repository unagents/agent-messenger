# リリース 0.13.1（push の本文の長さの上限）

0.13.0 からの変更。基本の流れ（tarball 作成・publish の順序・broker 切替・ロールバック）は `docs/release-0.13.0.md` と同じ。

## 変更点

- `send_message` の `delivery: "push"` の本文を 50 文字までにした。数え方は Unicode の code point（`[...body].length`。surrogate pair の絵文字は 1 文字）。50 文字ちょうどは届く。
- 51 文字以上の push は broker の `/send-message` が `200 {ok:false, code:"PUSH_BODY_TOO_LONG", error}` で断る。何も保存せず、何も届けない。pull に落とさず、切り詰めない。
- error の文: `PUSH_BODY_TOO_LONG: push body is <N> characters, over the limit of 50. Send it with delivery "pull", or shorten it to 50 characters or less.`
- 0.13.1 の client（library の `send` と stdio の `send_message`）は、broker に送る前に同じ code と文で断る（古い broker に繋いでいても断れる）。library は `Error`（`message` は `Failed to send: <error>`、`code` は `PUSH_BODY_TOO_LONG`）を投げ、道具は `isError` の結果に `Failed to send: <error>` を返す。broker が断った時も同じ文をそのまま出す。
- 数えるのは broker に送る本文。相手と protocol の版が合わない時に client が頭へ足す警告行（`planOutgoing`）も数に入る。
- pull には上限を置かない（今のまま）。
- 上限の値と code は `@unagents/messenger-protocol` の `PUSH_BODY_MAX_CHARS` / `PUSH_BODY_TOO_LONG` / `pushBodyError`。client は既存の方針どおり `src/constants.ts` に写しを持ち、test で一致を確かめる。

## 互換の無い変更

- 51 文字以上の push は断られる。今まで届いていた長い push は、pull で送り直す必要がある。
- 古い library 0.10.0 など、送る前の確かめを持たない送る側では、0.13.1 の broker に繋ぐと `send` が `Failed to send: PUSH_BODY_TOO_LONG: …` で失敗する。

## 既知の残り

- broker 間の受け口（mesh の `/mesh/sync` と fallback の `/relay-messages`）は変えていない。古い broker が受けて保存した 51 文字以上の push は、0.13.1 の broker にも確かめ無しで入り、受ける側の会話に全文が入る。
