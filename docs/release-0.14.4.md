# リリース 0.14.4（protocol・broker・core・nuxt）

汎用 protocol の互換性試験の追加（#1、PR #2）。実装変更なし。出す物: protocol・broker・core・nuxt の 0.14.4。client（stdio）・native 2 種・cli は出さない（0.13 以降の stdio の client は公開しない決定）。client 系の 0.12.5 の線（release/0.12.5）は触らない。publish はまだしていない。

## 公開の承認

- 2026-12-21 利用者の指示。原文「マージしてリリースまでやれや！！」。

## 出す物と版

- 土台: GitHub の master 4347fe03a9fbff868fa1a35b26821a689f2e7531（PR #2 の merge commit）+ version を上げる commit。
- protocol・broker・core・nuxt を 0.14.4 に上げた。src の変更は版の定数（core の `version.ts`）のみ。
- 依存: broker・core の protocol、nuxt の core・broker（dev）、cli の protocol（workspace を指す）を `"0.14.4"`。lock file を合わせた。
- 0.14.3 と同じ流儀で、client は test（core の VERSION と一致を見る）のため package.json・`version.ts` を 0.14.4 にしたが、出さない。native 2 種と cli の version は変えない。
- docs/core-release.md・docs/nuxt-release.md・scripts/nuxt-release-check.mjs の版の記述を 0.14.4 に合わせた。

## tarball（`npm pack --dry-run`、shasum は sha1。publish 前の値）

- protocol: unagents-messenger-protocol-0.14.4.tgz、dd79653cff0038a7ddf9b7293882becd604025a7（file 4）
- broker: unagents-messenger-broker-0.14.4.tgz、9a3bf0a04f305c0dce51b1484396bdce4d6993ca（file 8）
- core: unagents-messenger-core-0.14.4.tgz、386af906a67ac17d6f7e4f8fd4baf5cc2eabe051（file 19）
- nuxt: unagents-messenger-nuxt-0.14.4.tgz、7d4e7812afa3fa2c19da2aeb2a683f66e7b25b2b（file 21）
- 同梱物の file 数は 0.14.3 と同じ。

## 変更内容

- 汎用 protocol の互換性試験の追加（#1、PR #2）。実装変更なし。

## 確かめ（linux-x64、node v22.22.2）

- `npm run build`・`npm run typecheck`: 通った。
- `npm test`: protocol 44、core 113、client 439、broker 225、nuxt 78、cli 36（計 935）。全て通った。

## 出し方（未実施）

- 出す順は protocol → core → broker → nuxt。`npm publish <tarball>` を 1 つずつ。tag（dist-tag）は付けない。
- 出した後に `npm view <名> dist-tags`・`npm view <名>@0.14.4 dist.shasum` で確かめる。

## 戻し方

- `npm dist-tag add <名>@0.14.3 latest`（4 つとも）。unpublish は原則使わず `npm deprecate` で知らせる。
