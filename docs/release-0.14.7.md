# リリース 0.14.7（protocol の道具、issue #52）

protocol の主体が message に載せた道具を、受け手の session に自動で出す仕組み（issue #52、PR #53）を入れた版。protocol・core・broker・nuxt を npm へ publish し、client は tarball を private に配布し、常設の broker 2 台（202 mini10、210 air-7）を 0.14.7 に入れ替えた（2026-12-30 UTC、2026-12-31 JST）。その後、利用者の答えを受けて、master への取り込み・tag v0.14.7・GitHub の Release・develop へ戻す事を行った（2026-12-31 06:09〜06:10Z。下の「master・tag・GitHub の Release・develop」の節）。

## 承認

- 依頼元の session `board-design-wgy`（agent-messenger の peer、id 4fdn6vcr）が中継した利用者の答え。
  - npm への publish と client の tarball の private 配布: 利用者の原文「おｋ」。範囲は「0.14.7 として protocol・broker・core・nuxt を npm へ publish、client は tarball の private 配布」。
  - 常設の broker の入れ替え: 利用者の原文「反映おｋ」。
- tag・master への取り込み・GitHub の Release と、`release/0.14.7` を develop へ戻す事: 上の 2 つの承認の範囲には入っていなかったので、`board-design-wgy` へ聞いた。`board-design-wgy` が中継した利用者の答えは原文「ok」（両方を行う）。

## 出す物と版

- npm へ出した物: `@unagents/messenger-protocol`・`@unagents/messenger-core`・`@unagents/messenger-broker`・`@unagents/messenger-nuxt` の 0.14.7。
- private に配布した物: `@unagents/messenger-client` 0.14.7 の tarball。npm には出していない。
- source: branch release/0.14.7 の commit 16d07cf（`release 0.14.7: protocol tools on notices (#52), bump protocol/broker/core/client/nuxt`、tree dd918a4）。出した tarball 5 つは、この commit から作り直した物と sha256 が一致した。この commit より後に同じ branch へ入る commit は文書だけの変更。
- 土台: develop 7518e47（PR #53 の merge commit）。publish の時点では release/0.14.7 は develop より先で、develop へは戻していなかった（その後 develop へ戻した。下の「master・tag・GitHub の Release・develop」の節）。
- 版上げの範囲は release 0.14.6 と同じ 12 ファイル: 6 package（protocol・broker・core・client・nuxt・cli）の package.json、core と client の `version.ts`、package-lock.json、scripts/nuxt-release-check.mjs、docs/core-release.md、docs/nuxt-release.md。
- cli（`@unagents/messenger` 0.13.1）は依存の版を上げただけで、出していない。

## tarball

| package | 大きさ | file | sha1（registry の dist.shasum と一致） | sha256 |
|---|---|---|---|---|
| protocol | 27295 B | 4 | 8881d087d2a23c5f0451c94978bad6a384915880 | 801b0c7fc30b42d0abdfa76a97104fe487a7ccc5162b2f9ce49bd83118ef4f81 |
| core | 118146 B | 19 | ad3433df039c5e82d23ea7d1ee353315d9f3217c | 2be496d265701980f9ccf107d259e788f80f9d714f5c25734836d24e58486677 |
| broker | 32546 B | 8 | 6a8058a157b3a3d848286a58e6399b276ff99b35 | f023d4f7f026bbe2aa286e34ca892548f1997cad999fbb787e157308c400b940 |
| nuxt | 13083 B | 21 | 68c87726b0931ac08a653c6370a842d1842c492b | b9d6015f5200a2d4c10b9d17283d81c2a5b70069d446a123d9bdd0526d6cf08d |
| client（private 配布。registry には無い） | 104485 B | 18 | 2fdaabf28d0ab0d303e56e5f372819e1de58dd7a | e71ec699e67843d3427bbc66e456f7b32cba588447f319f40d8cdcaa51d1a1c1 |

- 依存: protocol・core・client は dependencies なし。broker は protocol 0.14.7 と consola・defu・h3・listhen。nuxt は core 0.14.7 と `@nuxt/kit`。

## 公開の結果（npm）

