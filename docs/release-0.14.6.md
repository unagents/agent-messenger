# リリース 0.14.6（client の private 配布のみ）

client の引継ぎ停止（close handover、Issue #9、PR #10）を入れた版。client の tarball を private に配布した（2026-12-29）。tag v0.14.6、公開の Release、npm publish は行っていない。

## 承認

- 2026-12-29 の指示。範囲は private 配布まで。この repo は公開のため、tag・公開の Release・npm publish は行わない。client 以外の package は今回の範囲外。

## 出す物と版

- 配布した物: `@unagents/messenger-client` 0.14.6 の tarball（private 配布）。
- source: branch release/0.14.6 の commit 684bde8（`release 0.14.6: close handover option (SIGUSR2 on the web host), bump protocol/broker/core/client/nuxt`）。配布した tarball はこの commit から作った。この commit より後に同じ branch へ入る commit は文書だけの変更で、tarball の中身は変わらない。
- 土台: develop 2033e23（PR #10 の merge commit）。v0.14.5 は develop の祖先。
- 版上げの範囲は release 0.14.5 と同じ 12 ファイル: 6 package（protocol・broker・core・client・nuxt・cli）の package.json、core と client の `version.ts`、package-lock.json、scripts/nuxt-release-check.mjs、docs/core-release.md、docs/nuxt-release.md。
- protocol・broker・core・nuxt・cli は版の数字を 0.14.6 に上げただけで、配布も公開もしていない。

## tarball

- client: unagents-messenger-client-0.14.6.tgz、96461 B、file 18、dependencies なし。
  - sha256 0c9be4ecc66053129a143bbf88bb54a5a395fb312f8430f23ed7e38def1f3f92
  - sha1 6761395f0cfdb4a6134de6777b4dde241d2f9fad
- 684bde8 から作り直した tarball と、配布先から取り直した tarball の sha256 は上の値と一致した。

## 利用条件

- 公開 npm には無い。`npm install @unagents/messenger-client@0.14.6` では取れない。
- 使う時は、配布された tarball の sha256 を上の値と照合する。または commit 684bde8 から `npm ci`・`npm run build`・`npm pack`（packages/client）で作る。
- 引継ぎ停止の `SIGUSR2` は win32 では登録されない。
- 引継ぎ停止の手順と条件は [`broker-operations.md`](broker-operations.md) の「引継ぎ停止」の節。

## 変更内容（0.14.5 から）

- 引継ぎ停止（PR #10）: client の web host は `SIGUSR2` で broker へ unregister を送らずに終わる。`SIGINT`・`SIGTERM` は従来通り。同名で起動した後継が broker 上の同じ id・未読・購読を引き取る。
- src の変更: `packages/core/src/messenger.ts`、`packages/client/src/web.ts`、`packages/client/src/hosts/web.ts`。broker の src は変えていない（引き取りは broker の既存の処理 `FAST_TAKEOVER_MS`）。
- 試験の追加: `packages/client/test/close-handover.test.ts`、`close-handover-mesh.test.ts`。
- v0.14.5 から develop に入っている他の merge（#5〜#8、#49）も含む。

## 確かめ

- 684bde8 から（node v24.16.0、npm 11.13.0）: `npm ci`・`npm run build`・`npm run typecheck`・`npm test`・`npm pack` は終了コード 0。test の件数を読み取れたのは client 597、core 339、nuxt 81、protocol 44。broker と cli の件数は読み取っていない。
- 引継ぎ停止の隔離試験（版上げ前の 277d224、loopback の専用 broker）: 旧側 0.14.4 の `web.mjs` は `SIGUSR2` で終了し登録は残った。後継は 712 ms で同じ id。購読 1 件維持、再 verification なし。受理 4 件に重複なし。
- 0.14.6 の tarball の隔離受け入れ（linux、loopback だけの専用 broker 0.14.5 と専用の state）: 起動、webhook の購読 1 件、pull 1 件の配送を確かめた。署名の検証失敗は 0。
- 確かめていない事: 稼働中の実 host の切替、0.14.6 の tarball での `SIGUSR2`（引継ぎ停止は上の 277d224 の試験だけ）、複数購読、mesh 越し。

## 戻し方

- 版上げ: release/0.14.6 は専用の branch で、develop と tag には入っていない。取り消すなら branch の上で 684bde8 を `git revert` する（force push なし）。
- PR #10 の merge: develop 上で `git revert -m 1 2033e23`（force push なし）。
