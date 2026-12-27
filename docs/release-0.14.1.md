# リリース 0.14.1（@unagents/messenger-core と @unagents/messenger-nuxt を出す）

0.14.1 は 0.14.0 の直しの版。`@unagents/messenger-core` 0.14.1 と `@unagents/messenger-nuxt` 0.14.1 を一緒に npm に出す（nuxt は core 0.14.1 に普通の依存として頼る）。broker は 0.13 以降が要る（0.14.0 と同じ。0.12 の broker では `connect` が `BROKER_TOO_OLD` で失敗する）。公開の承認: 2026-12-11、利用者の返事「出せ」で、core と nuxt の 0.14.1 の公開を承認。

## 版

- `packages/core`・`packages/nuxt` の `version` を 0.14.1。nuxt の dependencies の `@unagents/messenger-core` も `"0.14.1"`。
- `packages/core/src/version.ts` の `VERSION` を 0.14.1。
- client は出さない。ただし `packages/client/test/version.test.ts` が core と client の `VERSION` の一致を確かめ、client の devDependencies が workspace の core を指す為、`packages/client` の `version`・`version.ts`・devDependencies の core も 0.14.1 にした（0.14.0 と同じ扱い）。
- broker・protocol・cli・native の版は変えない。

## 直した事

- error の文の形: error の文が `<CODE>: …` で始まる様に揃えた（`attach` の `MCP_ALREADY_CONNECTED` など）。
- TypeError から CodedError へ: 公開の method が投げる error を全て `CodedError` にした。前に `TypeError` を投げていた所（引数の型・値の誤り、未知の event 名の `on`）は `CodedError`（code `INVALID_ARGUMENT`）になった。`instanceof TypeError` で見ている取り込む側は `code` で見る。
- 新しい code: `INVALID_ARGUMENT`（引数の誤り）、`REQUEST_FAILED`（broker が code を付けずに断った・要求が失敗した）。
- 2 回目の `connect()`: 起動の最中に呼ぶと、最初の呼び出しと同じ Promise を返す。
- `connect()` の最中の `close()`: `connect()` が `ABORTED` で終わる。
- ping の保留の上限: `attach` の channel の確認の前に届いた ping を 100 件まで保留する（確認の後に書く）。
- R1（独立 review）の直し: 配り直しは 1 回目の pass から失敗した所で止める（後ろの message は先に配らない）。`new AgentMessenger` の option の誤り（`instanceId` の範囲など）は `RangeError` でなく `CodedError`（`INVALID_ARGUMENT`）。broker の切り替え（`carryOver`）で配り直しの待ちを空にする。`toCoded` は core・broker の code に無い `code`（Node の `ECONNREFUSED` など）を `UNKNOWN` にする。camelCase の `getProtocol` を `connect()` の前に呼ぶと `NOT_CONNECTED`（snake と同じ）。
- 配り直しの間: handler が失敗した message の配り直しの間を 1・2・4・8・16・30 秒にした（その後は 30 秒）。poll では早く配り直さない。後ろの message も、その配り直しまで待つ（順序を保つ）。配り直しは core の inbox の handler（`AgentMessenger` / core の `createMessengerClient`）の動き。stdio の本体（`messenger-client`）は inbox の handler を使わず、動きは 0.14.0 と同じ。

## 0.14.0 から変わらない事（仕様の外。0.14.x の候補）

- `close()` の後の `set_name` と `set_broker` が error 無しで resolve する。
- `set_name(5)` の error の文が `got undefined` になる（`got number` ではない）。
- `set_broker(5)` が error にならず `{url:null}` を返す。
- `on("state", 5)` と `onMessage(5)` が、handler が関数かを確かめない。
- `attach(null)` と `attach({})` が `MCP_ALREADY_CONNECTED` になる。

- handler が失敗している最中に broker を切り替えると、retryWait の掃除の後に失敗した id が足される（`inbox.ts:292-300` 付近。switchCount の確かめが後ろに在る）。新しい broker に同じ id の message が来ると、retry の timer（最大 30 秒）まで止まる。message は失われず、順も崩れない。
- `protocol-error.ts` の `toCoded` の comment は「cause keeps the original」と書くが、元の error に cause が在る時だけ引き継ぎ、元の error 自体は cause にならない。

## 既知の事: broker の揺れる test

- `packages/broker/test/envelope.test.ts > mesh carries the envelope > a message sent on one broker reaches the peer of the other with its envelope` が、203 の確かめで 2 回のうち 1 回落ちた（17ms）。
- broker の src は 0.14.0 から変わっておらず、今回は broker を出さない。
- 202 で単独で 20 回続けて回した（`npx vitest run test/envelope.test.ts -t "<test の名前>"`）: 通った 20 回、落ちた 0 回。202 では再現しなかった。原因は未調査（203 での再現は未確認）。

## 足した test

`it(` で数えて 40（`spec-methods` 14・`spec-events` 13・`spec-registration` 5・`spec-connection`（core）8）。R1 の直しで `packages/core/test/review-r1.test.ts` に 11 件（配り直しの順 1・constructor の `INVALID_ARGUMENT` 6・`carryOver` の待ち 1・`toCoded` と camelCase の `getProtocol` 3）。merge の後、`spec-events` の「未知の event 名で `on`」の期待を `TypeError` から `INVALID_ARGUMENT` の `CodedError` に合わせた。

## README で足した節

- core の README: 出来事・channel の節（ping の保留と配り直しの間）、error の節（`INVALID_ARGUMENT`・`REQUEST_FAILED`、`TypeError` から `CodedError` への変化、2 回目の `connect()` と `close()` の動き）、他に 0.14.1 までに足した節。
- nuxt の README: 8 行の追記。

## 確かめ（2026-12-06、`release/0.14.1`、R1 の直しの後にやり直し）

- `npm ci`・`npm run build`: 通った。
- test を 2 回続けた: core 103、client 426、broker 171、nuxt 78。2 回とも全て通った（落ちた test は無い）。
- `npm run typecheck`: 通った。
- `node scripts/e2e-mcp.mjs --no-native`: 97 passed, 0 failed。golden（`packages/client/test/fixtures/stdio-surface.json`）は不変。
- e2e（bun 1.4.5。feature/e2e-matrix の `e2e-mcp.mjs`）: 103 passed, 0 failed。
- nuxt の e2e（bun を含む）: 14 passed。
- `core-release-check.mjs`: 39 passed, 0 failed。`nuxt-release-check.mjs`: 30 passed, 0 failed。
- tarball（`release-0.14.1/`）:
  - `unagents-messenger-core-0.14.1.tgz` shasum 3d9019efffa00d86d8242bfba03e44cc356e44d8、19 files
  - `unagents-messenger-nuxt-0.14.1.tgz` shasum b51e6f68a1ec05aadba1c245d080ec72bd8d6354、21 files