- 2026-12-30 22:49Z（publish の log の時刻）に利用者の Mac から user tamamushi で、protocol → core → broker → nuxt の順に `npm publish <tarball> --access public` を 1 つずつ行った。4 つとも exit 0。dist-tag は指定していない。
- 出した 20 秒後の照会では registry はまだ 0.14.5 だった。22:52Z の照会で 4 つとも 0.14.7 が現れ、`dist.shasum` が上の sha1 と一致した。tarball の URL は 4 つとも HTTP 200。
- 4 つとも latest が 0.14.5 から 0.14.7 になった。protocol と broker の release-0.12 は 0.12.4 のまま。
- 0.14.6 は npm に無い（0.14.6 は client の private 配布だけだった）。

## client の tarball の置き場

- 202（mini10）の `~/messenger-releases/0.14.7/` に `unagents-messenger-client-0.14.7.tgz`・`SHA256SUMS`・`SOURCE` を置いた（0.14.6 と同じ形。directory は 700、file は 600）。置いた後に取り直した tarball の sha256 は上の値と一致し、置き場での `sha256sum -c SHA256SUMS` は OK。
- 公開 npm には無い。`npm install @unagents/messenger-client@0.14.7` では取れない。使う時は sha256 を上の値と照合する。または commit 16d07cf から `npm ci`・`npm run build`・`npm pack`（packages/client）で作る。
- 0.14.6 の置き場に在る `acceptance/`（隔離受け入れの記録）に当たる物は、0.14.7 には無い（受け入れの実行をしていない）。

## 常設の broker の入れ替え

- 2 台とも systemd の user unit `agent-messenger-broker.service` の `Environment=AGENT_MESSENGER_BROKER_SPEC=` を 0.14.5 から 0.14.7 に変え、`systemctl --user daemon-reload` と `restart` を行った。変える前の unit は同じ directory の `agent-messenger-broker.service.bak-0.14.5` に写した。
- 210（air-7）: 2026-12-30 22:53:49Z に起動。`/health` が 0.14.5 を返さなくなってから 0.14.7 を返すまで約 4.0 秒。
- 202（mini10）: 210 の結果を確かめた後に同じ手順で行った。同じ測り方で約 3.0 秒。
- 入れ替え後の `/health`（2026-12-30 22:58Z ごろの読み取り）: 2 台とも `version` 0.14.7、`features` は `events`・`envelope`・`protocol-notice`、`mesh` true、`peers` 38（210 の入れ替え前も 38）。
- 稼働中の client は入れ替えていない。再接続は各 client の既存の動きに任せた。client ごとの再接続の確かめはしていない。

## 変更内容（0.14.6 から）

- protocol の道具（issue #52、PR #53）。流れ・項目の形・道具の名前・出る host・古い物が混ざった時の動きは [`protocol-and-library.md`](protocol-and-library.md) の「protocol の道具」の節。
  - protocol: 封筒の `tools`、通知の `protocol`、`/health` の feature `protocol-notice`。
  - broker: 道具つきの message の通知に `protocol: { name, version?, subject_id, subject_name }` を付ける。道具の定義は取りに行かず、運ばない。
  - core: `protocol-toolset.ts`（新規）、`AgentMessenger` の `serveProtocolTools`・`sendProtocolEvent`、受け手の側の `list`・`call` のやり取りと知らせの保留。
  - client: stdio の host が protocol の道具を `tools/list` に足し、`notifications/tools/list_changed` を出す。web host（HTTP）には出ない。
- 試験の追加: `packages/broker/test/protocol-notice.test.ts`、`packages/protocol/test/protocol-notice.test.ts`、`packages/core/test/protocol-toolset.test.ts`、`packages/client/test/protocol-tools-stdio.test.ts`・`protocol-tools-redeliver.test.ts`・`protocol-tools-real.test.ts`。
- 0.14.5 の broker から変わる動き: 道具つきの message の通知の行に `protocol` が増える。0.14.6 までの client はこの項目を読まず、今までと同じ未読の知らせになる（0.14.6 の `decodeEvent` の code を読んで確かめた事で、古い client を実際に動かす test は無い）。
- 入れていない物: PR #53 の review の minor（D・E・G・H と test の不足）は issue #54。issue #52 の範囲の外（自分から主体へ話しかける側に道具を出す道、同じ protocol の主体が複数 在る時の組と宛先、`check_messages(protocol)`、なりすましの対策）。

