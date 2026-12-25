# リリース 0.14.5（protocol・broker・core・nuxt）

broker の開封確認（read receipt）と宛先なしの通知の追加。出す物: protocol・broker・core・nuxt の 0.14.5。client（stdio）・native 2 種・cli は出さない（0.13 以降の stdio の client は公開しない決定）。client 系の 0.12.5 の線（release/0.12.5）は触らない。publish は済んだ（下の「公開の結果」）。master への取り込みはこの記録の commit の後。

## 公開の承認

- 2026-12-26 利用者の指示。原文「リリース作業して」。

## 出す物と版

- 土台: master 6da675d5f53ddfedfdd450aac5dbb639f867eb6d（release 0.14.4）+ 開封確認の実装 + version を上げる commit。
- 実装は develop（0.12.2 の線）の PR #5・#6（Gitea）で入れた物を、master（0.14.4）の構造に載せ直した。develop は master より古く、そのまま merge はできない。
- protocol・broker・core・nuxt を 0.14.5 に上げた。src の変更は broker（`config.ts`・`handlers.ts`・`index.ts`・`state.ts`）と版の定数（core の `version.ts`）。protocol・core・nuxt の実装は変えていない。
- 依存: broker・core の protocol、nuxt の core・broker（dev）、cli の protocol（workspace を指す）を `"0.14.5"`。lock file は版の行だけ合わせた（13 行）。
- 0.14.4 と同じ流儀で、client は test（core の VERSION と一致を見る）のため package.json・`version.ts` を 0.14.5 にしたが、出さない。native 2 種と cli の version は変えない。
- docs/core-release.md・docs/nuxt-release.md・scripts/nuxt-release-check.mjs の版の記述を 0.14.5 に合わせた。

## tarball（`npm pack --dry-run`、shasum は sha1。publish 前の値）

- protocol: unagents-messenger-protocol-0.14.5.tgz、fe658d2cafb04904c45c4dedd62c74f1842f792d（file 4）
- core: unagents-messenger-core-0.14.5.tgz、b2fd6282c91ff84a6e4e35c6158ac9f03d8c6484（file 19）
- broker: unagents-messenger-broker-0.14.5.tgz、b447156a874c5d20cd363ba795c0b19ecf75246a（file 8）
- nuxt: unagents-messenger-nuxt-0.14.5.tgz、2f201ce869cdc9d102fe9c60083c86e6f9463152（file 21）
- 同梱物の file 数は 0.14.4 と同じ。

## 変更内容

- 開封確認: broker は未開封の pull の message を `AGENT_MESSENGER_RECEIPT_INTERVAL_MS`（既定 60000）ごとに確かめ、宛先へ開封依頼を送る。`AGENT_MESSENGER_RECEIPT_MAX`（既定 5）回送り、さらに 1 間隔たっても未開封なら、送り手へ未開封を 1 回知らせる。間隔 `0` で止まる。追跡は state の file の `receipts`。
- 宛先なし: `/send-message` の宛先に当たる peer が無い時、`ok: false` に加えて送り手へ知らせる。宛先が外れて未確認の message を捨てた時も、送り手ごとに 1 通知らせる（名前の在る peer 宛ては held に残るので、対象は名前の無い peer 宛て）。
- broker 自身の通知は `from_id` が `broker` の push の message。
- 詳しくは [`broker-operations.md`](broker-operations.md) の「開封確認と宛先なしの通知（0.14.5）」、環境変数は [`setup.md`](setup.md)。
- 試験: `packages/broker/test/receipt.test.ts`（新規）。`packages/client/test/library.test.ts` は宛先なしの通知を受け取る分を直した。

## 互換

- wire の形（route・message の field）は変えていない。state の file に `receipts` が増える（無い file も読める。0.14.4 に戻すと `receipts` は読まれずに落ちる）。
- 0.14.4 までの broker から変わる動き: 宛先の無い送信と、未開封の pull に対して、broker から push の通知が届く。止めるには `AGENT_MESSENGER_RECEIPT_INTERVAL_MS=0`（宛先なしの通知は止まらない）。

## 確かめ（darwin-arm64、node v24.16.0）

- `npm ci`・`npm run build`・`npm run typecheck`: 通った。
- `npm test`: protocol 44、core 113、client 439、broker 233、nuxt 78、cli 36（計 943）。全て通った。
- `node scripts/nuxt-release-check.mjs`: 30 passed, 0 failed（node v24.16.0・bun 1.5.0）。
- していない: 常設 broker への配備、実 client（Claude Code）での通知の表示、mesh 構成（複製 peer 宛て、送り手が別 broker の時）、linux での試験。

## 出し方（実施済み）

- 出す順は protocol → core → broker → nuxt。`npm publish <tarball>` を 1 つずつ。tag（dist-tag）は付けない。
- 出した後に `npm view <名> dist-tags`・`npm view <名>@0.14.5 dist.shasum` で確かめる。

## 戻し方

- `npm dist-tag add <名>@0.14.4 latest`（4 つとも）。unpublish は原則使わず `npm deprecate` で知らせる。

## 公開の結果

- 2026-12-25 17:31Z（publish の log の時刻）に利用者の Mac から user tamamushi で publish した。17:35Z に 4 つとも registry に現れた（17:34:25Z の照会ではまだ無かった）。Mac の npm は 11.13.0。OTP は求められなかった。
- protocol・core・broker・nuxt（@unagents/messenger-）の 4 つとも exit 0。registry の dist.shasum が記録の sha1 と一致した。tarball の URL は 4 つとも HTTP 200。
- tag なしで出したので、4 つとも latest が 0.14.5 になった。protocol と broker の release-0.12 は 0.12.4 のまま。
- していない: 常設 broker の更新、実 client での通知の表示の確かめ。
