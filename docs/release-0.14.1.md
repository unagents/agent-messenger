# リリース 0.14.1（@unagents/messenger-core と @unagents/messenger-nuxt を出す）

0.14.1 は 0.14.0 の直しの版。`@unagents/messenger-core` 0.14.1 と `@unagents/messenger-nuxt` 0.14.1 を一緒に npm に出す（nuxt は core 0.14.1 に普通の依存として頼る）。broker は 0.13 以降が要る（0.14.0 と同じ。0.12 の broker では `connect` が `BROKER_TOO_OLD` で失敗する）。公開（`npm publish`）は利用者の承認の後。tag は打っていない。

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
- 配り直しの間: handler が失敗した message の配り直しの間を 1・2・4・8・16・30 秒にした（その後は 30 秒）。poll では早く配り直さない。後ろの message も、その配り直しまで待つ（順序を保つ）。stdio の本体（`messenger-client`）にも効き、失敗した handler の配り直しは timer まで待ち、後ろの message も待つ様になった。

## 足した test

`it(` で数えて 40（`spec-methods` 14・`spec-events` 13・`spec-registration` 5・`spec-connection`（core）8）。merge の後、`spec-events` の「未知の event 名で `on`」の期待を `TypeError` から `INVALID_ARGUMENT` の `CodedError` に合わせた。

## README で足した節

- core の README: 出来事・channel の節（ping の保留と配り直しの間）、error の節（`INVALID_ARGUMENT`・`REQUEST_FAILED`、`TypeError` から `CodedError` への変化、2 回目の `connect()` と `close()` の動き）、他に 0.14.1 までに足した節。
- nuxt の README: 8 行の追記。

## 確かめ（2026-12-06、`release/0.14.1`）

- `npm ci`・`npm run build`: 通った。
- test を 3 回続けた: core 92、client 426、broker 171、nuxt 78。3 回とも全て通った（merge の直後の初回の client に 1 件落ちた（`spec-events` の未知の event 名。上の期待の合わせ直しで解決）。他に初回だけ落ちる test は無かった）。
- `npm run typecheck`: 通った。
- `node scripts/e2e-mcp.mjs --no-native`: 97 passed, 0 failed。golden（`packages/client/test/fixtures/stdio-surface.json`）は不変。
- e2e（bun。feature/e2e-matrix の `e2e-mcp.mjs`）: 103 passed, 0 failed。
- nuxt の e2e（bun を含む）: 14 passed。
- `core-release-check.mjs`: 39 passed, 0 failed。`nuxt-release-check.mjs`: 30 passed, 0 failed。
- tarball（`release-0.14.1/`）:
  - `unagents-messenger-core-0.14.1.tgz` shasum c7aea7f8d3e6bd757d67b833f7333940183ab36e、19 files
  - `unagents-messenger-nuxt-0.14.1.tgz` shasum b51e6f68a1ec05aadba1c245d080ec72bd8d6354、21 files