## 確かめ（darwin-arm64、node v24.16.0、npm 11.13.0）

- 版上げ後の作業ツリー（commit 16d07cf と同じ内容）で `npm ci`・`npm run build`・`npm run typecheck`・`npm test` は終了コード 0。
- `npm test` の件数（全て通った）: broker 285（22 file）、cli 55（4）、client 607（76）、core 350（37）、nuxt 81（10）、protocol 55（5）。計 1433。
- `node scripts/core-release-check.mjs`: `CORE RELEASE CHECK OK: 39 passed, 0 failed`。
- `node scripts/nuxt-release-check.mjs`: `NUXT RELEASE CHECK OK: 30 passed, 0 failed`。
- 確かめていない事:
  - 常設の broker と実 client（Claude Code など）での、protocol の道具の表示と呼び出し。
  - 0.14.7 の client の tarball を host に入れての受け入れ。
  - mesh 越し（主体と受け手が別の broker）の protocol の通知。
  - linux・Windows での試験。
  - 入れ替えの後の、client ごとの再接続と未読の引き継ぎ。

## 戻し方

- 常設の broker: 各 host で `agent-messenger-broker.service.bak-0.14.5` を unit へ写し戻し、`systemctl --user daemon-reload` と `restart`。0.14.5 に戻すと、道具つきの message の通知に `protocol` が付かなくなり、`sendProtocolEvent` は `BROKER_TOO_OLD` で断る。
- npm: `npm dist-tag add <名>@0.14.5 latest`（4 つとも）。unpublish は原則使わず `npm deprecate` で知らせる。
- 版上げ: 16d07cf は master（7dff707）・develop（70bee53）・tag v0.14.7 に入っている。取り消すなら各 branch の上で `git revert` する（force push なし）。
- master への取り込み: master 上で `git revert -m 1 7dff707`（force push なし）。
- develop へ戻した merge: develop 上で `git revert -m 1 70bee53`（force push なし）。
- tag v0.14.7: remote（Gitea。GitHub は Gitea の後に同じになる）と local から消す。GitHub の Release は `gh release delete v0.14.7`（tag は残る）。

## master・tag・GitHub の Release・develop（2026-12-31 06:09〜06:10Z）

- 形は 0.14.5 と同じ: master に `Merge branch 'release/0.14.7'` の merge commit を作り、その commit に注釈つきの tag を打った。merge commit は `git commit-tree` で作った（`main`・`develop` の worktree は触っていない）。
- 前提: release/0.14.7 の head 5ae29e7 は master 27c509c と develop 7518e47 の両方を含んでいた。版上げ 16d07cf の後の差分は docs の 3 ファイルだけ。
- master: 7dff7073b2446c6c21d5b6e7149e85df44bc332e（親は 27c509c と 5ae29e7、tree 23628e8 は 5ae29e7 と同じ）。
- tag: `v0.14.7`（注釈つき、文は `agent-messenger 0.14.7`、tag の object 6d38ef2c7783f6e081ebd217fe10c1bb1b797c66）が 7dff707 を指す。
- develop: 70bee5323ce900eee67d67f2d2c07bf255c5ecdc（`Merge branch 'master' into develop (release 0.14.7)`、親は 7518e47 と 7dff707、tree は同じ 23628e8）。
- push: 3 つとも `origin`（Gitea）へ force なしで送った。40 秒後の読み取りで GitHub の master・develop・tag も同じ SHA。branch の数は Gitea・GitHub とも 101。
- GitHub の Release: https://github.com/unagents/agent-messenger/releases/tag/v0.14.7 （題 `agent-messenger 0.14.7`、publishedAt 2026-12-31T06:10:16Z、draft でも prerelease でもない、添付 0）。この repo で初めての Release。client の tarball は載せていない。本文から張った docs の 2 つの URL は HTTP 200。
- この節を足した文書の commit は tag v0.14.7 より後で、master には入っていない（release/0.14.7 と develop に在る）。
- PR #53 の merge: develop 上で `git revert -m 1 7518e47`（force push なし）。
