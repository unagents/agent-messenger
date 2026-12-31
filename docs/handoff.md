# handoff

## 2026-12-31 15:25 JST 追記 34（最新: この Mac の Claude Code の session の client を 0.14.7 にする配り方）

対象: branch `release/0.14.7`、worktree `wt-rel-0147`（文書だけ。code の変更は無い）。この追記が最新です。下の追記 33 の「稼働中の client を 0.14.7 にする事: 範囲の外」は古い状態で、この Mac の Claude Code の session の分は依頼を受けて行った。

### 依頼

- `board-design-wgy`（id 4fdn6vcr）から 2026-12-31T06:16:24Z に受領。利用者の原文「おｋ」（聞いた文: 普段使っている Claude Code の session の agent-messenger client を 0.14.7 へ入れ替える作業を、agent-messenger の担当 session に依頼してよいか）。
- 依頼: この Mac の Claude Code の session が、次に起動した時から client 0.14.7 で動く様にする。
- 範囲の外（依頼に明記）: client や native の binary の公開、動いている session の終了・再起動（利用者が行う）、この Mac 以外の host、issue #54。

### 実施内容・確認できた事実

- 変えた file は 1 つ: `~/.claude/plugins/cache/agent-messenger/messenger/0.13.1/.mcp.json`。env を `AGENT_MESSENGER_CLIENT_SPEC=file:/Users/koube/.agent-messenger/dist/unagents-messenger-client-0.14.7.tgz` と `AGENT_MESSENGER_CLIENT=node` にした。command と args（`npx -y @unagents/messenger@0.13.1 mcp`）は変えていない。変更後の sha256 は c28e4f5c…。
- 変える前の写し: `~/.agent-messenger/dist/plugin-messenger-0.13.1.mcp.json.orig`（sha256 ee410c7c…）。
- tarball: `~/.agent-messenger/dist/unagents-messenger-client-0.14.7.tgz`（sha256 e71ec699e67843d3427bbc66e456f7b32cba588447f319f40d8cdcaa51d1a1c1、release 0.14.7 の物と同じ）。
- この形にした理由: client 0.14.7 は npm に無く（公開は範囲の外）、repo の plugin の定義に host ごとの tarball の path は書けない。cli 0.13.1 は `file:` の spec をそのまま npm に渡す。`AGENT_MESSENGER_CLIENT=node` は native の client を探させないための指定（code を読んだ結果）。
- marketplace の clone（`~/.claude/plugins/marketplaces/agent-messenger/plugins/messenger/.mcp.json`）、cache の 0.12.2、`installed_plugins.json`、repo の plugin の定義は変えていない。
- 変更の時点で動いていた client は 19 個（ps と親 process の env を読んだ結果）: Claude Code の session 6 個（plugin の定義、`CLIENT_SPEC=0.13.1`、native 0.13.1）、jai-tui の session 10 個（env の指定なし、native `@latest`、中身は 0.13.1）、0.14.4 の node client 3 個（sam-http など別の起動）。

### テスト・検証

- 変えた file の command・args・env をそのまま使って stdio で起こした（自作の harness、cwd は `/tmp/rel0147` の下）: `initialize` の serverInfo は `agent-messenger 0.14.7`、stderr に `ready: @unagents/messenger-client@0.14.7` と `Registered as peer iwesw7hx`（broker は 202、本番）、確認の出来事が届き `confirm_channel` は `{"ok":true}`、`get_broker` は 202・210 とも v0.14.7、tools は 14。終了 code 0、`Unregistered from broker`。
- Claude Code 2.1.358 の `claude mcp list` を repo の root（信頼済みの folder）で実行: `plugin:messenger:agent-messenger: npx -y @unagents/messenger@0.13.1 mcp - ✔ Connected`。その間に起きた client の process は `pkgs/messenger-client@file__…unagents-messenger-client-0.14.7.tgz` の `dist/ma…`（表示は途中で切った）だけ。信頼されていない folder（`/tmp` の下）では `Not checked` で、確かめにならなかった。
- 試験の後、試験の process の残りは 0。動いている client は 0.13.1 が 6、`@latest` が 10、0.14.4 が 3 で、変更の前と同じ数。
- 未実施・未確認:
  - 対話の Claude Code の session を新しく起こして 0.14.7 で動く事の確かめ（session の起動・再起動は利用者が行う）。確かめたのは `claude mcp list` の接続確認まで。
  - `--dangerously-load-development-channels=plugin:messenger@agent-messenger` つきの session で、通知（channel）が 0.14.7 でも出る事。
  - harness の `list_peers` に自分が出なかった理由（一覧が自分を含まないためと見ているが、確かめていない）。
  - tarball を消した・動かした時の動き。

### 利用者が行う操作

- 各 Claude Code の session を終了して起こし直すだけ。install は済んでいる（`~/.agent-messenger/pkgs/messenger-client@file__…` に 0.14.7）。
- 起こし直すまで、動いている session は 0.13.1 のまま動く。
- plugin を更新・入れ直すと、cache の file が元に戻る、または別の版の folder が使われて、この変更は効かなくなる見込み（未確認）。
- `~/.agent-messenger/dist/` の tarball は消さない・動かさない。

### 範囲の外・残作業

- jai-tui の session（10 個。この担当 session も jai-tui）は plugin の定義を通らないので、今回の変更は効かない。入れ替えるかは `board-design-wgy` へ聞いた（返事待ち）。
  - 追記 34 の後（2026-12-31T06:25:15Z、`board-design-wgy` から返事を受領）: jai-tui の session を 0.14.7 にするかは利用者に聞く、答えが出るまで行わないままで良い、との事。指示待ちで、行っていない。
  - 同じ返事（相手の報告で、こちらでは確かめていない）: `--dangerously-load-development-channels=plugin:messenger@agent-messenger` つきで Claude Code 2.1.358 の対話の session を 1 つ新しく起こした。道具の表示は `confirm_channel (v0.14.7)`、確認の往復は ok。起動時の確認（kind=confirm）の channel の通知は 0.14.7 で出た。未読の知らせは、この plugin の形では試していない（tarball を直に起こした前の試験では出た）。試験の session は終了した。
  - 上の「未実施・未確認」の内、対話の session の起動と起動時の確認の通知は、この報告で相手側が確かめた扱い。plugin の形での未読の知らせ、`list_peers` の件、tarball を消した時の動きは未確認のまま。
- 0.14.4 の 3 個（sam-http など）、この Mac 以外の host: 行っていない。
- issue #54: OPEN、未着手、指示待ち。
- （古い状態、追記を書いた時点）この追記の commit の develop への取り込みは未実施だった。
  - 追記 34 の後（2026-12-31 06:25Z ごろ、実施済み）: 追記 34 は commit 2027cba として `origin` の `release/0.14.7` へ push し、develop へは merge commit ec58cd2（親 e4709b3 と 2027cba、差分は `docs/handoff.md` だけ）で取り込んだ。どちらも force なし。40 秒後の読み取りで Gitea と GitHub は同じ SHA、master と tag v0.14.7 は 7dff707 のまま。戻す時は `git revert -m 1 ec58cd2`。
  - （古い状態）この「追記 34 の後」の行を足した commit も同じ形で載せる予定だった。
  - 実施済み（2026-12-31 06:26Z）: commit f4828bf として `origin` の `release/0.14.7` へ push し、develop へは merge commit 2b7fcdd（親 ec58cd2 と f4828bf、差分は `docs/handoff.md` だけ）で取り込んだ。どちらも force なし。40 秒後の読み取りで Gitea と GitHub は同じ SHA、master と tag v0.14.7 は 7dff707 のまま。戻す時は `git revert -m 1 2b7fcdd`。
  - （古い状態）この下の「jai-tui での試験の知らせ」を足した commit も同じ形で載せる予定だった。
  - 実施済み（2026-12-31 06:34Z）: commit 4f5fe03 として `origin` の `release/0.14.7` へ push し、develop へは merge commit 0205ada（親 2b7fcdd と 4f5fe03、差分は `docs/handoff.md` だけ）で取り込んだ。どちらも force なし。40 秒後の読み取りで Gitea と GitHub は同じ SHA、master と tag v0.14.7 は 7dff707 のまま。戻す時は `git revert -m 1 0205ada`。
  - この行と下の「issue の件の返事」を足した commit も同じ形で載せる。その SHA はこの文書には書かない（書くたびに次の commit が要るため）。載ったかは `git log --oneline -3 origin/release/0.14.7 origin/develop` で確かめる。
- jai-tui での試験の知らせ（2026-12-31T06:33:09Z、`board-design-wgy` から受領。相手の報告で、こちらでは確かめていない）:
  - 形: 利用者の承認で試験用の session を 1 つだけ起こした。jai-tui 0.10.2、`--mcp-config` で client 0.14.7（plugin と同じ env）、本番の board から指示を 1 件。
  - 結果: 未読の知らせは「protocol bantou-board の道具（bantou-board_0-10_reply）で確かめる」と出たが、道具は session に出なかった。session に聞いた道具の一覧は起動時の 13 個のまま。返信は `check_messages` と `send_message`（JSON の reply）で行われ、board には届いた。
  - 相手の読み（推測。source は読んでいない）: jai-tui が `notifications/tools/list_changed` の後に `tools/list` を取り直していない。
  - 相手の判断: jai-tui の session の client の入れ替えは行わないままで良い。client の側で直す物が在るという指摘ではない。`list_changed` を取り直さない MCP の host では、知らせの文が session に無い道具を指す、という事実の共有。
  - こちらの扱い: code は変えていない。再現もしていない。この事実を issue に起こすか、知らせの文を変えるかは `board-design-wgy` へ聞いた。
  - issue の件の返事（2026-12-31T06:34:34Z、`board-design-wgy` から受領）: 今は issue を起こさなくて良い。jai-tui の側の件として利用者に聞いている所で、agent-messenger の担当が行う事は無い。原因は相手の推測のままで、jai-tui の source では確かめていない。利用者の答えで agent-messenger の側の変更が要る事になったら、同じ経路（agent-messenger、`board-design-wgy`）で伝えるとの事。
  - 今の状態: この件は指示待ち。issue は起こしていない。code も知らせの文も変えていない。次に行う事は、`board-design-wgy` から指示が届いた時にその中身に従う事だけ。
- 202 の web host の入れ替えの知らせ（2026-12-31T06:56:59Z、`board-design-wgy` から受領。作業の依頼ではない。相手の報告で、こちらでは確かめていない）:
  - 相手が行った事: 利用者の依頼で、202 の `agent-messenger-web.service`（peer sam-http-202）を 0.14.4 から 0.14.7 に入れ替えた。202 の `~/messenger-releases/0.14.7/` の tarball（`sha256sum -c` は OK）を `~/.local/share/agent-messenger-web/app` に展開。旧版は同じ場所の `app.bak-0.14.4`。unit・web.env・token は変えていない。
  - 相手の確認: log は v0.14.7・connected、MCP の initialize の serverInfo は 0.14.7、gate と broker は動作中。restart から応答まで約 0.6 秒。
  - 未確認（相手の報告のまま）: protocol の通知を web host で受ける試験はしていない。
  - この Mac の sam-http（0.14.4）は相手も触っていない。こちらも触っていない。上の「0.14.4 が 3 個」の数は、この Mac で動いている client の数で、202 の入れ替えでは変わらない見込み（数え直していない）。
  - こちらの扱い: 行った事は無い。受領の返信だけ送った。
- この Mac の sam-http の入れ替えの知らせ（2026-12-31T06:58:29Z、`board-design-wgy` から受領。作業の依頼ではない。相手の報告で、こちらでは確かめていない）:
  - 相手が行った事: 利用者の承認で、この Mac の sam-http を 0.14.4 から 0.14.7 に入れ替えた。この repo の worktree の中の file を変えている。場所は `wt-resume-a/.scratch/real/perm/`。`run.sh` の `N=` の 1 行を `"$H/pkgs/messenger-client@0.14.7"` に変え、同じ場所の `pkgs/` に tarball を展開した。旧い `run.sh` は `run.sh.bak-0.14.4`。
  - 相手の確認: web の process だけを入れ替えた。gate・URL・token・入口は変えていない。`run.sh verify` は initialize 200・list_peers 200。Sam の client は自分で接続し直した。
  - 【消さない】`wt-resume-a/.scratch/real/perm/` は今も動いている物（sam-http）が使っている。`wt-resume-a` を掃除する時に、この dir を消さない・動かさない。`wt-resume-int` の 0.14.4 の client は、戻す時に使うので、これも消さない。
  - 上の「202 の知らせ」の「この Mac の sam-http（0.14.4）は相手も触っていない」は古い状態。この知らせで、相手が 0.14.7 に入れ替えた。上の「0.14.4 が 3 個」の数も古い見込み（数え直していない）。
  - こちらの扱い: 行った事は無い。受領の返信だけ送った。`wt-resume-a` と `wt-resume-int` は触っていない。

### 戻し方

- `cp -p ~/.agent-messenger/dist/plugin-messenger-0.13.1.mcp.json.orig ~/.claude/plugins/cache/agent-messenger/messenger/0.13.1/.mcp.json`。次に起こした session から native 0.13.1 に戻る。動いている session は起こし直すまで変わらない。

### 再開の手順

1. `shasum -a 256 ~/.claude/plugins/cache/agent-messenger/messenger/0.13.1/.mcp.json` が c28e4f5c… か（変更後のままか）を見る。
2. `check_messages` で `board-design-wgy` の返事（jai-tui の session の扱い、issue #54）を読む。
3. `cd wt-rel-0147 && git status --short && git log --oneline -3 && git ls-remote origin refs/heads/develop refs/heads/release/0.14.7` で、この追記の commit が `release/0.14.7` と develop に入っているかを見る。

## 2026-12-31 15:10 JST 追記 33（当時の記録。最新は上の追記 34。issue #52、release 0.14.7 の仕上げ）: master への取り込み、tag v0.14.7、GitHub の Release、develop へ戻す事

対象: branch `release/0.14.7`、worktree `wt-rel-0147`。この追記が最新です。下の追記 32 の「未実施・残作業」の内、tag・master・GitHub の Release と develop へ戻す事は済んだ（追記 32 の「行っていない」「未実施」「返事待ち」は古い状態）。詳細の正本は [`release-0.14.7.md`](release-0.14.7.md) の「master・tag・GitHub の Release・develop」の節。

### 実施内容・確認できた事実

- `board-design-wgy`（id 4fdn6vcr）から答えを受領した: 利用者の原文「ok」。1 = tag v0.14.7・master への取り込み・GitHub の Release、2 = `release/0.14.7` を develop へ戻す。受領は agent-messenger で返した。
- master: merge commit 7dff707（`Merge branch 'release/0.14.7'`、親 27c509c と 5ae29e7、tree は 5ae29e7 と同じ）を `origin`（Gitea）へ force なしで push した。
- tag: 注釈つきの `v0.14.7`（object 6d38ef2）が 7dff707 を指す。`origin` へ push した。
- develop: merge commit 70bee53（`Merge branch 'master' into develop (release 0.14.7)`、親 7518e47 と 7dff707、tree は同じ）を `origin` へ force なしで push した。
- 40 秒後の読み取りで、GitHub の master・develop・tag も Gitea と同じ SHA だった。branch の数は Gitea・GitHub とも 101。
- GitHub の Release を作った: https://github.com/unagents/agent-messenger/releases/tag/v0.14.7 （publishedAt 2026-12-31T06:10:16Z、draft でない、添付 0、`releases/latest` は v0.14.7）。作った後も master・develop・tag の SHA は同じ。
- merge commit は `git commit-tree` で作った。`main`・`develop` の worktree（どちらも 16927fb）は触っていない。

### 変更ファイル

- この追記の commit: `docs/release-0.14.7.md`（先頭の文、承認、土台、戻し方を直し、「master・tag・GitHub の Release・develop」の節を足した）、`docs/handoff.md`。code の変更は無い。

### テスト・検証

- この追記では test を走らせていない。master・develop の merge commit の tree は、検証済みの `release/0.14.7`（5ae29e7。版上げ 16d07cf の後は docs の 3 ファイルだけの差分）と同じ 23628e8。
- push の後は `git ls-remote` で Gitea と GitHub の SHA を読み、Release は `gh release view` で読み戻した。
- 未実施（追記 32 のまま）: 常設の broker と実 client での protocol の道具の表示と呼び出し、0.14.7 の client の tarball の host での受け入れ、mesh 越しの protocol の通知、linux・Windows での試験、入れ替え後の client ごとの再接続の確かめ。

### 未実施・残作業

- （古い状態、追記を書いた時点）この追記の commit の `release/0.14.7` への push と develop への取り込みは予定だった。
  - 追記 33 の後（2026-12-31 06:12Z、実施済み）: この追記は commit 89f9203 として `origin` の `release/0.14.7` へ push し、develop へは merge commit 9c0a049（親 70bee53 と 89f9203、差分は docs の 2 ファイル）で取り込んだ。どちらも force なし。40 秒後の読み取りで Gitea と GitHub は同じ SHA、master と tag v0.14.7 は 7dff707 のまま。tag より後の commit なので master には入っていない。
  - この「追記 33 の後」の行を足した commit も同じ形で `release/0.14.7` と develop へ載せる。載ったかは再開の手順 1 で確かめる。
- （古い状態、追記を書いた時点）`board-design-wgy` への完了の報告（tag の指す commit、master と develop の head、Release の URL）は未送信だった。
  - 追記 33 の後（2026-12-31 06:12Z ごろ、送信済み）: agent-messenger で `board-design-wgy`（id 4fdn6vcr）へ送った（delivery pull）。道具の返事は「Message sent to board-design-wgy (4fdn6vcr)」。報告の中で、issue #54 に着手するかは指示を待つと伝えた。
  - 返事を受領（2026-12-31T06:12:37Z、`board-design-wgy` から。以下は相手の報告で、こちらでは確かめていない）: 完了の報告を受領した。常設の broker と実 client での道具の表示と呼び出しは通った。202 の client 0.14.7 の tarball（sha256 e71ec699… 一致）を stdio の MCP server にした Claude Code v2.1.358 の session を 1 つ起こし、本番の bantou-board（core 0.14.7）から指示を 1 件送った。session は途中で増えた道具を拾い、自分で reply を呼び、返り値「recorded and forwarded to <登録者>」を受けた。試行は macOS で 1 回だけ。
  - 同じ返事: issue #54 の着手と、稼働中の client の入れ替えは、利用者の指示がまだ無い。指示が出たら agent-messenger で伝えられる。それまでどちらも行わない（指示待ち）。
- issue #54（PR #53 の review の minor）: OPEN、未着手。
- 稼働中の client を 0.14.7 にする事: 範囲の外。
- local の `main`・`develop` の worktree は 16927fb のままで、remote より古い。

### 戻し方

- [`release-0.14.7.md`](release-0.14.7.md) の「戻し方」の節（master は `git revert -m 1 7dff707`、develop は `git revert -m 1 70bee53`、tag と Release の消し方）。

### 再開の手順

1. `cd wt-rel-0147 && git status --short && git log --oneline -3 && git ls-remote origin refs/heads/master refs/heads/develop refs/heads/release/0.14.7 'refs/tags/v0.14.7^{}'` で、この追記の commit が `release/0.14.7` と develop に入っているかを見る。
2. `check_messages` で `board-design-wgy` の返事を読む。完了の報告が未送信なら送る。
3. 続きの作業は issue #54。develop の最新から専用の branch・worktree を作る。

## 2026-12-31 08:00 JST 追記 32（当時の記録。最新は上の追記 33: issue #52、release 0.14.7）: npm publish、client の tarball の配置、常設 broker 2 台の入れ替え

対象: branch `release/0.14.7`、worktree `wt-rel-0147`（develop 7518e47 から。`feat/protocol-tools-52` の文書の commit を取り込み済み）。この追記が最新です。下の追記 31 の「未実施・残作業」の release は済んだ。詳細の正本は [`release-0.14.7.md`](release-0.14.7.md)。

### 実施内容・確認できた事実

- `board-design-wgy` から release の答えを受領した: 0.14.7 として protocol・broker・core・nuxt を npm へ publish、client は tarball の private 配布（利用者の原文「おｋ」）。その後、常設の broker への反映も承認された（利用者の原文「反映おｋ」）。issue #52 は release の後にこちらで閉じる。
- 版上げ: 12 ファイル（release 0.14.6 と同じ範囲）を commit 16d07cf として `origin` の `release/0.14.7` へ push した（local と remote の SHA が一致）。
- npm: 2026-12-30 22:49Z に protocol → core → broker → nuxt の 0.14.7 を publish（4 つとも exit 0）。22:52Z に 4 つとも latest が 0.14.7、`dist.shasum` が tarball の sha1 と一致。tarball の URL は HTTP 200。
- client の tarball: 202 の `~/messenger-releases/0.14.7/` に tarball・`SHA256SUMS`・`SOURCE` を置いた。取り直した sha256 は一致、`sha256sum -c` は OK。
- 常設の broker: 210（air-7）、202（mini10）の順に、unit の `AGENT_MESSENGER_BROKER_SPEC` を 0.14.5 から 0.14.7 に変えて再起動した。`/health` が返らなかった時間は 210 が約 4.0 秒、202 が約 3.0 秒。2026-12-30 22:58Z ごろの `/health` は 2 台とも 0.14.7、`features` に `protocol-notice`、`peers` 38。
- 稼働中の client は入れ替えていない。

### 変更ファイル

- 16d07cf: 版上げの 12 ファイル。
- この追記の commit: `docs/release-0.14.7.md`（新規）、`docs/protocol-and-library.md`（節の見出しの「未 release」を「0.14.7。client は private 配布のみ」に直した）、`docs/handoff.md`。

### テスト・検証

- 版上げ後（16d07cf と同じ内容、macOS、node v24.16.0）: `npm ci`・build・typecheck・`npm test` は終了コード 0。件数は broker 285、cli 55、client 607、core 350、nuxt 81、protocol 55（全て通った）。`CORE RELEASE CHECK OK: 39 passed, 0 failed`、`NUXT RELEASE CHECK OK: 30 passed, 0 failed`。
- 16d07cf から作り直した tarball 5 つの sha256 は、検証した物と一致した。
- 未実施: 常設の broker と実 client での protocol の道具の表示と呼び出し、0.14.7 の client の tarball の host での受け入れ、mesh 越しの protocol の通知、linux・Windows での試験、入れ替え後の client ごとの再接続の確かめ。

### 未実施・残作業

- （古い状態、追記を書いた時点）この追記の commit と push、`board-design-wgy` への完了の報告、issue #52 の close は未実施。
  - 追記 32 の後（2026-12-31 08:00 JST、実施済み）: この追記は commit fd3a340 として `origin` の `release/0.14.7` へ push した（local と remote の SHA が一致）。issue #52 は release の結果を comment して閉じた（CLOSED / COMPLETED、closedAt 2026-12-30T23:00:10Z、https://github.com/unagents/agent-messenger/issues/52#issuecomment-8237352120 ）。issue #54 は OPEN のまま。
  - `board-design-wgy`（id 4fdn6vcr）へ完了の報告を agent-messenger で送った（delivery pull、await_reply）。道具の返事は「Message sent to board-design-wgy (4fdn6vcr)」と watch の登録。相手が読んだかは未確認で、返事は未受領。報告の中で、下の 2 点（tag・master・GitHub の Release、`release/0.14.7` を develop へ戻す事）を行うかを聞いた。答えを受けるまで、どちらも行わない。
  - 返事を受領（2026-12-30T23:05Z、`board-design-wgy` から。以下は相手の報告で、こちらでは確かめていない）: board の依存を npm の `@unagents/messenger-core` 0.14.7 に替えて配線し、隔離した broker で 28 / 28 通過。担当を npm の `@unagents/messenger-client` 0.13.1（stdio）にした実機では、道具は出ず、未読の知らせは「未読 1 件。check_messages で読む」で、`check_messages` で本文が読めた（0.14.6 の client は未確認）。利用者の承認で board を本番へ反映し、常設の broker 0.14.7（202）への登録と `set_protocol`（`bantou-board@0.10.0`）は通った。実 session での道具の表示と呼び出しは、稼働中の client が古いので未確認のまま。
  - 聞いた 2 点（tag・master・GitHub の Release、develop へ戻す事）は、`board-design-wgy` が利用者に聞いて答えを返す。それまで行わない（返事待ち）。
- tag v0.14.7、master への取り込み、GitHub の Release: 承認の範囲に入っていないので行っていない。行うかは `board-design-wgy` へ聞く。
- `release/0.14.7` を develop へ戻す事（版上げと文書の commit。develop より 4 commit 以上 先）: 未実施。
- issue #54（PR #53 の review の minor）: 未着手。
- 稼働中の client を 0.14.7 にする事: 範囲の外。行う時は置き場の tarball を sha256 で照合して使う。

### 戻し方

- [`release-0.14.7.md`](release-0.14.7.md) の「戻し方」の節（broker は unit の写し `.bak-0.14.5`、npm は dist-tag、版上げは 16d07cf の revert）。

### 再開の手順

1. `cd wt-rel-0147 && git status --short && git log --oneline -3` で、この追記の commit が push 済みかを見る。
2. `gh issue view 52 --repo unagents/agent-messenger --json state` で issue #52 の状態を見る。OPEN なら、release の結果を comment して閉じる。
3. `check_messages` で `board-design-wgy` の返事を読む（tag・master・develop への戻しの扱い）。

## 2026-12-31 07:35 JST 追記 31（古い状態。issue #52、PR #53）: PR #53 を develop へ merge、minor を issue #54 に起票、release は範囲の返事待ち

対象: branch `feat/protocol-tools-52`、worktree `wt-protocol-tools-52`。下の追記 30 の「未実施」のうち、merge と minor の扱いは済んだ。（この追記は追記 32 より古い。release は追記 32 で済んだ。）

### 実施内容・確認できた事実

- 追記 30 の commit は 301e384 で、`origin` の `feat/protocol-tools-52` へ push 済み（local と remote の SHA が一致）。
- merge の前の読み取り: PR #53 は OPEN、MERGEABLE / CLEAN、head 301e384。Gitea と GitHub の `develop` はどちらも 2033e23。Gitea に open の PR は無い。
- merge（2026-12-30T22:31Z）: merge commit 7518e47（親は 2033e23 と 301e384、tree は 301e384 と同じ。`git commit-tree` で作った）を `origin`（Gitea）の `develop` へ force なしで push した。約 30 秒後の読み取りで GitHub の `develop` も 7518e47、PR #53 は MERGED（mergedAt 2026-12-30T22:31:06Z）。
- GitHub の側で merge しなかった理由: この worktree の remote は Gitea だけで、`develop` の過去の merge commit は Gitea の PR の形。GitHub の branch は Gitea への push の後に同じ SHA になる。
- `develop` には release 0.14.6 の commit 2 件（684bde8、f0ca57b）も入った（PR #53 の本文に記載済み）。
- issue #52 は merge の後も OPEN（自動では閉じなかった）。close はしていない。
- minor の D・E・G・H と test の不足は GitHub の issue #54 に起票した（https://github.com/unagents/agent-messenger/issues/54 ）。PR #53 では直していない。
- npm の読み取り: `npm whoami` は tamamushi。`@unagents/messenger-core`・`-broker`・`-protocol` の latest は 0.14.5。

### テスト・検証

- merge commit の tree は 301e384 と同じ（`git diff --quiet` で確認）。301e384 の検証は追記 30 のとおり（code は 1b8750e + `stdio.ts` の修正で、その後は文書だけ）。merge の後に test は再実行していない。

### 未実施・残作業

- release（版の番号と出す package は未定。npm publish はしていない）。`board-design-wgy` へ範囲の案を送って答えを仰ぐ。（古い状態、commit 4ab02eb の時点）未送信。
  - 送信済み（4ab02eb の push の後に実施）: agent-messenger で `board-design-wgy`（id 4fdn6vcr）へ、merge の報告と質問 3 件（release の範囲の案と client の tarball の要否、npm publish まで進めて良いか、issue #52 を閉じる時期）を送った（delivery pull、await_reply）。道具の返事は「Message sent to board-design-wgy (4fdn6vcr)」と watch の登録。相手が読んだかは未確認で、返事は未受領。答えを受けるまで版上げ・publish・issue #52 の close はしない。
  - 案: 版は 0.14.7。protocol・broker・core・nuxt を npm へ publish（release 0.14.5 と同じ形）。client は公開せず、要るなら tarball の private 配布（release 0.14.6 と同じ形）。branch は `develop`（7518e47）から `release/0.14.7`。
- issue #52 の close（release の後にするか、今閉じるかを `board-design-wgy` へ聞く）。
- release の後、出した package と版の番号を `board-design-wgy` へ知らせる。本番の broker と稼働中の client には触らない。
- この追記の commit は `feat/protocol-tools-52` に載る文書だけの commit で、`develop`（7518e47）には入っていない。release の branch を切る時に取り込む。

### 戻し方

- merge: `develop` 上で `git revert -m 1 7518e47`（force push なし）。

### 再開の手順

1. `check_messages` で `board-design-wgy` の返事を読む。
2. 範囲が決まったら、`docs/release-0.14.5.md`・`docs/release-0.14.6.md`・`docs/core-release.md` の手順で版上げ・確かめ・publish を行い、`docs/release-<版>.md` を書く。
3. 出した package と版の番号を `board-design-wgy` へ知らせる。

## 2026-12-31 07:30 JST 追記 30（branch feat/protocol-tools-52、issue #52、PR #53）: 返事の受領、再 review、`initialize` 前の `list_changed` の修正

対象: branch `feat/protocol-tools-52`、worktree `wt-protocol-tools-52`。下の追記 29 の「返事を待っている事」は返事を受領した。この追記が最新です。

### 確認できた事実

- `board-design-wgy` の返事を受領（送信時刻 2026-12-30T21:36:11Z）。以下は相手の報告で、こちらでは再現していない。
  - board の側の検証を 9dbc42f の dist で流し直し、28 / 28 通過（隔離した broker。前と同じ 17 件 + 実際の stdio の client を子 process で動かす 11 件）。
  - 相手の未実施: Claude Code の本体が `list_changed` で道具を拾うか、古い broker・古い client・mesh。
  - 答え 1: web host は道具を出さない形で良い（board は web host を使わない）。
  - 答え 2: minor の D・E・G・H は、この PR で直すか別の issue にするかをこちらで決めて良い。別の issue にする時は起票して番号を知らせる。
  - 答え 3: 直した code の再 review を通してから merge・release へ進めて良い（利用者の答え「おｋ」は同じ PR に対する物）。本番の broker には触らない。本番の broker への反映は release の後に相手が利用者へ聞く。release が済んだら、出した package と版の番号を知らせる。
- 9dbc42f の独立の再 review（別の sub-agent）の結論は「merge を止める指摘なし」。minor のうち「`initialize` の前に `list_changed` が出得る」は code で確かめて直した（下）。再 review の他の minor は、この追記に写していない。

### 実施内容

- `packages/client/src/hosts/stdio.ts`: `initialize` の返事を出す前は `notifications/tools/list_changed` を出さない（`initialized` の印）。`initialize` の後に session が `tools/list` を取るので、その前の通知は出さないだけにした。
- `packages/client/test/protocol-tools-stdio.test.ts`: 1 件追加（`initialize` の前に届いた道具つきの message で通知が 1 つも出ず、`initialize` と channel の確認の後に道具が `tools/list` に出て、未読の知らせが出て、本文が `check_messages` で読める）。

### テスト・検証（macOS、2026-12-31 07:28 JST、HEAD 1b8750e + 上の変更）

- `npm run build` 終了コード 0、`npm run typecheck` 終了コード 0、`npm test` 終了コード 0: broker 285、messenger 55、client 607、core 350、nuxt 81、protocol 55、失敗 0。
- 追加した test は、`stdio.ts` の `if (!initialized) return;` を一時的に外すと落ち（`initialize` の前に通知が 1 件出る）、戻すと 5 件とも通る事を確かめた。
- 未実施: 追記 28 の「未実施」に書いた物（そのまま有効）。この追記の後の test の再実行（文書だけの変更）。

### 残作業・再開の手順

- この追記と上の変更は 1 つの commit にして `origin` の `feat/protocol-tools-52` へ push する予定で、この文を書いた時点では未実施。済んだかは `git log --oneline -3` と `git ls-remote origin refs/heads/feat/protocol-tools-52` を local の HEAD と比べて確かめる。
- 未実施: PR #53 の merge、release（版の番号と出す package は未定）、issue #52 の close、minor の D・E・G・H の扱いの決定（直すか、別の issue を起票して番号を `board-design-wgy` へ知らせるか）。
- release の後、出した package と版の番号を agent-messenger で `board-design-wgy` へ知らせる。本番の broker と稼働中の client には触らない。

## 2026-12-31 06:35 JST 追記 29（branch feat/protocol-tools-52、issue #52、PR #53）: 修正の push と報告、返事待ち

対象: branch `feat/protocol-tools-52`、worktree `wt-protocol-tools-52`。下の追記 28 の「残作業」のうち、push と報告は済んだ。この追記が最新です。

### 確認できた事実

- 追記 28 の変更は commit 9dbc42f として `origin` の `feat/protocol-tools-52` へ push 済み（`git rev-parse HEAD` と `git ls-remote origin refs/heads/feat/protocol-tools-52` が 9dbc42f2ea42083651fdee30afd0f0cf82df6900 で一致）。
- `board-design-wgy` へ修正の結果を agent-messenger（pull）で送信済み（送信の返事: Message sent）。相手が読んだかは未確認。
- この追記は文書だけの変更で、後続の commit に入る。code は 9dbc42f から変えていない。

### 返事を待っている事（`board-design-wgy` へ仰いだ）

1. web host（HTTP）で protocol の道具を出さない形で良いか。
2. minor の D・E・G・H をこの PR で直すか、別の issue にするか。
3. 再 review・merge・release の進め方（追記 27 の (a)(b)(c) を含む）。

### 未実施

- 修正後の code（9dbc42f）の独立の再 review。merge・release。
- 追記 28 の「未実施」「minor の扱い」に書いた物（そのまま有効）。
- 9dbc42f の後の test の再実行（文書だけの変更）。

### 再開の手順

- `check_messages` で `board-design-wgy` の返事を読み、その内容で進める。質問・計画の変更・完了の報告も agent-messenger で `board-design-wgy` へ送る（利用者には振らない）。
- 返事が無い間は code を変えない。merge・release は指示が在るまで行わない。

## 2026-12-31 06:40 JST 追記 28（branch feat/protocol-tools-52、issue #52、PR #53）: 独立 review の major 3 件の修正

対象: branch `feat/protocol-tools-52`、worktree `wt-protocol-tools-52`。下の追記 27 は 9b9a153 までの記録で、そのまま有効です。この追記が最新です。

### 経緯

- PR #53（commit 676ca1a）を別の sub-agent に独立 review させ、major 3 件（A・B・C）と minor（D〜J）の指摘を受けた。`board-design-wgy` へ「同じ branch で直す」計画を送った（送信済み）。

### 実施内容

- A（実 client に protocol の道具が出ない、`list_result` が未読に漏れる）:
  - `packages/core/src/inbox.ts`: notifier の道に差し込み口 `intercept`（consumed = ack して buffer に入れない / hold = 未読の知らせを保留）と `release(id)` を足した。
  - `packages/core/src/messenger.ts`: option `protocolToolsOnNotices`。有効な時、`list`・`call` のやり取りを consumed にし、道具つきの event は主体へ聞く間 hold、決まった後に `protocol_tools` を付けて release する。`prepare` はこの option か AgentMessenger の経路が有効な時だけ呼ぶ。
  - `packages/client/src/hosts/stdio.ts`・`client.ts`: `tools/list` に protocol の道具を合成、`tools/call` を振り分け、`notifications/tools/list_changed` を出す。`capabilities.tools` は `{ listChanged: true }`（`test/e2e.test.ts` と `test/fixtures/stdio-surface.json` の固定値も合わせた）。
  - web host（HTTP）は道具を出さない形に決めた（`list_changed` を出す道が無い）。主体へ `list` を送らないので `list_result` は漏れない。
- B（待機中を「道具なしで確定」と誤認）: `agent-messenger.ts` の `#offered` で、待機中を確定の `[]` と別の印にした。
- C（組み込みの道具名との衝突）: `protocol-toolset.ts` に予約名の option `reserved` を足し、`messenger.ts` から組み込みの道具と `confirm_channel` の名前を渡す。重なる道具は組に足さず、同じ message の他の道具は足す。
- 文書: `docs/protocol-and-library.md`「protocol の道具」に、道具が出る host、知らせの保留、予約名、主体が居なくなった後の道具を書き足した。

### minor の扱い

- F（主体が消えた後も道具が残る）: 動きは変えず、文書に書いた。
- I（返答の相手確認で `from_name` を比べる）: 変えていない。名前で宛てた時、送信の返事で id が入る前に届く返答を受けるのに要る。なりすましの対策は範囲の外。
- J（形の崩れた `list` に全件を返す）: 変えていない。`{}` と同じ扱い。
- D（`#offered` の掃除漏れ）: `onBrokerSwitch` で clear する行は在る。ack 後の再 set の経路は、この追記の時点で改めて確かめていない。
- E（`list` が 1 通知で 2 往復、無応答の主体で最長 10 秒）・G（`.tools` を読むだけで handler の経路に切り替わる）・H（`sendProtocolEvent` の入力の検査、`CODED_METHODS` に無い）: 未対応。
- test の弱さの指摘（古い client を実際に動かす test が無い、sleep に頼る所）: 未対応。

### テスト・検証（macOS、2026-12-31 06:33 JST、HEAD 9b9a153 + 上の変更。文書の追記の前の code）

- `npm run typecheck` 終了コード 0。`npm test` 終了コード 0: broker 285、messenger 55、client 606、core 350、nuxt 81、protocol 55、失敗 0。
- 追加した test: `packages/client/test/protocol-tools-stdio.test.ts`（実 stdio client の process。4 件: `tools.listChanged` の宣言 / 道具が出る・`list_changed`・知らせの文・call が主体へ届く・list と call の message が未読に出ない / `check` + `messages` が組み込みを置き換えない / 普通の message と、主体が定義を返せない時は今までの知らせ）、`packages/client/test/protocol-tools-redeliver.test.ts`（1 件: 待ちの間の channel の確認で知らせが出ず、決まった後に 1 度だけ出る）、`packages/core/test/protocol-toolset.test.ts` に C の 1 件。
- 未実施: 古い client（0.14.6 以前）を実際に動かす test、mesh を通した protocol の通知、web host で道具つきの message を受ける test、本番の broker・稼働中の client での確認（行わない決まり）。この追記の後の test の再実行（文書だけの変更）。

### 残作業・再開の手順

- この追記と上の変更は 1 つの commit にして `origin` の `feat/protocol-tools-52` へ push する予定で、この文を書いた時点では未実施。済んだかは `git log --oneline -3` と `git ls-remote origin refs/heads/feat/protocol-tools-52` を local の HEAD と比べて確かめる。
- `board-design-wgy` へ修正の結果（web host は道具を出さない形にした事、minor の未対応を含む）を agent-messenger で報告する。この文を書いた時点では未送信。
- 追記 27 の報告で仰いだ判断 (a)(b)(c) と、review・merge・release の進め方は `board-design-wgy` の返事に従う。merge・release は未実施。
- 作業メモは `.scratch-52/fix-abc.md`（git 管理外。review の原文の要約と A の設計）。

## 2026-12-31 04:29 JST 追記 27（別作業の最新: branch feat/protocol-tools-52、GitHub issue unagents/agent-messenger #52）: protocol の道具

対象: branch `feat/protocol-tools-52`、worktree `wt-protocol-tools-52`、base は `release/0.14.6` の f0ca57b。下の追記 26 以前は別の branch の記録で、そのまま有効です。

### 指示

- 依頼元は peer `board-design-wgy`（bantou-board の設計の session。利用者の指示で送られた）。質疑・計画の変更・完了の報告は agent-messenger で `board-design-wgy` へ送る。利用者には振らない。
- 仕様の正本は vault の `20_Project/16_tools/10_agent-messenger/changes/protocol-tools/`（`30-decisions.md` 0.3、`20-protocol-definition.md` 7.0）。
- 本番の broker と稼働中の client は変えない。範囲の外（未決）は作らない。

### 実施内容

- protocol: `Envelope.tools`、`MessageEvent.protocol`、`FEATURE_PROTOCOL_NOTICE`（`packages/protocol/src/events.ts`・`http.ts`）。
- broker: 封筒の `tools` の検査、protocol の通知（`packages/broker/src/events.ts`・`http.ts`・`protocol.ts`）。
- core: `packages/core/src/protocol-toolset.ts`（新規。道具の組、`list`・`call` の往復、主体の側の返事）、`messenger.ts`（通知の段階の `prepare`、古い broker を断る `sendEnvelope`）、`agent-messenger.ts`（`serveProtocolTools`・`sendProtocolEvent`、受けた message の振り分け）、`inbox.ts`・`event-stream.ts`・`index.ts`、`channel.ts`（知らせの文）。
- 文書: `docs/protocol-and-library.md`「protocol の道具」、`docs/channel.md` の `unread` の行、vault の `20-protocol-definition.md` 7.0「実装で決めた形」。
- 決めた形は `docs/protocol-and-library.md`「protocol の道具」に書いた。

### テスト・検証（macOS、2026-12-31 04:24〜04:30 JST ごろ、文書を書く前の code）

- build・typecheck: 終了コード 0。
- npm test: broker 285 件、messenger 55 件、client 601 件、core 349 件、nuxt 81 件、protocol 55 件、失敗 0。
- 追加した test: `packages/broker/test/protocol-notice.test.ts`、`packages/protocol/test/protocol-notice.test.ts`、`packages/core/test/protocol-toolset.test.ts`、`packages/client/test/protocol-tools-real.test.ts`（本物の broker、主体と受け手、MCP の client。4 件）。
- 未実施: 古い client（0.14.6 以前）を実際に動かす test（通知の `protocol` を読み飛ばす事は code を読んで確かめただけ）。mesh（broker が複数）を通した protocol の通知。本番の broker・稼働中の client での確認（行わない決まり）。文書を書いた後の全体の test の再実行（文書だけの変更）。

### 残作業・再開の手順

- （古い状態、04:29 JST 時点）commit・push・PR・`board-design-wgy` への完了の報告は未実施。
- 実施済み（2026-12-31 04:31 JST までに実施、読み取りで確認）: commit `676ca1a`（21 ファイル）。`origin`（Gitea）へ `feat/protocol-tools-52` を新規 branch として push（force なし）。約 10 秒後に GitHub の同 branch も `676ca1a`。GitHub に develop 向けの PR #53 を作成（https://github.com/unagents/agent-messenger/pull/53 。OPEN、MERGEABLE / CLEAN、head `676ca1a`、commit 3 件）。merge はしていない。
- PR #53 は base が `release/0.14.6` の branch なので、`develop`（2033e23）に無い release の commit 2 件（684bde8、f0ca57b）も入る。本文に書いた。
- PR #53 の本文に `Closes #52` を書いたが、作成直後の読み取りで `closingIssuesReferences` は空。紐付けは出ていない（原因は未確認。default branch は `master`、PR の向き先は `develop`）。merge で issue #52 が自動で閉じるとは扱わない。
- この追記の commit は `676ca1a` の上に載る文書だけの commit。push の有無は `git ls-remote origin refs/heads/feat/protocol-tools-52` と local の HEAD を比べて確かめる。
- （古い状態、commit d356dd3 の時点）`board-design-wgy` への完了の報告は未送信。
- 送信済み（2026-12-31 04:33 JST までに実施）: agent-messenger で `board-design-wgy`（id 4fdn6vcr）へ完了の報告を送った（delivery pull、await_reply）。道具の返事は「Message sent to board-design-wgy (4fdn6vcr)」。相手が読んだかは未確認で、この追記の時点で返事は受け取っていない。
- 報告で仰いだ判断（返事待ち）: (a) 終了条件 4 の「broker が道具の一覧・定義を保存していない」の読み。道具の id は message の封筒の一部として message と一緒に保存される（定義は保存しない）。(b) 古い client を実際に動かす test と mesh を通した test を PR #53 に足すか。(c) review・merge・release の進め方。
- （古い状態、commit b835639 の時点の記述）文書の commit の後に再実行したのは broker の test だけ（285 件通過）。
- 検証（最新、2026-12-31 04:36 JST までに実施、HEAD b835639、作業ツリーに変更なし）: `npm run build` 終了コード 0、`npm run typecheck` 終了コード 0、`npm test` は broker 285、messenger 55、client 601、core 349、nuxt 81、protocol 55、失敗 0。その後の PR #53 の読み取りは OPEN、MERGEABLE / CLEAN、head b835639、comment 0 件、review なし。この追記の commit は文書だけで、その後の再実行はしていない。
- （古い状態、commit 03429b6 の時点の記述）`board-design-wgy` の返事は未受信。
- PR #53 の読み取り（03429b6 の push の後）: OPEN、MERGEABLE / CLEAN、head 03429b6、comment 0 件、review なし。
- `board-design-wgy` の返事を受領（送信時刻 2026-12-30T19:37:52Z、2026-12-31 04:38 JST までに読んだ）。以下は相手の報告で、こちらでは再現していない。
  - board の側（主体）を head d356dd3 の build に繋ぎ、隔離した broker で検証して 17 / 17 通過（知らせの文、道具 `bantou-board_0-10_reply` の追加と list_changed、呼び出しと返り値、宛先でない peer の呼び出しの拒否、催促、text の返信）。
  - 相手の未実施: 実際の Claude Code の session が途中の list_changed で増えた道具を拾って呼べるか（SDK の in-memory Client でしか確かめていない）。古い broker・古い client・mesh。
  - 判断 (a): 利用者の言葉のとおりで、これ以上の読みは足さない（message に道具の id が載る事はそのまま）。
  - 判断 (b)(c): 利用者の判断。相手が聞いて、同じ経路で答えを返す。未受領。
  - 相談 1: 主体の口は `@unagents/messenger-core` の `AgentMessenger` にだけ在り、board の今の依存は `@unagents/messenger-client`。どの package に依存するか。
  - 相談 2: board の反映は broker の release の後にする（protocol-notice の無い broker では sendProtocolEvent が BROKER_TOO_OLD で断る為）。
- 相談への答えを送信済み（2026-12-31 04:38 JST までに実施。道具の返事は「Message sent to board-design-wgy (4fdn6vcr)」と watch の登録。相手が読んだかは未確認）。
  - 相談 1 の答え: board は `@unagents/messenger-core` に依存する。client から `AgentMessenger` を出す変更は入れない。読み取りで確かめた根拠: `AgentMessenger` と protocol の道具の定数・型は `packages/core/src/index.ts` の `.` から出る。`packages/client/src` に `AgentMessenger` の参照は 0 件。core の dependencies は空。`npm view` の結果は core 0.14.5、client 0.13.1（repo は両方 0.14.6）。
  - #52 の入る core の版の番号は未定（release の判断 (c) の後）。0.14.5・0.14.6 には #52 は入っていない。
  - 相談 2 の答え: そのとおり（broker の release と反映 → board の反映）。
- 今の待ち: (b)(c) の利用者の答え（`board-design-wgy` 経由）。それまで code の変更・merge・release はしない。
- 未実施: PR #53 の review・merge、release、issue #52 の close。
- 再開の手順: (1) `gh pr view 53 -R unagents/agent-messenger` で PR の状態を読む。(2) `check_messages` で `board-design-wgy` の返事を読み、指摘が在れば同じ branch で直して test を再実行する。(3) merge と release は指示を受けてから行う。
- 範囲の外（未決）: 自分から主体へ話しかける側に道具を出す道、主体が複数の時の組と宛先、`check_messages(protocol)`、なりすましの対策。
- 作業メモ: `wt-protocol-tools-52/.scratch-52/`（issue の写し、質疑の回答、計画）。

## 2026-12-29 04 時台 JST 追記 26（別作業の最新: branch feat/close-handover、Issue #9）: close() の引継ぎ専用 option

対象: branch `feat/close-handover`、worktree `wt-close-handover`、base は `origin/develop` の 630b83f、Gitea Issue #9（OPEN）。下の追記 25 以前は別の branch（`int/broker-recovery-30`）の記録で、そのまま有効です。

### 指示（bantou-board、instructionId bb-cky4ms、from sam-http、2026-12-28T19:22Z 受信）

- `close()` の通常の unregister は維持し、引継ぎ専用の明示的な option の時だけ unregister を省く。この 1 変更だけ。
- Issue 起票 → 最小 PR → 軽量の独立 review。隔離 fixture で検証（単一 broker・mesh）。通常停止・異常停止・名前重複拒否の回帰確認。
- 行わない事: 実旧 Mac の停止、本番 broker への登録、同名切替、実購読・公開設定の変更、実秘密、Actions、正式配布。

### 実施内容と確認できた事実（着手 2026-12-28T19:23Z ごろ）

- Issue #9 を起票（2026-12-28T19:29:07Z）。
- source の変更は 3 ファイル:
  - `packages/core/src/messenger.ts`: `close(error?, opts?: { handover?: boolean })`。`handover` が true の時だけ `/unregister` を送らない。
  - `packages/client/src/hosts/web.ts`: `WebHandle.close(opts?: { handover?: boolean })` が client へ渡す。
  - `packages/client/src/web.ts`: `SIGUSR2` で引継ぎ停止。`SIGINT`・`SIGTERM` は通常の停止のまま。
- 試験を 2 ファイル追加: `packages/client/test/close-handover.test.ts`（4 件）、`packages/client/test/close-handover-mesh.test.ts`（1 件）。
- 文書: `docs/broker-operations.md` に「引継ぎ停止」の節（指定方法、条件、試験、正式な切替の手順、確かめていない事）。
- broker の変更は無し。

### テスト・検証（macOS、2026-12-28T19:36〜19:38Z、文書追記前の内容。ログは `/tmp/close-handover/`）

- 追加した試験: handover 4 件と mesh 1 件、合格（`mesh-test.log`）。
- build（`final-build.log`）・typecheck（`final-typecheck.log`）: 終了コード 0 と報告済み。
- npm test（`final-test.log`）: broker 271 件、messenger 55 件、client 597 件、core 339 件、nuxt 81 件、protocol 44 件、失敗 0。
- 回帰: 通常停止は追加した試験の 2 件（option なし、`{ handover: false }`）で unregister を確認。異常停止と名前重複拒否は既存の試験を含む上の全体回帰で合格。

### 未実施・未実証（この追記を書いた時点）

- 実施済み（2026-12-28T19:41〜19:42Z）: commit `4d20967`（7 ファイル）、`origin` へ `feat/close-handover` を push、develop 向けの PR #10 を作成（open、作成時 mergeable）。`.gitea/workflows` と `.github/workflows` はどちらも無い事を読み取りで確認した。
- 独立 review（2026-12-28T19:43〜19:50Z、サブエージェント、差分だけを渡した軽量 review）: 1 回目は判定を返さずに終わったので、道具なしの条件で依頼し直した。2 回目の判定は「要修正」、指摘は 1 件（中）: Windows では `process.on("SIGUSR2")` が例外を出し、通常の起動も落ちる恐れがある（reviewer は未実行、知識に基づく見解）。option なしの経路については指摘なし。
- review の反映（2026-12-28T19:50Z）: `packages/client/src/web.ts` の 1 行を `if (process.platform !== "win32") process.on("SIGUSR2", ...)` に変更。Windows での起動は手元（macOS）では確かめていない。修正後の再 review はしていない。
- reviewer が判断できなかった点の確認: `doClose` は `options.startup` で protocol を宣言している時、引継ぎ停止でも unset-protocol を行う（source を読んで確認、変更なし、`docs/broker-operations.md` に記載）。
- 反映後の検証（2026-12-28T19:51〜19:53Z、ログは `/tmp/close-handover/fix-*.log`）: build・typecheck は終了コード 0（`error TS` は 0 行）。npm test は broker 21 ファイル 271 件、messenger 4 ファイル 55 件、client 73 ファイル 597 件、core 36 ファイル 339 件、nuxt 10 ファイル 81 件、protocol 4 ファイル 44 件、すべて合格。
- 実施済み（2026-12-28T19:54Z）: review 反映の commit `4e5a0d3` を `origin` の `feat/close-handover` へ push（local と remote の SHA が一致）。
- 実施済み（上の push の後）: board（l5xjc8hf）へ bb-cky4ms の reply を pull で送信（結果は `Message sent`）。相手の開封と、返信の有無は確かめていない。
- （古い状態、19:54Z 時点）未実施: PR #10 の merge、release、review 反映後の再 review。
- sam-http の指示（2026-12-28T19:55Z 受信）: 修正後の独立再 review、Issue / PR の紐付けと Closing keyword、最終 SHA・実測の検証結果・残り条件を報告して停止。merge・release・実 host の操作・Actions は行わない。
- 実施済み（2026-12-28T19:56〜19:59Z）: 履歴を持たない子による独立再 review（対象 HEAD `fd861bf`）。子は worktree を読めず、提示した差分と試験・文書の要約だけで判定した。試験は実行していない。判定は「要修正」、指摘は低 1 件（試験の作り方が「確かめていない事」に無い）。観点 1〜4（SIGUSR2 の win32 guard、通常 close の既存動作、handover 限定、mesh の順序・重複）は「問題なし」。コードの差し戻しは無い。
- 実施済み（2026-12-28T20:00Z ごろ）: 上の指摘を `docs/broker-operations.md` の「引継ぎ停止」の節へ反映（「試験の作り方による限界」の 1 項目を追加）。変更は文書だけで、source と試験は `fd861bf` から変えていない。全体回帰はやり直していない（直近の実測は上の 19:51〜19:53Z の結果）。
- 紐付け（読み取りで確認）: PR #10 の本文に `Closes #9`、Issue #9 の timeline に PR からの参照（closes）が出ている。
- 実施済み（2026-12-28T19:59Z）: 上の文書反映の commit `4b84bfa` を `origin` の `feat/close-handover` へ push（local と remote の SHA が一致）。Gitea API の読み取りで、PR #10 は open、merged=false、mergeable=true、head は `4b84bfa`、本文に `Closes #9`。source と試験を最後に変えた commit は `4e5a0d3`。
- この行を含む追記の commit の後に、sam-http へ最終 SHA・実測の検証結果・残り条件を報告して停止する。送信の結果と相手の開封は、この文書には書いていない（`git log` でこの追記の commit を読み、会話側の記録で送信結果を確かめる）。
- 未実施: PR #10 の merge、release、文書反映後の再々 review、実 host の切替。
- 停止から 1.5 秒以内に後継を起動した場合、後継が別の broker に登録する場合、実 host、正式な切替の手順そのもの、購読 state の移し替え、stdio host からの指定。

### 次に再開する手順

1. （実施済み）commit `4d20967`。この節より後の `docs/handoff.md` の追記は未 commit の場合があるので、`wt-close-handover` で `git status --short` を読む。
2. （実施済み）`origin` へ `feat/close-handover` を push、develop 向けの PR #10（本文に `Closes #9`）。
3. （実施済み）独立 review の指摘 1 件を反映し、全体回帰をやり直した。`git log --oneline -3` と `git status --short` で、反映の commit が push 済みかを読む。未 commit なら `docs/handoff.md`・`docs/broker-operations.md`・`packages/client/src/web.ts` を commit して push する。
4. （実施済み）board（bb-cky4ms）へ着手時刻・所要・結果・正式な切替の手順を返信した。
5. `check_messages` で board / sam からの返答を読む。merge・release・実 host の切替は指示があるまで行わない（指示 bb-cky4ms の「行わない事」）。

## 2026-12-28 04 時台 JST 追記 25（統合 branch int/broker-recovery-30 の最新）: sam の残る検査 3 点（#32-1 の summary 保持、旧 master 対照、最終 candidate a074cc99 の全体回帰）

対象: branch `int/broker-recovery-30`、worktree `wt-br-int`、PR #49（develop 向け、OPEN）。下の追記 24 以前は当時の記録です。

### sam の指示（agent-messenger、2026-12-28 04:21 JST 受信）

- review の反復は終了。残る検査だけ行う。
- ① 既存 `recovery-e2e` で 1 回 `set_summary` し、各 step の実 broker の list で保持を assert する（#32-1、既存試験への最小追加）。
- ② 旧 master 専用の隔離 worktree で既存 `designated-broker.test.ts` を実行し、旧実装の起動時／再解決の対照の証拠を記録する（旧版は変更しない）。可能な範囲で運転中 30 秒相当も実証し、できなければ未実証と明記する。
- ③ 最終 candidate で build / typecheck / npm test を一度行い、PR #49 の最新節に最終コード SHA と結果を書く。source の変更が無ければ再 review は不要。
- Perry 実版の未検証は許容済みで、追加 build は不要。新規の試験やコードは追加しない。完了報告は 1 回。

### 実施内容と確認できた事実

- ① a074cc99: `packages/client/test/recovery-e2e.test.ts` だけを変更しました（+7 −1）。step 0 で `set_summary` を 1 回呼び、各 step の `/list-peers` の結果で rec-a の summary が同じ値であることを assert します。
- ② 隔離 worktree `wt-old-master-27c5`（HEAD 27c509cd、実行後も変更なし）で既存の試験を実行しました。
  - `packages/core/test/designated-broker.test.ts`: 14 件すべて合格。起動時（options.brokers がすべて不達なら BROKER_UNREACHABLE）と再解決（named broker が落ちたままなら BROKER_UNREACHABLE のまま、URL は動かない）の試験を含みます。
  - `packages/client/test/reresolve.test.ts`・`reresolve-switch.test.ts`: 4 件すべて合格。猶予は `AGENT_MESSENGER_GRACE_MS` 2500 と 8000 での実行です。
- ③ 最終コード SHA は a074cc99 です。f1121828 からの差分は `docs/handoff.md` と `packages/client/test/recovery-e2e.test.ts` だけで、source の変更はありません。再 review はしていません。

### テスト・検証（a074cc99 の内容で実行、macOS、2026-12-28 04:24〜04:27 JST。ログは `/tmp/br-30-issues/r8/`）

- `recovery-e2e.test.ts`: 1 ファイル 1 件合格（`recovery-e2e-summary.log`）。
- build（`final-build.log`）: ログに失敗の行はありません。`error` に一致する 8 行は export 名と rollup-plugin-dts の警告です。
- typecheck（`final-typecheck.log`）: 5 workspace とも error の出力なし。
- npm test（`final-test.log`、commit より後の 04:27 終了）: broker 21 ファイル 271 件、messenger 4 ファイル 55 件、client 68 ファイル 583 件、core 35 ファイル 330 件、nuxt 10 ファイル 81 件、protocol 4 ファイル 44 件、すべて合格。`FAIL|failed` に一致する 11 行は試験名と警告文です。

### 未実施・未実証

- 旧 master の「運転中 30 秒相当」は未実証です。既定の猶予 `DEFAULT_GRACE_MS` は 30000 ms ですが、旧 master の既存試験は 2500 ms と 8000 ms でしか動かしていません。
- Perry 実版の検証は未実施です（sam が許容済み）。
- a074cc99 の独立 review はしていません（source の変更が無いため。sam の指示どおり）。

### 残作業・阻害要因

- merge の判断は sam です。sam の返答待ちで、阻害要因はありません。

### 送信記録（後から追記。この記録は 76982a3c の次の、docs/handoff.md だけの commit に入っている）

- 76982a3c を origin（Gitea）へ push しました（force なし）。push 後の確認で、ローカル・origin・PR #49 の head はいずれも 76982a3c、PR #49 は MERGEABLE / CLEAN / OPEN でした。
- PR #49 の本文の先頭に「最新の状態（2026-12-28 JST 追記 3、a074cc99）」の節を追加し、読み戻しで確認しました（192 行から 213 行。変更前の本文は `/tmp/br-30-issues/r8/pr49-body-before3.md`）。
- sam へ完了報告を 1 回送りました（agent-messenger、pull、宛先 sam wlkcok91、2026-12-28 04 時台 JST）。内容は最終コード SHA a074cc99、①②③ の結果、未実施・未実証の項目、merge の判断の依頼です。sam が開封したかは確認していません。
- この送信記録の commit で branch の head は 76982a3c から 1 つ進みます。PR 本文の「その後の commit」は 76982a3c と書いたままですが、それ以降の commit も `docs/handoff.md` だけの変更です。

### 再開手順

1. `cd wt-br-int && git status --short && git log -3 --oneline` で HEAD を確かめ、`git ls-remote origin refs/heads/int/broker-recovery-30` と比べる。
2. 送信記録がこの節に無ければ、PR #49 の本文（`gh pr view 49 -R unagents/agent-messenger`）と sam への報告が済んでいるかを確かめ、済んでいない分だけ行う。
3. その後は sam の返答を `check_messages` で待つ。

## 2026-12-28 04 時台 JST 追記 24（当時の記録。上の追記 25 が最新）: sam の判断 (a)(b) を文書と試験で明示、4febd3e6 の独立 review、未チェック条件と試験の照合、最終候補 f1121828

対象: branch `int/broker-recovery-30`、worktree `wt-br-int`、PR #49（develop 向け、OPEN）。下の追記 23 以前は当時の記録です。

### sam の判断（agent-messenger、2026-12-28 04:11 JST 受信）

- (a) 旧版 broker（`/relay-messages` が 404）への迂回は残す。受理後に応答が失われると重複し得ることを文書と試験で明示する。
- (b) `relayKeys` の 4000 件の有界記録は維持する。消費済みで記録からも落ちた後は重複抑止の保証外と明記する。無期限保持・新 DB は範囲外。
- 最終候補の SHA・検証結果・残る条件を 1 回報告して終える。merge の判断は sam。

### 実施内容と確認できた事実

- afe4822: `docs/broker-operations.md` の「既存版との互換」に (a)(b) と `items: null` の扱いを書き、`rejoin.test.ts` に 6o（旧版相手が受理した後に応答が失われると、再試行で同じ message がもう一度届く）を足しました。
- 4febd3e6 を対象に独立 review を 1 回行いました（読み取り専用）。結果は高 0・中 1・低 1 です。中 1 件（6m が例外経路の保存予約を見ていない）は f1121828 で 6m に assert を足して対応しました。低 1 件は対応していません。
- 最終候補のコード SHA は f1121828 です。4febd3e6 からの差分は `docs/broker-operations.md`・`docs/handoff.md`・`packages/broker/test/rejoin.test.ts` だけで、source の変更はありません（`git diff --stat 4febd3e6 HEAD` で確認）。この追記の commit は `docs/handoff.md` だけを変更します。
- `origin/master` は 27c509cd、`origin/develop` は b5e6081c。f1121828 は master より 123 commit 先で、develop に対して遅れは 0 です。

### テスト・検証

- f1121828（作業ツリーに変更なし）で broker の `npx vitest run`: 終了コード 0、21 ファイル 271 件合格。`npm run typecheck`: 終了コード 0。ログは `/tmp/br-30-issues/r10-broker-test.log`・`r10-typecheck.log`（/tmp なので再起動で消えます）。
- 全 workspace の `npm run build`・`npm test` は f1121828 では実行していません。最後の全体回帰は追記 22 のもの（4febd3e6 の内容、失敗 0）です。そのログ `r8-test.log` では、`host-recovery-stdio`・`host-distinct-stdio`・`host-recovery-web`・`web-e2e`・`web-events`・`web-events-gap`・`web-events-spec-diff`・`web-http`・`web-http-query`・`web-reconnect`・`web-webhook`・`attach-http-real`・`attach-events`・`events`・`core-events`・`spec-events`・`stdio-confirm` の各試験 file が合格、nuxt は 10 ファイル 81 件合格でした。

### 未チェック条件と試験の照合（チェックは付けていません。判断は sam）

- #31-2（relay 失敗で状態保持・自己終了しない、再試行で二重配信なし）: `rejoin.test.ts` の 2（受理されるまで fallback が生き、受理後に終了、受理 1 件）、5 と 6d（応答喪失で手元に残り、再試行後も受理は 1 件）、6e（部分受理で pending が残る）、`fallback.test.ts`「keeps running and retries when the discovered broker refuses the relay」（`alive()` が true、message が残る）。**条件文の「held の回収」は満たしていません**。held は relay しない契約で（5c、`docs/broker-operations.md`）、回収は保証しないと文書に書いています。
- #31-3: 別 token は 3（relay 0 回、fallback は生存、message は残る）、遅延 sync は 3b、旧 broker 混在は 6e・6k・6m・6o。「再復旧」を題名に持つ専用の試験は検索では見つからず、照合できていません。
- #32-1: 同時発生で再登録 1 回は `reresolve-silent`・`reresolve-double`・`reresolve-double2`（client）。長期断後の名前・summary・protocol・未読の回復を見る assert は、この回では照合できていません。
- #34-3: `close-no-spawn.test.ts`（expect 6 件）があります。Node / Perry 配布の適用経路は確認していません。
- #35-1（旧実装での再現の証拠）: この回では照合していません。
- #30-4: 統合 branch 上の該当試験は上のとおり合格です。master（27c509cd）そのものでの回帰は実行していません。native 版、macOS 以外、別の物理 host をまたぐ構成は確認していません。
- #30-5: 移行・戻し方は `docs/broker-operations.md`「指定した broker の方針の設定・移行・戻し方（Issue #30）」にあります。

### 送信記録（後から追記。この記録は d0209c1d の次の、docs/handoff.md だけの commit に入っている）

- d0209c1d の push 後、origin（Gitea）と GitHub の `int/broker-recovery-30`、PR #49 の head がいずれも d0209c1d であることを読み取りで確認しました。push 直後の PR #49 の head は一時 cb46090b のままで、約 20 秒後の読み直しで d0209c1d になりました。
- 2026-12-28 JST に、最終報告（最終候補 f1121828 / branch 先頭 d0209c1d、判断 (a)(b) への対応、検証結果、残る条件）を sam（agent-messenger、wlkcok91）へ pull で 1 回送信しました。結果は `Message sent to sam (wlkcok91)`。再送しない。
- 送信後の読み取りで PR #49 は OPEN、head d0209c1d、MERGEABLE / CLEAN。この記録を書いた時点で sam の返信は届いていません。
- 報告で伝えた branch の先頭は d0209c1d です。この記録の commit で先頭は 1 つ進みますが、差分は `docs/handoff.md` だけです。

### 残作業・阻害要因

- PR #49 と Issue #30 の本文は 4febd3e6 の記述のままです（f1121828 の節は足していません）。
- 子 Issue と #30 のチェック、merge は sam の判断待ちです。
- 上の照合で「照合できていません」「確認していません」とした項目。

### 再開手順

1. `cd wt-br-int && git status -sb && git log --oneline -4` で、この追記の commit が先頭にあり origin と一致していることを確かめる。
2. agent-messenger の `check_messages` で sam の返信を読み、その判断に従う。
3. 本文の更新を求められたら、PR #49 と Issue #30 に f1121828 の節を足して読み戻す。

## 2026-12-28 04 時台 JST 追記 23（当時の記録。上の追記 24 が最新）: 4febd3e6 を push、PR #49 と Issue #30 の本文を 4febd3e6 に更新、sam へ判断を依頼

対象: branch `int/broker-recovery-30`、worktree `wt-br-int`、PR #49（develop 向け、OPEN）。下の追記 22 の「未実施・未確認」のうち本文の項目と、「再開手順」の 1・2 は、この追記で済みました。

### 実施内容と確認できた事実

- 追記 22 の修正 commit は 4febd3e6 です。`git push origin int/broker-recovery-30`（force なし）で送り、`git ls-remote` で origin の branch が 4febd3e6 であること、`gh pr view 49` で PR の head が 4febd3e6 であることを確かめました。
- PR #49 の本文に節「最新の状態（2026-12-28 JST 追記 2、4febd3e6）」を cd4dd56e の節の直前へ挿入し、Issue #30 の本文の末尾に同じ内容の節を足しました。更新後の本文を読み戻し、どちらにも 4febd3e6 の行があり、cd4dd56e の節が残っていることを確かめました。元の本文は `/tmp/br-30-issues/r9-pr49.md`・`r9-30.md` にあります（/tmp なので再起動で消えます）。
- この追記の commit は `docs/handoff.md` だけを変更します。コードの最新は 4febd3e6 のままです。
- agent-messenger で `sam` へ、下の「残作業」の 2 点の判断を依頼しました（返信は未受信）。

### テスト・検証

- この追記では試験を実行していません。回帰は追記 22 のとおりです（4febd3e6 の source と試験の内容で、commit 前の作業ツリーで実行）。4febd3e6 の commit 後に試験を再実行してはいません。

### 残作業・阻害要因

- 4febd3e6 を対象にした独立 review は行っていません。
- sam の判断待ち: (a) 旧版 broker（`/relay-messages` が 404）への迂回で、受理されたが応答が失われた 1 件が再試行で重複し得る点、(b) 受け側で message がどこにも残らず `relayKeys` の 4000 件から落ちた後の再試行が新規として受理される点。
- `items` の不一致の後も fallback の process が動き続けることを process 全体で見る試験は無く、`docs/broker-operations.md` に `items: null` の扱いは書いていません。
- 子 Issue #31〜#35 の本文とチェックは追記 21 の時点のままです。Issue #30 の終了条件 4・5 は未チェックです。

### 再開手順

1. `cd wt-br-int && git status -sb && git log --oneline -3` で、この追記の commit が先頭にあり、origin と一致していることを確かめる。
2. agent-messenger の `check_messages` で sam の返信を読み、(a)(b) の判断に従う。
3. 必要なら `relay.ts` 170〜215 行と `handlers.ts` の `relaySeen` を対象に、4febd3e6 の独立 review を行う。

## 2026-12-28 04 時台 JST 追記 22（当時の記録。上の追記 23 が最新）: relay の独立 review（実装本体）の高 3 件を修正、回帰試験 6k・6m・6n、全体回帰

対象: branch `int/broker-recovery-30`、worktree `wt-br-int`、PR #49（develop 向け）。下の追記 21 以前は当時の記録です。

### 実施内容と確認できた事実

- 追記 21 の後に 7af535a3 が載っています（試験 3 file と `docs/broker-operations.md` の追記だけで、source の変更はありません。`rejoin.test.ts` の 6k・6l などの端の試験と、broker の方針の移行の記述）。
- 7af535a3 を対象に、`relayUndelivered`・`configFromEnv` / `resolveConfig`・`relayMessages` の実装本体を読む独立 review を 3 回行いました（読み取り専用。reviewer は試験を実行していません）。3 回とも最終判定は「修正が必要」でした。
- この追記を含む commit で次の 3 点を修正しました（source 2 file、試験 1 file）。
  - `packages/broker/src/relay.ts`: 応答の `items` が `null` のときは旧版 broker の応答として扱わず、何も削除しません。旧版互換（集計だけで全件削除）は `items` が欠落しているときだけです。
  - `packages/broker/src/relay.ts`: 相手が `/relay-messages` に 404 を返す旧版のときの `/send-message` の迂回で、途中の送信が例外になっても、すでに ok の応答を得た分は削除して保存します（以前はループを抜けた後にだけ削除していたので、応答済みの分も再送されました）。
  - `packages/broker/src/handlers.ts`: `relaySeen` が held の `mesh_key` も見ます。relay で受けた message が held に移り、`relayKeys`（上限 4000 件）からキーが落ちた後の再試行を duplicate として扱います。held を relay の対象にする変更ではありません。
- 試験（`packages/broker/test/rejoin.test.ts`）:
  - 6k: `items: null` で全件受理の集計が返っても削除しない、という期待に直しました（以前は全件削除を期待していました）。その後の `items` 欠落・全件受理の応答で全件削除になることも見ています。
  - 6m（追加）: 404 の旧版相手で 2 件目の `/send-message` が切断される場合、1 件目だけが削除され、再試行で 2 件目だけが送られます。
  - 6n（追加）: 実物の `BrokerHandlers` で、relay で受けた message が held に移り `relayKeys` を空にした後の再送が `duplicate` になり、pending も held も増えません。

### テスト・検証（この追記の commit の内容で実行、macOS、2026-12-28 JST）

- `npm run build`: 終了コード 0。`npm run typecheck`: 終了コード 0。
- `npm test`: 終了コード 0、失敗 0。broker 21 ファイル 270 件、messenger 4 ファイル 55 件、client 68 ファイル 583 件、core 35 ファイル 330 件、nuxt 10 ファイル 81 件、protocol 4 ファイル 44 件（workspace の並びは出力順からの対応付けです）。ログは `/tmp/br-30-issues/r8-build.log`・`r8-typecheck.log`・`r8-test.log`（/tmp なので再起動で消えます）。

### 未実施・未確認、残る制約

- この修正後の独立 review は行っていません。
- 旧版 broker（`/relay-messages` が 404）への迂回は `mesh_key` を送らないので、相手が受理したが応答が失われた 1 件は、再試行で重複し得ます（`relay.ts` のコメントに記載済み。変更していません）。
- 対応版同士でも、受け側で message が配送・確認されて `messages`・`pending`・`held` のどこにも残らず、かつ `relayKeys` の 4000 件から落ちた後の再試行は、新規として受理されます。履歴の保持方針は決めていません。
- fallback の process が relay の失敗・部分受理の後も動き続けること（`index.ts` の `close()` に進まないこと）は、`fallback.test.ts` の既存試験「keeps running and retries when the discovered broker refuses the relay」で見ていますが、`items` の不一致の場合を process 全体で見る試験はありません（`hasRelayable()` の assert まで）。
- `docs/broker-operations.md` に `items: null` の扱いは書いていません。
- 子 Issue #31〜#35、Issue #30、PR #49 の本文は追記 21 の時点（cd4dd56e）のままです。

### 再開手順

1. `cd wt-br-int && git status -sb && git log --oneline -3` で、この追記の commit が先頭にあり作業ツリーに変更が無いことを確かめる。
2. remote に無ければ push する（`git push origin int/broker-recovery-30`）。push の後、PR #49 と Issue #30 の「最新の状態」節を、この commit の SHA と上の回帰件数に合わせる。
3. 必要なら修正後の `relay.ts` 170〜215 行と `handlers.ts` の `relaySeen` を対象に独立 review をもう一度行う。
4. 上の「残る制約」の 2 点（旧版迂回の重複、`relayKeys` の上限）を直すかどうかは sam に判断を求める。

## 2026-12-28 03 時台 JST 追記 21（当時の記録。上の追記 22 が最新）: 独立 review の指摘を cd4dd56e で修正、回帰、追補 review、子 Issue #31〜#35 の照合表、#30 と PR #49 の本文更新

対象: branch `int/broker-recovery-30`、worktree `wt-br-int`、PR #49（develop 向け、OPEN）。下の追記 20 以前は当時の記録です。

### 実施内容と確認できた事実

- コードの最新は cd4dd56e です。その上に `docs/handoff.md` だけを変更した commit が載ります。回帰は cd4dd56e で実施しました。
- cd4dd56e の変更（sam の判断による修正。6 ファイル）:
  - inbox（#32）: 失敗した `/acknowledge-messages` と ACK の再試行を switch count に結び付け、同じ peer id の後の登録へ持ち越しません。`/get-buffered-messages` が失敗しても poll 済みの message を保持します。`checkMessages` の取得 round は読み取り全体で合計 3 回です。
  - relay（#31）: snapshot と合わない per-item の結果では何も消しません。空の broker id は hostname にします。
  - spawn lock（#34）: 試験だけを追加しました（host token の衝突、spawn 前と `/health` 待ち中の lock の置き換え）。source の変更はありません。
  - 試験を足したファイル: `packages/core/test/inbox-reregister-inflight.test.ts`、`packages/core/test/broker-start.test.ts`、`packages/broker/test/rejoin.test.ts`（6g・6h・6i・6j）。
- 回帰（cd4dd56e、macOS、2026-12-28 JST）: build と型検査のログにエラーはなく、`npm test` は全件合格でした（失敗 0）。broker 21 ファイル 266 件、messenger 4 ファイル 55 件、client 66 ファイル 579 件、core 35 ファイル 330 件、nuxt 10 ファイル 81 件、protocol 4 ファイル 44 件。
- 独立 review（対象 cd4dd56e、読み取り専用の reviewer、reviewer は試験を実行していません）:
  - 先行の review は `inbox.ts` 201〜657 行などを読まず、「判定不能」で終わりました。
  - 追補の review（`inbox.ts` 1〜802 行、`inbox-reregister-inflight.test.ts`、`rejoin.test.ts` の 6g・6j、`messenger.ts` 885〜985 行）の最終判定は、高 0 件・中 0 件・低 1 件、「このままでよい」です。
  - 先行 reviewer が未確認で残した 2 点（carryOver と並行する ACK、peer id 付け替え直後の `retryAcks`）は、どちらも「成立しない」と判定されました。
  - 低 1 件: 6g は `items` の欠落・`null`・snapshot より長い配列を、6j は空白だけの id を検査していません。対応していません。
  - 追補 reviewer が読んでいない範囲: `relayUndelivered` と `configFromEnv` / `resolveConfig` の実装。6g・6j の試験が題名どおりを検査していることだけを見ています。
- 子 Issue #31〜#35: 終了条件と試験の照合表を各 Issue にコメントし、対応する試験が見つかった条件だけ本文にチェックを付けました（#31 は 3/5、#32 は 2/3、#33 は 3/3、#34 は 2/3、#35 は 2/3）。照合は試験の題名と条件の文言の対応付けで、試験本文を条件ごとに読み直した検証ではありません。5 件とも OPEN のままです。
- チェックを付けていない条件:
  - #31-2: held は relay の対象外で、条件にある「held の回収」を relay では行っていません。
  - #31-3: mesh-order という名前の試験を特定できていません。
  - #32-1: silent timeout を含む同時発生の試験が見つかりません。
  - #34-3: Perry 配布の適用経路を確認していません。close 後の起動件数を直接数える試験が見つかりません。
  - #35-1: 旧実装での再現を記録した試験も文書も見つかりません。
- Issue #30 の本文と PR #49 の本文に、節「最新の状態（2026-12-28 JST 追記、cd4dd56e）」を足しました。元の本文は `/tmp/br-30-issues/orig-30.md`・`orig-pr49.md`、子 Issue の元の本文は `orig-31.md`〜`orig-35.md` にあります（/tmp なので再起動で消えます）。
- Issue #30 の終了条件 4・5 と、実装 Issue ツリーの #31〜#35 は未チェックのままです。

### 変更ファイル

- cd4dd56e: `packages/broker/src/config.ts`、`packages/broker/src/relay.ts`、`packages/broker/test/rejoin.test.ts`、`packages/core/src/inbox.ts`、`packages/core/test/broker-start.test.ts`、`packages/core/test/inbox-reregister-inflight.test.ts`。
- この追記の commit: `docs/handoff.md` だけ。この commit での build・試験は実行していません。

### 未実施・未実証

- 上の「チェックを付けていない条件」5 件の試験または証拠。
- 追補 review の低 1 件（6g・6j の端の試験）。
- `relayUndelivered` と `configFromEnv` / `resolveConfig` の実装は、追補 reviewer が読んでいません。
- 現行 master と Web 候補（PR #21）での回帰、移行手順の記録。
- native 版、他 OS、別物理 host をまたぐ構成、既定時間での動作、Web での独立 broker への自律切替、f7dd39b8 で 1 回出た `mesh3.test.ts` の失敗の原因。

### 残作業と再開の手順

1. agent-messenger で sam（sam-http）の返信を `check_messages` で読む。PR #49 の merge、子 Issue #31〜#35 の close、#30 の終了条件 4・5 の扱いは sam の判断です。
2. 未チェックの条件へ対応する指示が来たら、`wt-br-int` で `git status` と `git log -3` を確かめてから着手する。push 先は `origin` の `int/broker-recovery-30` だけです。
3. コードを変えたら build・型検査・`npm test` をその SHA でやり直し、PR #49 と #30 の「最新の状態」の節を更新する。

## 2026-12-28 01 時台 JST 追記 20（#36 Web の最新）: 独立した 2 broker が同じ message id を出す場合の Web Events の試験を 1 件追加 bc5eefd8（br/br-f-web-36-min）

対象: worktree `wt-br-f-web-36`、branch `br/br-f-web-36-min`、PR #48（base `int/broker-recovery-30`）。この追記は bc5eefd8 の次の文書 commit に入っている。

### 実施内容
- sam-http の指示を受け、`packages/client/test/host-recovery-web.test.ts` に試験を 1 件追加した（b717b94a → bc5eefd8）。変更は試験ファイル 1 件だけで、src は変えていない。
- 試験の内容: 状態・broker id・config を共有しない 2 つ目の broker を起動し、Web host を同じ MCP HTTP session のまま `set_broker` で切り替える。切替の前後で 1 通ずつ push のメッセージを送り、webhook の受信側で数える。
- `setup()` の戻り値に `dir` と `common` を足した（2 つ目の broker の起動に使う）。
- bc5eefd8 を GitHub の `br/br-f-web-36-min` へ push した（force なし）。

### 確認できた事実
- 試験の実測（`WEB_SWITCH_EVENTS`）: 2 つの broker が返した message id は 1 と 1。受信した event は 2 件、どちらも署名付きで path は `/all`、`webhook-id` は互いに異なる。`from_id` は各 broker で登録した送信者の id と一致した。
- 同じ試験で、initialize 1 回、subscribe 1 回、verification の challenge 1 回、購読数 1、session 数は切替前と同じ、`onFatal` の呼び出し 0 回だった。
- push 前の GitHub の branch は b717b94a、push 後は bc5eefd8。直後の PR #48 は OPEN、head bc5eefd8、mergeable / mergeStateStatus は UNKNOWN（push 直後の値）。
- （後から追記）文書 commit e8795154 の push 後に読み直した PR #48 は OPEN、head e8795154、MERGEABLE / CLEAN、CI の check 0 件、closingIssuesReferences に #36。Issue #36 は OPEN、GitHub の `int/broker-recovery-30` は 8cebb139 のまま。
- （後から追記）上の結果を agent-messenger で sam（wlkcok91）へ pull で送信した（送信の応答は `Message sent to sam (wlkcok91)`）。送信文で伝えた head は e8795154。この行を含む文書 commit はその後のもので、sam の返答は未着。

### テスト・検証
- bc5eefd8 の checkout で `npm run typecheck` exit 0、ルート `npm test` exit 0。vitest 集計は 21 ファイル 257 件、4 ファイル 55 件、66 ファイル 579 件、35 ファイル 320 件、10 ファイル 81 件、4 ファイル 44 件。
- `host-recovery-web.test.ts` 単体は 2 件通過。試験後の残留プロセス 0、一時 directory（`am-neg-*`・`am-recovery-*`・`am-ev-*`・`am-host-*`）0、作業ツリーの変更 0。

### 未実施・未確認
- この追記の文書 commit を含む head での試験の再実行（文書だけの差分のため行っていない）。
- push 後に PR #48 の mergeable が確定した値の読み直し、PR #48 に CI の check が報告されるか。
- 追加した試験の独立レビュー。
- 独立レビュー（run 17927）の低 3 件は、sam-http の指示により別範囲として触っていない。
- 同じ broker id を名乗る 2 つの broker が同じ message id を出す場合は試験していない（今回の 2 broker は id が `original` と `second`）。
- 親 `int/broker-recovery-30` への merge（sam-http が判断する）、merge 後の親での build・typecheck・`npm test` の一体回帰。
- 実 broker・別ホスト 2 台での確認、master・develop・release・配布・本番への反映（指示により行わない）。

### 再開手順
1. `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-f-web-36-min` で GitHub 側の SHA を読み、ローカル `wt-br-f-web-36` の HEAD と比べる。
2. `gh pr view 48 -R unagents/agent-messenger --json state,mergeable,mergeStateStatus,headRefOid` で PR の状態を読む。
3. `check_messages` で sam-http の判定を読み、その指示に従う。親へ merge された後は `wt-br-int` で build・typecheck・`npm test` を 1 回実行して sam へ報告する。

## 2026-12-28 01 時台 JST 追記 19（#36 Web の当時の記録。最新は上の追記 20）: 終了条件 3 の試験の対照と、Web 移植差分の独立レビュー（高 0・中 0）。追加実装なし（br/br-f-web-36-min）

対象: worktree `wt-br-f-web-36`、branch `br/br-f-web-36-min`。コードと試験の head は 62760fcf のまま。この追記は 20dbe63a の上に載る文書だけの commit。下の追記 18 は当時の記録で、食い違う箇所はこの節が最新。

### 受けた指示（agent-messenger、sam-http、2026-12-27T16:06:23Z）
- merge 前に、#36 終了条件 3 の既存試験名と実際の対照（通知 ID 衝突・曖昧送信・未登録・明示 close・名前競合）を列挙する。
- Web 移植差分に関係する箇所だけ独立レビューを 1 回（高 / 中の実害、既存 src の core 経路 / 認証、既存 Web 候補と同一か）。
- 追加実装は実害がある場合のみ。#36 の新規仕様・PR #21 全体の merge はしない。短い最終結果で sam が判定する。

### 実施内容
- 終了条件 3 の試験を読み取りで対照した（下の「確認できた事実」）。
- 独立レビューを委任した。1 回目（run 17897）は報告を出さずに終わったので未完了として扱い、同じ範囲で再実行した（run 17927）。読み取りのみで、試験は実行していない。
- レビューが未読とした 3 点を読み取りで確認した。
- src・試験は変えていない。

### 確認できた事実
- 終了条件 3 の試験（どちらも 62760fcf のルート `npm test` exit 0 に含まれる）:
  - stdio `packages/client/test/host-distinct-stdio.test.ts`
    - 154 行 `name conflict, broker refusal, lost answer, request never sent and explicit close are different results on one session`（名前競合、曖昧送信、明示 close）
    - 234 行 `a start that cannot register ends the host: no MCP session, no tool result that reads as a send failure`（未登録）
    - 253 行 `a pushed notice whose message id repeats on the broker switched to is delivered too`（通知 ID 衝突）
  - Nuxt / SDK `packages/nuxt/test/host-distinct.test.ts`
    - 170 行 `name conflict, broker refusal, lost answer, request never sent, not started and explicit close are different results`（名前競合 `NAME_TAKEN`、曖昧送信 `SEND_UNCONFIRMED`、未送信 `ECONNREFUSED`、未登録 `NOT_CONNECTED`、明示 close `CLOSED`）
    - 287 行 `a pushed message whose id repeats on the broker switched to is delivered too`（通知 ID 衝突）
  - Web host: 区別の試験は無い。Web の試験 9 ファイルに `NAME_TAKEN`・`SEND_UNCONFIRMED`・`BROKER_START_FAILED` の語は 0 件。あるのは `host-recovery-web.test.ts` の、停止中の tool が `ECONNREFUSED` を返すことと、障害の前後で配信 id が重複しないことの検査。`hosts/web.ts` 154 行は event の key を `${broker.id || broker.url}:${m.id}` にしている。Web host で broker を切り替えたときの同じ message id の試験があるかは確認していない。
- 独立レビュー（run 17927）: 高 該当なし、中 該当なし。
  - 移した src 6 ファイル（`hosts/web.ts`、`web.ts`、`web/{events,http,webhook}.ts`、`mcp.ts`）は 6d5ca0b・f3950d48 と blob が一致。
  - `mcp.ts` は dispatcher の抽出。register / poll / heartbeat / send / 復旧 / 未読は `mcp.ts` に無い。
  - `build.config.ts` は `src/web` の追加のみ、`package.json` は `./web` の追加のみ、`core/src/index.ts` は `KEEP_UNREAD` の再 export のみ。
  - 移した src の import に mesh snap・cli・`peer.ts` は無い。
  - 認証は各 MCP リクエストの dispatch 前（`http.ts` 213–220 行）で、broker の生死はこの分岐に入らない。
  - 低: `package.json` の `./web` に `types` が無い。`/health` は認証前に 200 を返す（6d5ca0b と同一）。stdio の不正 JSON-RPC の `onError` が同期から microtask になる。
- レビューが未読とした点の確認（読み取り）:
  - 親 8cebb139 の `packages/core/src/broker-info.ts` の `BrokerInfo` に `url` と `id` がある。
  - `packages/client/src/main.ts` と `src/hosts/*.ts` に `onError` の語は grep で 0 件。
  - `startBrokerPort` の `onSpawn` は port を待つ前に、試行ごとに呼ばれる（`test/helpers.ts` 59–64 行）。
- 2026-12-28 01:12 JST の読み取りで、PR #48 は OPEN・MERGEABLE・CLEAN、head 20dbe63a、`closingIssuesReferences` は [36]。Issue #36 は OPEN。GitHub の `int/broker-recovery-30` は 8cebb139。

### テスト・検証
- この追記の範囲では試験を実行していない。最後の実行は追記 18 の 62760fcf（`npm run typecheck` exit 0、ルート `npm test` exit 0）。

### 未実施・未確認
- Web host 上での名前競合・曖昧送信・未登録・明示 close の区別の試験、Web host での broker 切替時の同じ message id の試験。追加していない（指示は「追加実装は実害がある場合のみ」）。要否は sam の判断。
- レビューが未読のまま残した点: query token と webhook の試験ファイルの中身。
- 低の 3 件は対応していない。
- 追記 18 の「未実施・未確認」（Native、親での一体回帰、復旧時間の複数回計測、実 broker・別ホスト、PR #21 の残りの扱い、master・develop・release・本番）はそのまま残っている。

### 再開手順
1. `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-f-web-36-min refs/heads/int/broker-recovery-30` で GitHub 側の SHA を読み、local `wt-br-f-web-36` の HEAD と比べる。
2. `check_messages` で sam の返答を読む。この追記の最終結果（試験の対照、レビュー結果、最終 SHA f382fdcf、未実証・判断待ち）は、2026-12-28 01:14 JST に sam（agent-messenger、wlkcok91）へ pull で送信済み。再送しない。この行を書いた時点で返答は届いていない。送信後の読み取りで PR #48 は OPEN・MERGEABLE・CLEAN、head f382fdcf、`closingIssuesReferences` は [36]、Issue #36 は OPEN。この行を直した文書だけの commit が f382fdcf の上に載るので、PR #48 の head は報告した f382fdcf より 1 commit 進んでいる（コードと試験は 62760fcf のまま）。
3. merge は sam が判断する。こちらでは merge しない。merge された後は、親で build・typecheck・`npm test` の一体回帰を 1 回実行して報告する。

## 2026-12-28 01 時台 JST 追記 18（#36 Web の当時の記録。最新は上の追記 19）: Web MCP host を復旧済みの親へ最小差分で移し、broker 障害復旧を検証、PR #48 を作成（br/br-f-web-36-min）

対象: worktree `wt-br-f-web-36`、branch `br/br-f-web-36-min`。コードと試験の head は 62760fcf（親 8cebb139 の上に e191b1c1・62760fcf の 2 commit）。この追記の commit はその上に載る文書だけの commit。push の有無は `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-f-web-36-min` で確かめること。`origin` は Gitea の mirror なので push 先にしない。下の追記 17 以前は当時の記録で、#36 の Web について食い違う箇所はこの節が最新。

### 受けた指示（agent-messenger、sam-http、2026-12-27T15:43:28Z）
- #37 は PR #47（943713a）を親 `int/broker-recovery-30` に merge 済み（8cebb139）、#37 は close 済み。自分の #37 の枝・worktree は祖先確認後だけ片付ける。
- 残る #36 Web MCP を進める。以前の Web 候補 `br/br-f-host-36` f3950d48 と PR #21 6d5ca0b は比較対象で、全体を親に丸ごと merge しない。
- 親 8cebb139 を基点に、Web HTTP initialize → Events 通知 → auth / verification callback、broker 障害復旧の実経路を最小差分で接合・検証する。既存の Web 仕様・認証は変えない。
- 修正が要るなら #36 の既存範囲のみ、正式 Development と `Closes #36` の PR。Native / SDK / Nuxt は既存入口があれば親 #30 で最終一体回帰、未実証は報告。
- main / master / develop、配布、本番は変えない。終了条件の実測と最終 SHA を提出し、親への merge は sam が判断する。

### 実施内容
- 親 8cebb139 から `br/br-f-web-36-min` を作り、PR #21 の head 6d5ca0b（local の検証 branch `br/br-f-web-36` b05d5f9e に merge 済みのもの）から 18 ファイルだけを移した（e191b1c1）。
  - 移したもの: `packages/client/src/hosts/web.ts`、`src/web.ts`、`src/web/{events,http,webhook}.ts`、`src/mcp.ts`、`packages/core/src/index.ts`（`KEEP_UNREAD` の export）、`packages/client/build.config.ts`、`packages/client/package.json`、Web の試験 9 ファイル。
  - 移していないもの: mesh snap（broker・protocol）、cli、`peer.ts` の git timeout とその試験（`web-git-hang`）、docs、scripts。
- 試験 `packages/client/test/host-recovery-web.test.ts` の 2 点を #37 の決めごとにそろえた（62760fcf）。client state を試験の一時 directory の中に置く（`AGENT_MESSENGER_CLIENT_STATE`）。broker の停止を spawn の時点で登録する（`startBrokerPort` の第 2 引数）。src は変えていない。
- `br/br-f-web-36-min` を GitHub へ push し、PR #48 を作成した（base `int/broker-recovery-30`、https://github.com/unagents/agent-messenger/pull/48 ）。merge はしていない。
- PR #48 を Issue #36 に GraphQL `addCloseIssueReferences`（入力は `issueId` と `pullRequestIds`）で紐付けた。取り消しは `removeCloseIssueReferences`。本文の `Closes #36` だけでは紐付かなかった。1 回目は入力名を誤って失敗し（何も変わらず）、2 回目で成功した。

### 確認できた事実
- 親との差分は 18 ファイル、5221 行追加・51 行削除。merge-base は 8cebb139。
- `hosts/web.ts`、`web.ts`、`web/`、`mcp.ts` は 6d5ca0b と差分 0。
- `host-recovery-web.test.ts` は 1 つの MCP HTTP session で次を通る: Bearer token 付きの `initialize`（200、`mcp-session-id`）、`events/subscribe`（webhook）と署名付き verification callback（challenge を返す、1 回）、停止前の `list_peers`・`send_message`・Events 配信・`check_messages`、broker 停止中の tool が `Error (<tool>): ... ECONNREFUSED` を返し session 数・購読数が変わらず `events/list`・`tools/list` が応答し fatal 0、同じ port と state での broker 再起動後に Web host の再起動・`initialize`・`events/subscribe` のやり直しなしで tool が成功に戻る、復旧後の pull・push が停止前に購読した callback へ署名付きで届く（配信 id の重複なし、`check_messages` で pull の本文は 1 回）、全体で `initialize` 1・`events/subscribe` 1・verification 1。
- 紐付けの後の読み取りで、PR #48 は OPEN、MERGEABLE、CLEAN、head 62760fcf、`closingIssuesReferences` は [36]。Issue #36 は OPEN、`closedByPullRequestsReferences` は [44, 48]。PR #48 に CI の check は報告されていない（0 件）。
- 2026-12-28 01:02 JST の読み取りで、local に branch `br/br-g-e2e-37` は無く、GitHub の `refs/heads/br/br-g-e2e-37` も無く、directory `wt-br-g-e2e-37` も無い。
- local だけの検証 branch `br/br-f-web-36`（b05d5f9e、PR #21 を丸ごと merge した構成）は残っている。push していない。

### テスト・検証（62760fcf）
- `npm run typecheck` exit 0。
- ルート `npm test` exit 0: broker 21 ファイル 257 件、messenger 4 ファイル 55 件、client 66 ファイル 578 件、core 35 ファイル 320 件、nuxt 10 ファイル 81 件、protocol 4 ファイル 44 件。
- Web の 6 試験ファイルだけの実行（`host-recovery-web`、`web-e2e`、`web-events`、`web-http`、`web-webhook`、`web-reconnect`）: 78 件通過。
- 1 回の実測で、再起動から tool の成功まで 94 ms（`WEB_RECOVERED_MS`）、復旧の前後で peer id は同じ。
- 試験後の残留プロセス 0、一時 directory 0。
- この追記の commit（文書だけ）の後は試験を再実行していない。

### 未実施・未確認
- Native: `packages/client-darwin-arm64`・`packages/client-linux-x64` は `package.json` だけで試験の入口がない。未実証。
- SDK・Nuxt は `packages/nuxt/test/host-recovery.test.ts`、stdio は `packages/client/test/host-recovery-stdio.test.ts` が上の `npm test` に含まれる。PR #48 を親へ merge した後の親での一体回帰は未実施。
- 復旧時間の複数回の計測（94 ms は 1 回の値）。
- 独立レビュー。
- 実 broker・別ホストでの確認、Perry native build、Node 配布物での実行。
- 移さなかった PR #21 の部分（mesh snap、cli、`peer.ts` の git timeout、docs、scripts）の扱い。PR #21 は OPEN のまま。
- master・develop・release・本番への反映（指示により行わない）。

### 再開手順
1. `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-f-web-36-min refs/heads/int/broker-recovery-30` で GitHub 側の SHA を読み、local `wt-br-f-web-36` の HEAD と比べる。
2. `gh pr view 48 -R unagents/agent-messenger --json state,mergeable,mergeStateStatus,headRefOid,closingIssuesReferences` で PR の状態を読む。
3. `check_messages` で sam の返答を読む。完了報告（最終 SHA 972b7ceb、PR #48、Development、実測、未実証）は 2026-12-28 01:05 JST に sam（agent-messenger、wlkcok91）へ pull で送信済み。この行を書いた時点で返答は届いていない。再送しない。この行を直した文書だけの commit が 972b7ceb の上に載るので、PR #48 の head は報告した 972b7ceb より 1 commit 進んでいる（コードと試験は 62760fcf のまま）。
4. merge は sam が判断する。こちらでは merge しない。merge された後は、親で build・typecheck・`npm test` の一体回帰を 1 回実行して報告する。

## 2026-12-28 0 時台後半 JST 追記 17（#37 子 branch の最新）: fallback broker の後始末から pid への signal を削除し、stop file だけにした dd513cb（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`。試験コードの head は dd513cb（d287aab の上）。この追記の commit はその上に載る。この追記を書いた時点で GitHub の同 branch と PR #47 の head は d287aab（dd513cb 以降は未 push）。push の有無は `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37` で確かめること。`origin` は Gitea の mirror なので push 先にしない。下の追記 16 以前は当時の記録で、食い違う箇所はこの節が最新。

### 受けた指示（agent-messenger、sam-http、2026-12-27T15:34:55Z）
- fallback の停止は stop file で成立しているので、`ps` 照合後の pid への SIGTERM / SIGKILL の経路を削除する。stop file で期限内に止まらなければ試験失敗として記録する。
- 直接保持する `ChildProcess` への停止は維持する。pid の再利用を確実に排除できないまま第三者を止める経路を試験に残さない。
- 既存 src は変えない。E2E 13 件と typecheck と必要最小の回帰を 1 回。この差分だけ最終報告する。OS / native / Web の未実証は明記したままにする。#37 完了後の親 merge は sam が判断する。

### 実施内容（dd513cb。試験 2 ファイルのみ、15 行追加・76 行削除）
- `negative-e2e.test.ts` と `recovery-e2e.test.ts` の fallback broker の後始末から、`ps` による command line の照合（`runsWrapper`・`psFailed`）と、pid file から読んだ pid への SIGTERM / SIGKILL を削除した。`execFileSync` の import も削除した。
- 後始末は stop file を書き、記録した pid がすべて居なくなるのを最大 10 秒待つ。残っていれば signal を送らずに後始末を error にする（文言は `recorded fallback broker pid ... is still alive 10 s after the stop file was written: no signal was sent, not stopped`）。pid file は見るたびに読み直す。
- 2 ファイルに残る `process.kill` は生死を見る signal 0（`pidGone`）だけ。`ChildProcess` を直接持つ `stop()`（SIGTERM、5 秒後に SIGKILL、さらに 5 秒後に error）は変えていない。
- 追記 16 の「実施内容」の fallback broker の項（3 秒待って残れば SIGTERM / SIGKILL）と、「未実施・未確認」の 1 項目め（signal の経路の pid 再利用、`ps` の失敗の経路）は、この commit で対象の経路ごと無くなった。

### 確認できた事実
- dd513cb と同じ内容の作業ツリーで、ルートの `npm run typecheck` は exit 0。E2E 3 ファイル（`negative-e2e`・`recovery-e2e`・`recovery-evidence-e2e`）は 3 ファイル 13 件が通過（46.27 秒）。client package の `npx vitest run` は 57 ファイル 466 件が通過（63.55 秒）。各 1 回。
- 各実行後、試験由来の一時 directory（`am-neg-*`・`am-recovery-*`・`am-ev-*`）とプロセス（`broker-wrapper.mjs`、この worktree の broker / client の `dist/main.mjs`）は 0。
- `grep` で `execFileSync`・`psFailed`・`runsWrapper`・`signal("SIG` は E2E 3 ファイルに 0 件。`git diff --stat 7c6cdec HEAD -- 'packages/*/src' packages/client/test/resolve.test.ts` は空。
- client package の実行での `negative-e2e` の実測: strict は observedMs 12010、recoveredMs 84、起動回数 2。preferred control は movedMs 1547。log は開発機の `/tmp/br-g-37-client-stoponly.log` と `/tmp/br-g-37-e2e-stoponly.log`（再起動で消え得る）。
- PR #47 は OPEN、base `int/broker-recovery-30`、MERGEABLE / CLEAN、head d287aab（push 前に読んだ値）。

### 未実施・未確認
- ルートの `npm test`（全 package）は dd513cb では実行していない。実行したのは typecheck、E2E 3 ファイル、client package の全試験（sam の指示の「必要最小回帰」）。broker など他 package の試験は 7a61792 の時点の結果（追記 16）が最後。
- fallback broker が stop file に従わずに 10 秒残る経路（後始末が error になる経路）は、実際に起こして試していない。その場合プロセスは残り、試験は失敗として記録される（止める手段を試験は持たない）。
- wrapper が pid file に書く前に残る場合は検出できない（追記 16 と同じ）。
- `stop()` の再入ガードと `p.kill` の戻り値 false の扱いは変えていない。
- `resolve.test.ts` の失敗（追記 14）の原因は未確定のまま。この節の実行では出ていない。
- native binary、Windows / Linux、別の物理 host 2 台、Web、既定値での所要時間は未実証のまま（追記 14）。
- この追記を書いた時点で、dd513cb の push、PR #47 の本文への反映、sam への最終報告はまだ。済んだら下に「後から更新」の行を足す。
- 後から更新（2026-12-28 JST、追記 17 の commit 363bdee の後）: 上の 3 つは済んだ。冒頭の「GitHub と PR #47 の head は d287aab（未 push）」とこの行の 1 つ上は古い状態。
  - dd513cb と 363bdee を GitHub の `br/br-g-e2e-37` へ force なしで push した（`d287aab..363bdee`、push 後の `git ls-remote` は 363bdee）。
  - PR #47 の本文に「追加: dd513cb（fallback broker の停止は stop file だけ）」の節を「未実施・未確認」の直前へ足し、7a61792 の節に signal の経路は dd513cb で削除済みという注記を入れ、読み戻した（書いた内容との差は末尾の改行 1 つ）。その時点の PR は OPEN、head 363bdee、MERGEABLE / CLEAN、base `int/broker-recovery-30`、closing issue は #37、`gh pr checks 47` は「no checks reported」。更新前の本文は開発機の `/tmp/br-g-37-pr47-body.before-dd5.md`（再起動で消え得る）。
  - 1 回目の本文更新の command は `sh` の構文エラー（`<( )`）で `gh pr edit` まで進まず、何も書き込まれなかった。`<( )` を使わない形でやり直して上の結果になった。
  - sam (agent-messenger、wlkcok91) へこの差分だけの最終報告を pull で送った（差分、SHA、PR、実測、未実証）。返答はこの行を書いた時点で届いていない。再送しない。
  - merge はしていない（sam が判断する）。この行を足す docs だけの commit が 363bdee の上に載る。下の「次に再開する手順」の 1〜3 は済みで、残るのは sam の返答を `check_messages` で読んで従うことだけ。

### 次に再開する手順
1. `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37` と `git rev-parse HEAD` を比べる。GitHub が古ければ `git push https://github.com/unagents/agent-messenger.git br/br-g-e2e-37:br/br-g-e2e-37`（force なし）で送る。
2. PR #47 の本文に dd513cb の節を足し、7a61792 の節の「残れば SIGTERM / SIGKILL」の記述が古いことを書き、読み戻す。
3. sam (agent-messenger) へこの差分だけの最終報告を送る。送信済みなら再送しない。merge は sam が判断するので、こちらでは merge しない。

## 2026-12-28 0 時台後半 JST 追記 16（#37 子 branch の当時の記録。最新は上の追記 17）: 未対応だった中 2・5 と低（名前の完全一致、client state の置き場所）に対応 7a61792（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`。試験コードの head は 7a61792（7c6cdec の上）。この追記の commit はその上に載る。この追記を書いた時点で GitHub の同 branch と PR #47 の head は 7c6cdec（7a61792 以降は未 push）。push の有無は `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37` で確かめること。`origin` は Gitea の mirror なので push 先にしない。下の追記 15 以前は当時の記録で、食い違う箇所はこの節が最新。

### 受けた指示（agent-messenger、sam-http、2026-12-27T15:18:59Z）
- 中 2・5 は #37 の範囲内。試験が生成し所有する子プロセスだけを起動時点から追跡し、PID が不確実なら第三者に signal を出さず、起動直後の失敗でも後始末できる構造に絞って直す。
- 低は、名前の完全一致、state が試験専用領域に限られることの確認、コメントと検査の整合のみ。
- `packages/*/src` と既存の `resolve.test.ts` には触れない。対象 E2E と全体試験は最終版で 1 回。差分の最終レビューで高・中の実害が無いことを確かめる。同じレビューを繰り返さない。安全に限定できない経路は検査を失敗させる。
- 追加要件を作らず完了報告する（最終 SHA、PR、Development、実測、未実証）。merge は sam が判断する。

### 実施内容（7a61792。試験 4 ファイルのみ、53 行追加・31 行削除）
- `helpers.ts`: `startBrokerPort` に `onSpawn` を足した。spawn した各プロセス（再試行の各回）を、port を待つ前に呼び出し側へ渡す。3 試験の broker の起動はすべてこれで `stop` を登録する形に変えた（以前は helper が戻ってから登録していたので、起動が失敗すると登録されなかった）。
- `helpers.ts`: `peerNames` を足した。`list_peers` の出力の `Name: <name>` の行から名前を行単位で取り出す。3 試験の名前の検査 6 か所を、部分一致からこの完全一致に変えた。
- `negative-e2e.test.ts` と `recovery-e2e.test.ts` の fallback broker（client が起動するので試験は handle を持たない）: wrapper が stop file を見る（broker を読み込む前に 1 回、その後 100 ms ごと）。在れば自分で exit 0 する。後始末はまず stop file を書き、記録した pid がすべて居なくなるのを 3 秒待つ。居なくなれば signal は 1 つも送らない。残ったときだけ、従来どおり command line が試験の wrapper を含む pid に SIGTERM、5 秒後に SIGKILL を送り、それでも残れば後始末を error にする。pid file は見るたびに読み直す（`recovery-e2e` は以前、後始末の開始時に 1 回読むだけだった）。
- 3 試験とも `AGENT_MESSENGER_CLIENT_STATE` を試験の一時 directory の中の `client-state.json` にした（以前は `baseEnv()` の値で、`tmpdir()` 直下の `am-test-no-client-state-<pid>.json`）。

### 確認できた事実
- 7a61792 と同じ内容の作業ツリーで、ルートの `npm run typecheck` は exit 0、ルートの `npm test` は exit 0（257・55・466・320・81・44 件が通過）。各 1 回。実行後、試験由来の一時 directory（`am-neg-*`・`am-recovery-*`・`am-ev-*`）とプロセス（`broker-wrapper`、この worktree の broker / client の `dist/main.mjs`）は 0。
- その前に E2E 3 ファイルだけを 1 回実行し、13 件通過、残留 0。
- `git diff --stat 7c6cdec 7a61792 -- packages/*/src packages/client/test/resolve.test.ts` は空（どちらも変えていない）。
- 7a61792 の差分 4 ファイルを全文読んだ。高・中に当たる実害は見つけていない（作業者自身の確認。独立レビューには出していない）。
- この `npm test` の `negative-e2e` の実測: strict は observedMs 12009、recoveredMs 81、起動回数 2。preferred control は movedMs 1554。`recovery-e2e` の s1-flap は downToReachableMs 606。全文は開発機の `/tmp/br-g-37-test-final.log`（再起動で消え得る）。
- PR #47 は OPEN、base `int/broker-recovery-30`、MERGEABLE / CLEAN、closing issue は #37、`gh pr checks 47` は「no checks reported」（head が 7c6cdec の時点で読んだ値）。

### 未実施・未確認
- fallback broker が stop file に従わずに残った場合の signal の経路は、`ps` で command line を確かめてから signal を送るまでの間の pid の再利用を防いでいない（コメントに明記）。この経路と、`ps` が exit 1 以外で失敗する経路は、実際に起こして試していない。
- wrapper が pid file に書く前に残る場合は検出できない。
- `stop()` の再入ガードと `p.kill` の戻り値 false の扱いは変えていない（sam の指示の範囲外）。`stop()` のコメント「Only this pid is signalled」も変えていない。
- `resolve.test.ts` の失敗（追記 14）の原因は未確定のまま。手当てはしていない。この節の `npm test` 1 回では出ていない。
- 追記 14 の「未実施・未確認」のうち、native binary、Windows / Linux、別の物理 host 2 台、既定値での所要時間は引き続きそのまま。
- この追記を書いた時点で、7a61792 の push、PR #47 の本文への反映、sam への完了報告はまだ。済んだら下に「後から更新」の行を足す。
- 後から更新（2026-12-28 JST、追記 16 の commit 76a90c8 の後）: 上の 3 つは済んだ。冒頭の「GitHub は 7c6cdec（未 push）」とこの行の 1 つ上は古い状態。
  - 7a61792 と 76a90c8 を GitHub の `br/br-g-e2e-37` へ force なしで push した（`7c6cdec..76a90c8`、push 後の `git ls-remote` は 76a90c8）。
  - PR #47 の本文に「追加: 7a61792（未対応だった中 2・5 と低の一部）」の節を「未実施・未確認」の直前へ足し、読み戻した（138 行目）。その時点の PR は OPEN、head 76a90c8、MERGEABLE / CLEAN、base `int/broker-recovery-30`、closing issue は #37、`gh pr checks 47` は「no checks reported」。更新前の本文は開発機の `/tmp/br-g-37-pr47-body.before-7a6.md`（再起動で消え得る）。
  - sam (agent-messenger、wlkcok91) へ完了報告を pull で送った（最終 SHA、PR、Development、実測、未実証）。返答はこの行を書いた時点で届いていない。再送しない。
  - merge はしていない（sam が判断する）。この行を足す docs だけの commit が 76a90c8 の上に載る。下の「次に再開する手順」の 1〜3 は済みで、残るのは sam の返答を `check_messages` で読んで従うことだけ。

### 次に再開する手順
1. `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37` と `git rev-parse HEAD` を比べる。GitHub が古ければ `git push https://github.com/unagents/agent-messenger.git br/br-g-e2e-37:br/br-g-e2e-37`（force なし）で送る。
2. PR #47 の本文に 7a61792 の節を「未実施・未確認」の直前へ足し、読み戻す。
3. sam (agent-messenger) へ完了報告を送る（最終 SHA、PR、Development、実測、未実証）。送信済みなら再送しない。merge は sam が判断するので、こちらでは merge しない。

## 2026-12-28 0 時台 JST 追記 15（#37 子 branch の当時の記録。最新は上の追記 16）: 6fd2b01 の独立レビュー（高 0・中 6・低 4）のうち中 4 件に対応 711dc00（ps の失敗を「居ない」と読まない、接続先を address と port で照合、第三の peer の配信済み未 ACK の確認、negative-e2e の fallback の後始末）（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`。試験コードの head は 711dc00（0bf6e0f の上）。この追記の commit はその上に載る。この追記を書いた時点で GitHub の同 branch と PR #47 の head は 0bf6e0f（711dc00 以降は未 push）。push の有無は `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37` で確かめること。`origin` は Gitea の mirror なので push 先にしない。下の追記 14 以前は当時の記録で、食い違う箇所はこの節が最新。

### 実施内容
- 6fd2b01 の試験コードを独立レビューに出した（差分を依頼文に貼り、レビュー側は道具を使わず、試験も実行していない）。結果は高 0・中 6・低 4。
- 711dc00（試験 3 ファイルのみ、54 行追加・12 行削除。`packages/*/src` は変えていない）で中 1・3・4・6 に対応した:
  - `recovery-e2e.test.ts` と `negative-e2e.test.ts` の fallback broker の後始末: `ps` が exit 1（該当プロセスなし）以外で失敗した pid を記録する。その pid が生きていれば signal は送らず、「alive but ps could not show its command line」として後始末の error にする（以前は `ps` の失敗をすべて「居ない」と読んでいた）。
  - `negative-e2e.test.ts` の fallback broker の後始末を `recovery-e2e.test.ts` と同じ形にした: 記録した pid の command line が試験の wrapper を含むときだけ signal を送る。SIGTERM、5 秒待ち、SIGKILL、5 秒待ちの後に残っていれば error にする（以前は pid の照合なし、SIGKILL の例外は未処理、残存の報告なし）。
  - `recovery-e2e.test.ts` の `round`: `get_broker` の 1 行目の url を `new URL(url).host` にして `127.0.0.1:<port>` と等しいことを確かめる（以前は port だけの正規表現）。
  - `recovery-evidence-e2e.test.ts`: 第三の peer（ev-ghost）の id について `/get-buffered-messages` が空であることを確かめる（`/poll-messages` は未配信分しか返さないため）。

### 確認できた事実
- 711dc00 でルートの `npm run typecheck` は exit 0。ルートの `npm test` は exit 0（257・55・466・320・81・44 件が通過）。実行後、試験由来の一時 directory とプロセス（`broker-wrapper.mjs`、この worktree の broker / client の `dist/main.mjs`）は 0。
- commit の直前の作業ツリー（711dc00 と同じ内容）で、E2E 3 ファイル（`negative-e2e`・`recovery-e2e`・`recovery-evidence-e2e`）を 2 回実行し、各回 13 件通過、型検査 exit 0、残留 0。
- 追記 14 に書いた `resolve.test.ts` の失敗は、711dc00 での `npm test` 1 回では出ていない。

### 未実施・未確認
- レビューの中 2・5 と低 4 件は未対応。要旨は次のとおり（PR #47 の本文の「追加: 6fd2b01 の独立レビューと 711dc00」にも同じ内容を書いた。レビュー本文の全文は jai-tui の session 履歴のサブ実行 16259 に在る）。
  - 中 2: command line の確認から signal までの間に pid が再利用される隙間は閉じていない。生きている fallback の command line に wrapper の path が出ない場合は signal を送らない。レビューの案は process group で止める形。
  - 中 5: cleanup の登録より前に起動したプロセス（helper が handle を返す前に失敗した場合）と、pidFile に書く前の fallback broker は、残っても error にならない。
  - 低: `stop()` の `done` に再入ガードが無く、`p.kill` の戻り値 false を見ていない。`list_peers` の名前検査が部分一致（直後の id の完全一致が本体）。一時 directory の外に書かれる state は確かめていない。コメントの文言が検査より強い箇所（「Only this pid is signalled」など）。
- 711dc00 の差分は独立レビューを受けていない。
- `ps` が exit 1 以外で失敗する経路は、実際に起こして試していない（コードを書いただけ）。
- `ps` で command line を確かめてから signal を送るまでの間の pid の再利用は防いでいない（コメントに明記）。
- `resolve.test.ts` の失敗の原因は引き続き未確定。手当てはしていない。
- 追記 14 の「未実施・未確認」のうち、実測値の表を測り直していないこと、native binary、Windows / Linux、別の物理 host 2 台、既定値での所要時間は引き続きそのまま。
- （後から更新）711dc00 とこの追記の最初の commit 60fafff は GitHub へ push 済み（force なし）。その後の `gh pr view 47` は OPEN、head=60fafff、MERGEABLE / CLEAN。PR #47 の本文に「追加: 6fd2b01 の独立レビューと 711dc00」の節を「未実施・未確認」の直前へ足し、読み戻しで節が在ることを確かめた（更新前の本文は開発機の `/tmp/br-g-37-pr47-body.before-711.md`。再起動で消え得る）。merge はしていない。
- （後から更新）sam への 711dc00 の報告は送信済み（2026-12-28 0 時台 JST、agent-messenger の pull、宛先 sam (wlkcok91)）。内容は、レビューの結果（高 0・中 6・低 4）、711dc00 で対応した中 4 件、711dc00 での型検査と `npm test` の結果、未対応の中 2・5 と低 4 件、push 済みの head 34decab と PR #47 の状態、未対応分を #37 の中で扱うか別 Issue にするか merge 判断に進むかの相談。再送しない。この行を書いた時点で sam からの返信は無い。送信の後に読んだ PR #47 は OPEN、head=34decab、MERGEABLE / CLEAN、`gh pr checks 47` は「no checks reported」。merge はしていない。この行の書き換えだけの commit が 34decab の上に載る。

### 次に再開する手順
1. `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37` と `git rev-parse HEAD` を比べる。GitHub が古ければ `git push https://github.com/unagents/agent-messenger.git br/br-g-e2e-37:br/br-g-e2e-37`（force なし）で送る。
2. PR #47 の本文への 711dc00 の節の追加は済み（上の「後から更新」の行）。やり直さない。
3. sam (agent-messenger) への 711dc00 の報告は送信済み（上の「後から更新」の行）。再送しない。`check_messages` で返信を確かめ、指示があれば従う。merge は sam が判断するので、こちらでは merge しない。
4. 中 2・5 と低 4 件（要旨は上の「未実施・未確認」）の扱いは、3 の報告の中で sam に相談済みで、返信待ち。指示が来るまで着手しない。

## 2026-12-28 0 時台 JST 追記 14（#37 子 branch の当時の記録。最新は上の追記 15）: bf836c7 を GitHub へ push 済み、PR #47 に反映、ルートの npm test を 2 回実行（1 回目は resolve.test.ts の 1 件が失敗、2 回目は全通過）（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`。試験コードと運用文書の head は bf836c7（6fd2b01 の上に docs の commit）。この追記の commit はその上に載る。下の追記 13 以前は当時の記録で、食い違う箇所はこの節が最新。

### 実施内容
- bf836c7 を `git push https://github.com/unagents/agent-messenger.git br/br-g-e2e-37:br/br-g-e2e-37`（force なし）で送った。50ba414..bf836c7。Gitea（`origin`）へは送っていない。
- bf836c7 でルートの `npm test`（全 package）を 2 回実行した。
- 1 回目に失敗した試験を単独で 3 回再実行した。

### 確認できた事実
- push の後、`git ls-remote` で GitHub の同 branch は bf836c7。`gh pr view 47` は OPEN、head=bf836c7、mergeable=MERGEABLE、mergeStateStatus=CLEAN。`gh pr checks 47` は「no checks reported」（CI の check は無い）。
- ルートの `npm test` 1 回目: exit 1。client の `test/resolve.test.ts`「UDP discovery finds the broker when no env and no config (source discovery)」の 1 件が失敗（111 行目の `startBroker` が `broker did not start`、`test/helpers.ts:44`）。client は 57 ファイル中 56 通過、466 件中 465 通過。broker 257 件、messenger 55 件、core 320 件、nuxt 81 件、protocol 44 件は通過。
- その試験を `packages/client` で `npx vitest run test/resolve.test.ts` として単独で 3 回: 各回 exit 0、4 件通過。
- ルートの `npm test` 2 回目: exit 0。broker 257 件、messenger 55 件、client 57 ファイル 466 件、core 320 件、nuxt 81 件、protocol 44 件が通過。
- 2 回の実行の後、`broker-wrapper`・`am-recovery-e2e`・`am-negative`・`am-evidence` を含むプロセスは 0、作業ツリーに未 commit の変更は無かった。
- `packages/client/test/resolve.test.ts`、`packages/client/src`、`packages/core/src` は ee68cb8 から bf836c7 まで変わっていない。

### 未実施・未確認
- 1 回目の失敗の原因は未確定。失敗した試験は port を空き確認なしの乱数（broker は 19100〜19599、discovery は 19700〜19899）で選んでいるので、並行する他の試験や他のプロセスとの port の衝突が候補だが、確かめていない。再現は全体 2 回中 1 回で、単独 3 回では出ていない。手当てはしていない。
- 中 5 件を直した後の版（6fd2b01）は、独立レビューを受けていない。
- 追記 13 の「未実施・未確認」のうち、ルートの `npm test` 以外（低の未対応分、実測値の表を測り直していないこと、native binary、Windows / Linux、別の物理 host 2 台、既定値での所要時間）は引き続きそのまま。

### 次に再開する手順
1. `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37` と `git rev-parse HEAD` を比べ、この追記の commit が GitHub に在ることを確かめる。無ければ force なしで push する。
2. sam への結果報告は送信済み（2026-12-28 0 時台 JST、agent-messenger の pull、宛先 sam (wlkcok91)。内容は push 済みの head 31dfb1a、PR #47 の状態、npm test の 2 回の結果と未確定の失敗 1 件、`resolve.test.ts` を別 Issue にするかの相談）。再送しない。この行を書いた時点で sam からの返信は無い。`check_messages` で返信を確かめ、指示があれば従う。送信の後に読んだ PR #47 は OPEN、head=31dfb1a、MERGEABLE / CLEAN。merge はしていない。この行の書き換えだけの commit が 31dfb1a の上に載る。
3. `resolve.test.ts` の失敗を扱う場合は、port を `freePort()` で取る形に変えるかを別 Issue として sam に相談する（#37 の差分の外）。
4. 余力があれば、6fd2b01 の独立レビューと、追記 13 の低の未対応分を扱う。

## 2026-12-27 23 時台後半 JST 追記 13（#37 子 branch の当時の記録。最新は上の追記 14）: 独立レビューの中 5 件に対応 6fd2b01（現在の登録 id への ACK の確認、接続先の照合、stop の後始末、後始末の失敗の報告）、運用文書に再起動と切替の違いを追記（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`。試験コードの head は 6fd2b01。この追記と `docs/broker-operations.md` の commit はその上に載る。この追記を書いた時点で GitHub の同 branch は 50ba414（6fd2b01 以降は未 push）。push の有無は `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37` で確かめること。`origin` は Gitea の mirror なので push 先にしない。下の追記 12 以前は当時の記録で、食い違う箇所はこの節が最新。

### 実施内容
- 6fd2b01（試験 3 ファイルのみ。`packages/*/src` は変えていない）:
  - `recovery-e2e.test.ts` の `round`: 各 step で、両 host に `get_broker` を呼び、筋書きの port（`portOf`）の broker につながっていることを確かめる。その broker の `/list-peers` で rec-b の登録が 1 件であることを確かめ、その id について `/get-buffered-messages` を呼ぶ。`check_messages` の前は本文が配信済み・未 ACK で 1 件、後は 0 件であることを確かめる。試験からの HTTP は status が ok でなければ error にする。
  - 同ファイルの fallback broker の後始末: 記録した pid のうち、signal の直前に `ps` の command line が試験の wrapper の path を含むものだけに SIGTERM・SIGKILL を送る。残った pid と、一時 directory を消せなかった場合は error にする。
  - `recovery-evidence-e2e.test.ts`: 第三の peer（ev-ghost）について、ev-a の `list_peers` に出ること、broker の `/list-peers` で同じ名前の id が poll する id と一致することを確かめてから、inbox が空であることを見る。対照として ev-ghost 宛ての pull 1 件が同じ poll で届くことを確かめる（最長 5 秒待つ）。
  - 3 ファイル共通: `stop()` は SIGTERM、5 秒後に SIGKILL、さらに 5 秒後も残っていれば pid を書いた error で終わる。どの終わり方でも両方の timer と listener を外す。signal を送れなかった場合も error にする。afterEach は後始末を全部実行した後、失敗があれば error にする。
- `docs/broker-operations.md`: 「broker の再起動と client の切替の違い（#37 の実測、0.14.5）」の節を追加した（再起動と切替の動き、切替後の ACK、停止中の送信、実測値の表、測定範囲と未実証）。
- 独立レビュー（いずれも読むだけで、試験は実行していない）:
  - run 15850: レビュー本文が返らず不成立。
  - run 15928: 6fd2b01 にする前の差分（依頼文に貼った範囲）が対象。高 0、中 5、低 3。中 5 件（第三 peer の id 照合、対照の poll の待ち、`stop` の例外時の timer 残り、fallback pid の再利用、`portOf` と実接続先の照合）は 6fd2b01 で対応した。

### 確認できた事実
- 6fd2b01 と同じ内容の作業ツリー（commit の直前）で、`packages/client` の `npx vitest run test/negative-e2e.test.ts test/recovery-e2e.test.ts test/recovery-evidence-e2e.test.ts` を 3 回: 各回 13 件通過。
- 同じ内容で `packages/client` の `npx vitest run`（client 全体）を 1 回: 57 ファイル 466 件通過。実行後、`broker-wrapper`・`am-recovery-e2e` を含むプロセスは 0。
- commit の直前にルートの `npm run typecheck` exit 0。
- 50ba414 から 6fd2b01 の差分は試験 3 ファイルのみ（194 行追加、41 行削除）。
- broker の `/list-peers` と `/get-buffered-messages` の handler（`packages/broker/src/handlers.ts`）は絞り込んで返すだけで、配信・ACK の状態を書き換えないことを読んで確認した。

### 未実施・未確認
- 6fd2b01 の内容でのルートの `npm test`（全 package）は実行していない。実行したのは client の package だけ。
- 中 5 件を直した後の版は、独立レビューを受けていない。
- run 15928 の低のうち未対応: `check_messages` の直前にもう一度 1 件であることを見ていない（`until` が真になってから `check` までの間は見ていない）。afterEach の error は `String(e)` で、元の stack は残らない。fallback pid は command line の確認から signal までの間の再利用は防いでいない（コメントに明記）。
- `docs/broker-operations.md` の実測値の表は、この節より前の 1 回の実行の値で、6fd2b01 では測り直していない。
- 追記 12 の「未実施・未確認」のうち、native binary、Windows / Linux、別の物理 host 2 台、既定値での所要時間は引き続き未実証。

### 次に再開する手順
1. `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37` で GitHub の head を見る。local の head と違えば、`git push https://github.com/unagents/agent-messenger.git br/br-g-e2e-37:br/br-g-e2e-37`（force なし）で送る。
2. PR #47 の head が更新されたことを `gh pr view 47 -R unagents/agent-messenger --json headRefOid,state` で確かめ、sam へ結果を返す。
3. ルートの `npm test` を 6fd2b01 以降の head で 1 回実行し、結果をこの文書に足す。
4. 余力があれば、修正後の版の独立レビューと、上の低の未対応分を扱う。

## 2026-12-27 23 時台 JST 追記 12（#37 子 branch の当時の記録。最新は上の追記 13）: 終了条件 2 の証拠試験を追加 0f9791a・ee68cb8（ACK の回数、channel の method と peer_down、成否不明の送信で再送 0）（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`。試験コードの head は ee68cb8。この追記の commit はその上に載る。この追記を書いた時点で GitHub の同 branch は 9b3cc81（0f9791a・ee68cb8 は未 push）。push の有無は `git ls-remote` で確かめること。下の追記 11 以前は当時の記録で、食い違う箇所はこの節が最新。

### 実施内容
- 追記 11 の「レビューの未対応分」のうち中 3 件（ACK の回数、通知の method と障害通知、timeout で成否が曖昧な送信）と、低のうち `stop` の上限に対応した。実装（`packages/*/src`）は変えていない。
- 0f9791a（試験 3 ファイル）:
  - `packages/client/test/recovery-evidence-e2e.test.ts` を新規に追加した（1 件）。実プロセスの broker と stdio host 2 つの間に、試験が持つ TCP 中継を置く。中継は `/send-message` と `/acknowledge-messages` の要求を記録し、指定した本文の送信に対して応答だけを切る（drop）か、返さずに保留する（hold、中継側の上限 15 秒）。要求そのものは必ず broker へ渡す。
  - 同ファイルの検査: 各 message の ACK が 1 回で、要求の `id` が受信者の登録 id であること。`kind` つきの通知がすべて `notifications/claude/channel` で届くこと。`watch_peer` の後に相手を閉じると `peer_down` が 1 回届くこと。応答を切った送信と保留した送信が `SEND_UNCONFIRMED` になり、`/send-message` の要求が本文ごとに 1 回であること。送信者自身と第三の peer に本文が届いていないこと。
  - `recovery-e2e.test.ts`: afterEach の後始末を try/catch で包んだ。`stop()` に 5 秒後の SIGKILL を足した。未 ACK の集計に state file の `held` を足した。送信者自身に本文が届いていないことの expect を足した。
  - `negative-e2e.test.ts`: 後始末の try/catch と、`stop()` の SIGKILL。
- 独立レビュー（いずれも試験コードを読むだけで、試験は実行していない）:
  - run 14619: 0f9791a にする前の版が対象。中の指摘 2 件を直してから 0f9791a を commit した。
  - run 14902: レビュー本文が返らず不成立。
  - run 14944: 0f9791a が対象。高 0、中 1（保留した送信が client 側の timeout で終わったことを expect していない）、低は下の「未実施・未確認」に挙げた。
- ee68cb8（`recovery-evidence-e2e.test.ts` のみ）: 保留した応答を閉じたのが client 側であること（中継の記録 `closedBy` が `client`）と、中継の 15 秒より前に終わったことの expect を足した。state file の確認に `held` を足した。

### 確認できた事実
- ee68cb8 と同じ内容の作業ツリー（commit の直前）で、ルートの `npm run typecheck` exit 0、ルートの `npm test` exit 0（257・55・466・320・81・44 件が通過。client は 465 件から 466 件へ）。実行後、試験由来のプロセスと一時 directory は 0。
- 同じ内容で `packages/client` の `npx vitest run test/recovery-evidence-e2e.test.ts test/recovery-e2e.test.ts test/negative-e2e.test.ts` を 1 回: 13 件通過（1・1・11 件）。
- その 1 回の実測: 保留した送信は 5002 ms で `SEND_UNCONFIRMED`（理由は `request timeout after 5000ms`）を返し、中継の記録は `heldMs` 5001、`closedBy` は `client`。client の POST の既定の上限は `packages/core/src/broker.ts` の 5000 ms。
- 統合 branch 2ed2875 との差分のうち `packages/*/src` は 0 ファイル。
- この追記を書く前の読み取りで、PR #47 は OPEN、head 9b3cc81。

### 未実施・未確認
- ee68cb8 の差分（expect の追加と `held` の集計）は独立レビューを受けていない。
- run 14944 の低の指摘で未対応のもの: 最後の再集計より後に来る ACK は数えない。`peer_down` の重複は最初の 1 件から 1.5 秒後までしか見ない。SIGKILL の後に `exit` が来ない場合の待ちに上限が無い。第三の peer が検査の時点で生きていることの再確認が無い。`helpers.ts` の `callTool` の上限はレビュー担当が読んでおらず未確認。
- 追記 11 の低のうち、空き port を取ってから使うまでの競合と、client state の path が後始末の対象外である点は未対応。
- 証拠試験の検査は Node の stdio host 2 つと開発機の Mac 1 台でのもの。実配布形態（native binary）、Web MCP、SDK / Nuxt、OS 別、別ホスト 2 台は未実施（追記 11 のまま）。
- 運用手順の差分の提出（`docs/broker-operations.md` は変えていない）。
- PR #47 の merge、Issue #37 の close、親の最終検証は未実施。
- `/register` の 401 を `UNAUTHORIZED` に分類するかは未決のまま（追記 11 を参照）。
- sam への報告（下の「追記 12 の commit（ccb253a）の後の状態」を参照）に対する返信は、その節を書いた時点で無い。
- 試験ファイルの追加後に `npm run build` はやり直していない（src は変えていない）。

### 追記 12 の commit（ccb253a）の後の状態（冒頭の「GitHub は 9b3cc81」より新しい）
- 0f9791a・ee68cb8・ccb253a を GitHub の `br/br-g-e2e-37` へ push した（force なし、宛先 ref を明示）。push の後の `git ls-remote` で同 branch は ccb253a、`int/broker-recovery-30` は 2ed2875。この節の commit はその上に載る。push の有無は `git ls-remote` で確かめること。
- PR #47 の本文に「追加: 終了条件 2 の証拠試験（0f9791a・ee68cb8）」の節を足し、差分のファイル数を 4 に直した。読み戻しで書いた内容と一致、OPEN、MERGEABLE、head ccb253a、`closingIssuesReferences` は [37]。更新前の本文は `/tmp/pr47-body-before.md`（リポジトリ外、消える可能性がある）。merge はしていない。
- agent-messenger で `sam` へ pull で続報を送信した（await_reply 登録済み）。内容は 0f9791a・ee68cb8・ccb253a、検証の結果、上の未実施。判断を求めた点は 3 つ: PR #47 の merge の前に ee68cb8 の再レビューと低の未対応分のどこまでを必須にするか、`/register` の 401 を `UNAUTHORIZED` に分類するか、運用手順の差分と native / Web / SDK / 別ホストでの実測を #37 の範囲に含めるか。送信直後の `check_messages` では返信は無い。

### 再開手順
1. `check_messages` で sam の指示を読む。
2. `cd wt-br-g-e2e-37 && git status --short && git log --oneline -4` と `git ls-remote https://github.com/unagents/agent-messenger.git refs/heads/br/br-g-e2e-37 refs/heads/int/broker-recovery-30` で、手元と GitHub の head を確かめる。GitHub 側が ee68cb8 より前なら、`git push https://github.com/unagents/agent-messenger.git HEAD:refs/heads/br/br-g-e2e-37`（force なし、宛先 ref を明示。`origin` は Gitea なので使わない。追記 4 の事故を参照）。
3. `gh pr view 47 -R unagents/agent-messenger --json state,mergeable,headRefOid,closingIssuesReferences` で PR の状態を確かめ、本文が古ければ証拠試験の内容を足す。
4. sam へ未報告なら、0f9791a・ee68cb8 の内容、レビューの結果、上の未実施を agent-messenger で `sam` へ pull で報告する。
5. sam の判断に従い、ee68cb8 の再レビュー、低の未対応分、運用手順の差分、merge のいずれかへ進む。

## 2026-12-27 22:41 JST 追記 11（#37 子 branch の当時の記録。最新は上の追記 12）: レビュー対応 8f62fc5、PR #47 を作成して Issue #37 に紐付け、分類差を #37 に記録（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`。試験コードの head は 8f62fc5（GitHub へ push 済み、`git ls-remote` で確認）。この追記の commit はその上に載る。push の有無は `git ls-remote` で確かめること。下の追記 10・9 は当時の記録で、食い違う箇所はこの節が最新。

### 受けた指示（agent-messenger、sam-http）
- 異 token の否定試験は、401 の拒否・host の終了・他 broker へ登録しない・broker 起動なしを必須にする。`UNKNOWN` という分類の表示は仕様として固定しない。分類差は #37 に記録する。
- 原文はこの文書に写していない。セッション履歴（2026-12-27T13:18Z ごろの check_messages の結果）にある。

### 実施内容（6a94d10 からの commit 順）
- 62e2d4e: 異 token の 2 件に stderr の `(/register): 401 ` の検査を足した。復旧 E2E に、再試行の時刻の記録（report の `timeline`・`stepStartsMs`）と、各 step の後に broker の state file の未 ACK が 0 件であることの検査を足した。
- 独立レビュー（run 13504、62e2d4e の試験 2 ファイルを読むだけ、試験は実行していない）: 高 2・中 5・低 3。
- 8f62fc5: レビューのうち 4 件に対応した。
  - 高: 全停止中に保存されたメッセージは、受信側（rec-b）が 1 回回収することを必須にした（以前は 0 回でも合格）。
  - 高: 未 ACK 0 の検査は、最後の送信より後に書かれた state file だけを見る（以前は古いファイルで合格しうる）。
  - 中: `/health` 401・403 の 2 件で、偽 server に要求が届いたことを必須にした。
  - 中: fallback の起動回数に上限の expect を置いた。
- PR #47 を作成した（`br/br-g-e2e-37` → `int/broker-recovery-30`、https://github.com/unagents/agent-messenger/pull/47 ）。merge はしていない。
- PR #47 を Issue #37 に GraphQL `addCloseIssueReferences` で紐付けた（取り消しは `removeCloseIssueReferences`）。本文の `Closes #37` だけでは紐付かなかった。
- Issue #37 に、`/register` の 401 と `/health` の 401 / 403 で分類の表示が違うことを 1 件コメントした（https://github.com/unagents/agent-messenger/issues/37#issuecomment-8121700845 ）。

### 確認できた事実
- 8f62fc5 でルートの `npm run typecheck` exit 0、ルートの `npm test` exit 0（257・55・465・320・81・44 件が通過、失敗 0）。実行後、試験由来のプロセスは 0、作業ツリーは clean。
- 62e2d4e でもルートの `npm test` exit 0（同じ件数）。
- 統合 branch 2ed2875 との差分は `docs/handoff.md`・`negative-e2e.test.ts`・`recovery-e2e.test.ts` の 3 ファイル。`packages/*/src` の変更は 0 ファイル。8f62fc5 は 2ed2875 より 6 commit 先、遅れ 0。
- 紐付けの後の読み取りで、PR #47 は OPEN、MERGEABLE、`closingIssuesReferences` は [37]。Issue #37 は OPEN、コメント 1 件、`closedByPullRequestsReferences` は [47]、`linkedBranches` は空。
- 8f62fc5 の `npm test` の出力で、異 token の stderr は `UNKNOWN: Broker error (/register): 401`（2 回）、偽 server の `/health` 401 / 403 は `UNAUTHORIZED: named broker refused /health (401/403)`。
- 62e2d4e での復旧 E2E の 1 回の実行で、再試行の間隔は約 0.5 → 1 → 2 → 4 秒、猶予 6000 ms の経過後に再解決した。間隔は記録だけで expect していない。
- 各 step の復旧時間の実測値は PR #47 の本文に書いた。この文書には写していない。

### 未実施・未確認
- 8f62fc5 の修正に対する再レビュー。
- レビューの未対応分。中: ACK は未 ACK の残り 0 だけで、送信数と ACK 数の一致は見ていない。中: 通知は push / `unread` だけで、method 名と `peer_down` などの障害通知は見ていない。中: 自動再送 0 は即エラーになった送信だけが対象で、timeout で成否が曖昧な送信は作っていない。低: 空き port を取ってから使うまでの競合、復旧 E2E の `stop` に timeout が無い、client state の path が後始末の対象外。
- `/register` の 401 が `UNKNOWN` と表示される原因は、`core/src/broker.ts:227` と `protocol-error.ts` の `toCoded` の fallback からの推定で、呼び出し経路は追っていない。`UNAUTHORIZED` に分類するかは未決（実装の変更になるため、この branch では行っていない）。
- branch `br/br-g-e2e-37` 自体の Development リンク（紐付けは PR #47 経由のものだけ）。
- 実配布形態（native binary）、Web MCP、SDK / Nuxt での復旧・否定試験。OS 別の実測（実行は開発機の Mac 1 台のみ）。別ホスト 2 台の構成。稼働中の接続を相手が閉じる場合の個別の件。運用手順の差分の提出。
- PR #47 の merge、Issue #37 の close、親の最終検証。
- 試験ファイルの追加後に `npm run build` はやり直していない（src は変えていない）。
- sam への成果報告は、追記 11 の commit（1b6b4f5）の push の後に agent-messenger で `sam` へ pull で送信した（2026-12-27 夜、await_reply 登録済み）。この行を書いた時点で返信は無い。判断を求めた点は 2 つ: `/register` の 401 を `UNAUTHORIZED` に分類するか、PR #47 の merge の前に 8f62fc5 の再レビューとレビュー未対応分のどこまでを必須にするか。
- 報告の後の読み取りで、PR #47 は OPEN、MERGEABLE、head 1b6b4f5、`closingIssuesReferences` は [37]。

### 再開手順
1. `check_messages` で sam の指示を読む。
2. `cd wt-br-g-e2e-37 && git status --short && git log --oneline -3` と `git ls-remote --heads https://github.com/unagents/agent-messenger.git br/br-g-e2e-37 int/broker-recovery-30` で、手元と GitHub の head を確かめる。
3. `gh pr view 47 -R unagents/agent-messenger --json state,mergeable,headRefOid,closingIssuesReferences` で PR の状態を確かめる。
4. sam へ未報告なら、PR #47・#37 のコメント・上の未実施を pull で報告する。
5. sam の判断に従い、8f62fc5 の再レビュー、レビューの未対応分、merge のいずれかへ進む。push 先は必ず `HEAD:refs/heads/br/br-g-e2e-37` と明示する（追記 4 の事故を参照）。

## 2026-12-27 JST 夜 追記 10（#37 子 branch の当時の記録。最新は上の追記 11）: #37 終了条件 3 の否定試験を実プロセスで追加（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`。この追記の直前の head は 4b390cf（GitHub へ push 済み）。この追記と試験ファイルの commit の push の有無は `git ls-remote` で確かめること。

### 実施内容
- `packages/client/test/negative-e2e.test.ts` を新規に追加した（11 件）。実装（src）は変えていない。既存試験の期待値も変えていない。
- 構成: 実プロセスの broker（`packages/broker/dist/main.mjs`）と実プロセスの stdio host（`packages/client/dist/main.mjs`）。port は OS が選んだ空き port、state は試験ごとの一時 directory、loopback のみ。discovery は試験が持つ UDP socket を明示の送信先にした（broadcast なし）。autoStartBroker=false だけは stdio host に切替手段が無いため、library client（core）と実 broker で検査した。
- 11 件の内訳: strict（既定）、preferred の対照、異 token（strict / preferred）、`/health` 401、`/health` 403、閉鎖 port、port 競合、autoStartBroker=false、stale discovery のみ、stale discovery と生きている broker の併存。

### テスト・検証（4b390cf + 未 commit の試験ファイルで実行）
- `packages/client` で `npx vitest run test/negative-e2e.test.ts`: 9 件の版を 1 回（9 件通過）、11 件の版を 4 回（4 回とも 11 件通過）。各回の後に `pgrep` で試験由来のプロセスが残っていないことを確かめた。
- `packages/client` の `npm run typecheck` exit 0、ルートの `npm run typecheck` exit 0。
- ルートの `npm test` を 1 回: exit 0。257・55・465・320・81・44 件が通過、失敗 0（client は 454 件から 465 件へ）。
- 試験ファイルの追加後に `npm run build` はやり直していない（dist は 1e7da3b で build したもの。src は変えていない）。

### 実測値（11 件の版 4 回の範囲）
- strict: 指名した broker の停止後、観測した約 10.2〜12.0 秒の間 host は同じ broker に留まり、別の生きている broker へ登録しなかった。失敗する broker 起動コマンドの実行は計 2 回。broker の復帰後、同じ host が 80〜135 ms で再び使えた。
- preferred の対照: 同じ場面で約 1.55〜1.58 秒で別の broker へ移った。起動 0 回。
- 異 token（strict / preferred）: host は exit 1、83〜91 ms、起動 0 回。stderr は `/register` の 401 で、状態表示の符号は `UNKNOWN: Broker error (/register): 401`（`UNAUTHORIZED` ではない）。期待値はこの実測に合わせており、符号の妥当性は判断していない。
- `/health` 401・403: host は exit 1、36〜40 ms、起動 0 回、偽 server への要求 1 回、stderr は `UNAUTHORIZED: named broker refused /health (401/403)`。
- 閉鎖 port: exit 1、約 1.05 秒、起動コマンド 1 回、`BROKER_START_FAILED`。
- port 競合: exit 1、約 1.06〜1.08 秒、起動コマンド 1 回、`port_in_use`。port を持つ別プログラムは残り、broker プロセスは残らない。
- autoStartBroker=false: 接続失敗まで 1〜3 ms、起動 0 回。broker の復帰後 80〜93 ms で同じ client が再登録した。
- stale discovery のみ: 停止済み broker を指す応答は `/health did not answer` で飛ばされ、起動コマンド 1 回の後 exit 1（約 1.35〜1.37 秒）、discovery の問い合わせ 1 回。
- stale discovery と生きている broker: 408〜510 ms で生きている側へ登録、起動 0 回。

### 未実施・未確認
- 終了条件 3 のうち、実配布形態（native binary）・Web MCP・SDK / Nuxt での否定試験は未実施。今回は Node の stdio host と library client のみ。
- 「閉鎖」は開始時に listener が無い場合だけを検査した。稼働中の接続を相手が閉じる場合は strict の件（broker 停止）で間接に通るだけで、個別の件は無い。
- 異 token の 403（broker が 403 を返す経路）は実 broker に無いため、`/health` を 403 で返す偽 server でのみ検査した。
- 終了条件 1・2・4 の残り、独立レビュー、#37 の PR 作成、Issue Development への紐付け、運用手順の差分の提出は追記 9 の「未実施・未確認」のまま（終了条件 3 の行だけがこの追記で古くなった）。
- 親（sam）への成果報告は、この追記を書いた時点では未送信。

### 再開手順
1. `check_messages` で sam の指示を読む。
2. `cd wt-br-g-e2e-37 && git status --short && git log --oneline -3` と `git ls-remote --heads https://github.com/unagents/agent-messenger.git br/br-g-e2e-37 int/broker-recovery-30` で、手元と GitHub の head を確かめる。
3. `npm ci && npm run build`、`cd packages/client && npx vitest run test/negative-e2e.test.ts test/recovery-e2e.test.ts` で通過を再確認する。
4. 終了条件 1（猶予・backoff の記録の整理）、2（Events 通知・ACK 世代の点検）、4（OS / Native 別実測、未確認項目の明記）へ進む。

## 2026-12-27 JST 夜 追記 9（#37 子 branch の当時の記録。最新は上の追記 10）: #45（PR #46）の合流後に #37 の復旧 E2E を再試験して通過（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`。コードの head は merge commit 1e7da3b（その上はこの文書の commit）。この追記を書いた時点で GitHub の同 branch は c018ab7（未 push）。push の有無は `git ls-remote` で確かめること。

### 実施内容
- PR #46（head f01cc4e）を `int/broker-recovery-30` へ通常 merge した（merge commit 2ed2875、2026-12-27T12:55:29Z）。Issue #45 は CLOSED/COMPLETED、`closedByPRs` に 46:MERGED。master は 27c509c のまま。branch `br/br-d-dedupe-45` は消していない。
- ローカルの `wt-br-int` を bf0d546 から 2ed2875 へ fast-forward した。
- `br/br-g-e2e-37`（c018ab7）へ 2ed2875 を merge した（1e7da3b）。衝突は `docs/handoff.md` の 1 件だけで、両側の追記を残す形（`git merge-file --union`）で解決した。衝突印が無いこと、両側の空でない行がすべて結果に在ることを確かめてから commit した。union で本文の無い見出しが 1 行残ったので、この追記の commit で除いた。
- 統合 branch 2ed2875 との差分は `docs/handoff.md` と `packages/client/test/recovery-e2e.test.ts` の 2 ファイルだけ。

### テスト・検証（1e7da3b で実行）
- `npm ci` exit 0、`npm run build` exit 0、`npm run typecheck` exit 0。
- `packages/client` で `npx vitest run test/recovery-e2e.test.ts` を 3 回: 3 回とも 1 件中 1 件通過。期待値は変えていない（held の検査は 332 行・381 行とも `toBeLessThanOrEqual(1)` のまま）。3 回とも登録は a・b 各 5 回、再解決は各 4 回、fallback 起動は計 2（`fallbackStartLogLines` は回ごとに a1/b1、a2/b0、a0/b2）。障害中に失敗した送信 4 件（s1・s2・s3・s5）は後から届いていない。
- ルートの `npm test` を 1 回: exit 0。257・55・454・320・81・44 件が通過、失敗 0。
- 旧 broker（bf0d546 の dist、uid なし）× 新 core の対照（#45 の worktree で実施、追記 8 を参照）: 元の期待値では held が 2 回出て失敗する。旧 broker での重複は既知の制約で、#37 の合格には数えない。

### 未実施・未確認
- #37 終了条件 1: 猶予・backoff の記録の整理（起動回数・登録回数は上の実測のみ）。復旧時間の実測値はこの 3 回の log（`.jai-scratch/e2e37m-*.log`、リポジトリ外）から整理していない。
- 終了条件 2: Events 通知、ACK 世代の整合の検証の点検。broker 側の ACK 記録は直接見ていない。
- 終了条件 3: strict、autoStartBroker=false、異 token / 401 / 403、閉鎖、stale discovery、port 競合の否定試験。未着手。
- 終了条件 4: OS / Native 別実測、mesh / Web 回帰の個別の確認、未確認項目の明記。未着手（`npm test` は上の 1 回のみ）。
- Web MCP・SDK / Nuxt・実配布形態での復旧検査、独立レビュー、#37 の PR 作成、branch の Issue Development への紐付け、運用手順の差分の提出。
- 別ホスト 2 台の構成（fallback の port と state file を共有しない構成）での検査。

### 再開手順
1. `check_messages` で sam の指示を読む。
2. `cd wt-br-g-e2e-37 && git status --short && git log --oneline -3` と `git ls-remote --heads https://github.com/unagents/agent-messenger.git br/br-g-e2e-37 int/broker-recovery-30` で、手元と GitHub の head を確かめる。
3. `npm ci && npm run build`、`cd packages/client && npx vitest run test/recovery-e2e.test.ts` で E2E の通過を再確認する。
4. 終了条件 3 の否定試験を `packages/client/test` に追加する（既存の helper と既存試験を再利用し、期待値は緩めない）。
5. PR を作る場合は base を `int/broker-recovery-30`、本文に `Closes #37`、Development の正式リンクを確かめる。push 先は必ず `HEAD:refs/heads/br/br-g-e2e-37` と明示する（追記 4 の事故を参照）。

## 2026-12-27 JST 夜 追記（#37 子 branch の当時の記録。最新は上の追記 9）: #37 隔離 E2E の初版と、未読の重複 1 点（br/br-g-e2e-37）

対象: worktree `wt-br-g-e2e-37`、branch `br/br-g-e2e-37`、HEAD bf0d546。この追記と試験ファイルは未 commit（push もしていない）。

### 実施内容
- `packages/client/test/recovery-e2e.test.ts` を新規作成した。stdio host 2 つ（rec-a・rec-b）を再起動せずに、常設 broker 稼働 → 瞬断 → 長期停止 → 全 broker 停止（fallback 起動）→ 復帰 → 再停止を通し、各段で一覧・protocol・push・pull・check を見る。結果は `RECOVERY_E2E_REPORT` の 1 行（JSON）で出す。
- 失敗の調査用に、report へ `heldSeen`（どの check に出たか）、`fallbackStateAfterS4`、`fallbackStateInS5`（fallback の state file の中身）を足した。期待値は変えていない。
- fallback の出力を wrapper で記録する診断は効かなかったので外した。
- sam へ判断依頼を送った（agent-messenger、pull、返答待ちの登録あり）。

### 確認できた事実
- 試験は 1 点だけ失敗する: `expect(occurrences(everything, held)).toBeLessThanOrEqual(1)` が 2。少なくとも 4 回の実行ですべて同じ結果だった。そこまでの step 0〜5 の往復と「障害中に失敗した send が後から届かない」の判定は通っている。
- fallback 上で受け付けた pull メッセージ `held-s3-a2b` が、rec-b の check に 2 回出る（check の 8 番目 = 常設 broker へ戻った後、11 番目 = 2 回目の fallback 上）。
- step 4 の直後の fallback の state file（`local.json`）には、このメッセージ（id 4）が `delivered:1`・`acknowledged:0` で `messages` に残り、`held` は空、peer は 2 件だった。
- step 5 の check の前には、同じ id 4 の `to_id` が rec-b の新しい peer id に変わっていた。peer は両 host の pid による新しい登録 2 件だけだった。
- コードで読めたこと: client は broker の URL が変わると旧 broker の未 ACK 分を `carried` へ移し、旧 broker へは ACK しない（`packages/core/src/inbox.ts` 422〜432 行付近）。`relayUndelivered` が運ぶのは `delivered === 0` だけ。`removePeer` は名前の在る peer の未 ACK の pull・push を held へ移し、`register` の `deliverHeld` が同じ名前の次の登録へ渡す。
- client は fallback を `<stateDir>/broker.log` へ出力をつないで起動する（`packages/core/src/broker-start.ts` の spawn）。
- Issue #37 の本文に、重複 0 を明記した行は見つからなかった（項目 2 は「各送受信の受理と配送回数…を検証」「未配信の保存可否と回収結果を実測」）。

### 推測（未確認）
- 2 回目の fallback 上で古い登録が消えたきっかけが、同じ pid と hostname の再登録か失効かは区別していない。
- 試験は両 host が同じ fallback の port と state file を使う構成。別ホスト 2 台で同じ重複が起きるかは確かめていない。

### テスト・検証
- `npm install` exit 0（`package-lock.json` が書き換わったので `git checkout -- package-lock.json` で戻した）、`npm run build` exit 0。
- `npx vitest run test/recovery-e2e.test.ts`（`packages/client`）: 1 件中 1 件失敗（上の 1 点）。
- 診断を外した後: `npm run typecheck` exit 0。同じ試験の再実行は 1 件中 1 件失敗（同じ 1 点、`heldSeen.checksB` は 8 と 11）。この回の実測は、瞬断から到達まで 593 ms、長期停止から代替 broker まで 7536 ms、全停止から fallback まで 8226 ms（fallback の起動 1 回）、復帰まで 8764 ms、再停止から fallback まで 8025 ms（猶予 6000 ms の設定）。
- 未実施: ルートの `npm test`。

### 未実施・残作業
- 重複の扱いの決定（sam の返答待ち）。選択肢は A: 不具合として期待値を維持し修正は別 Issue、B: 既知の制約として実測を記録、C: #37 の中で修正。
- #37 終了条件 1 の猶予・backoff・起動回数の記録の整理、項目 2 の Events 通知と ACK 世代の検証の点検、項目 3（strict、autoStartBroker=false、異 token / 401 / 403、閉鎖、stale discovery、port 競合の否定試験）、項目 4（build / typecheck / npm test、OS / Native 別実測、mesh / Web 回帰）。いずれも未着手または未点検。
- Web MCP・SDK / Nuxt・実配布形態での検査、独立レビュー、commit、push、PR、branch の Issue Development への紐付け。

### 再開手順
1. `check_messages` で sam の返答を読む。返答が無ければ src と期待値は変えない。
2. `cd wt-br-g-e2e-37 && git status --short` で、未 commit が試験ファイルとこの文書だけであることを確かめる。
3. `cd packages/client && npx vitest run test/recovery-e2e.test.ts` を実行し、`RECOVERY_E2E_REPORT` の `heldSeen`・`fallbackStateAfterS4`・`fallbackStateInS5` を読む。
4. sam の判断に従って試験を確定し、項目 3 の否定試験へ進む。

## 2026-12-27 JST 夜 追記 8（#45 子 branch の最後の記録。その後 PR #46 は merge 済み、上の追記 9 を参照）: d3a992f の再レビューの指摘 2 件を修正 18a3392、(c) の試験 8a6e042、旧 broker の対照。PR #46 は merge 保留のまま

対象: worktree `wt-br-d-dedupe-45`、branch `br/br-d-dedupe-45`、PR #46（base `int/broker-recovery-30` bf0d546）。コードの head は 18a3392（その上はこの文書 commit）。

### 実施内容
- 8a6e042: `packages/core/test/inbox-kept-switch.test.ts`（新規 1 件）。追記 7 の (c)「`kept` の誤解除」の 1 手順（旧登録の handler が id 5 を処理中に再登録、新登録が同じ数値 id 5 の別メッセージを未読のまま持つ）を固定した。コードの修正なしで通過した。
- d3a992f の独立再レビュー: 道具を使う委任は 2 回とも結果を返さずに終わった（未完了）。コードを貼って読解だけで行う委任で結果を得た。指摘 A・B を未追跡の一時試験で再現した。
  - A: 取り消された `check_messages`（`restore`）と新着 100 件を 3 回繰り返すと、返る件数が 100 → 200 → 300 と増えた（`carried` に上限なし）。
  - B: 未読 X が `carried` にある状態で再登録し、取得中に broker の URL が変わると、X が 2 件返った（ack 0 件）。
- 18a3392 の変更: `packages/core/src/inbox.ts`（14 行）、`packages/core/test/inbox-restore-bound.test.ts`（新規 4 件）。
  - A: `checkMessagesOnce` で `carried` が 200 件（`MAX_BUFFER`）以上のとき、`carried` だけを返す。buffer の新着は ack せずに残し、次の読み取りで返す。
  - B: `stashOld` で、同じ uid の未読が `carried` にあるメッセージを保持しない（ack もしない）。
- 18a3392 の差分の独立レビュー（コード貼付、読解のみ）: 重大な新規不具合は確定されなかった。残った指摘は下の「既知の制約」。

### 確認できた事実（実測）
- `inbox-restore-bound.test.ts`: 4 件通過。A は返る件数 [100, 200, 200]、ack は 200 件だけ、その後の読み取りで 200 件（t1〜t200）、次に 100 件（t201〜t300）、計 300 件が重複なし。B は X が 1 件、ack 0 件。uid なしの対照は 2 件返る（抑止しない）。
- 18a3392 で `npm test` 全体は終了コード 0、件数は 257 / 55 / 453 / 320 / 81 / 44（すべて通過）。`npm run typecheck` は終了コード 0。
- commit 前の core 全体の実行 3 回のうち 1 回で、`discovery-reachability.test.ts` の所要時間の検査が 1 件失敗した（3000 ms 未満の期待に対して 6210 ms）。単独 2 回は 22 件通過、core 全体の再実行は 320 件通過。この試験は `inbox` を参照しない。原因は特定していない（そのときの load average は 4.9）。
- #37 の `recovery-e2e.test.ts`（`br/br-g-e2e-37` c018ab7 のものを一時的に置いた）を 18a3392 で 3 回実行: build 終了コード 0、3 回とも 1 件通過、41.81 秒 / 41.91 秒 / 41.98 秒。実行後にファイルを消した。
- 旧 broker（`wt-br-int` の dist、bf0d546、uid なし）× 新 core（2b7ea05 の時点）の E2E 対照:
  - 元の期待値では失敗する。`held-s3-a2b` が B の check 8 回目と 11 回目に 1 回ずつ出る（held は 1 回以下の期待に対して 2 回）。
  - held の検査だけを「1 回以上」に替えた一時複製で 2 回実行し、2 回とも通過。`heldCount` は 2、登録は a・b とも 5 回、再解決 4 回、fallback 起動 計 2。喪失なし。
  - これは期待値を変えた対照で、#37 の E2E の合格には数えない。旧 broker での重複は既知の制約。broker 側の ACK 記録は直接見ていない。

### 既知の制約・未修正（18a3392 のレビューより、読解のみ）
- `check_messages` が返してから `restore` までの間に切替が割り込めば、`carried` は 200 件を超えて増える。呼出し側（`packages/core/src/tools/defs.ts` の `check_messages`）は `checkMessages()` の await の直後に `restore` を呼び、切替（`carryOverOnce`）は先に `pollOnce` の通信を待つので、本番では成立しない見込み。試験では固定していない。
- `carried` が 200 件以上の読み取りで `notifiedIds.clear()` をするので、buffer に残した未読が再通知されうる（残りがあることを知らせる方向。変えていない）。
- `checkMessagesOnce` は `/get-buffered-messages` の分を `pushBuffer` でなく `localBuffer.push` で入れるので、1 回の返却件数は 200 件に縛られない（最大で `carried` 199 件 + buffer の件数）。
- (c) は 1 手順を試験で固定しただけで、他の成立手順が無いことは読解による判断。

### 未実施・未確認
- 道具を使った（コードを自分で読む・試験を実行する）独立レビュー。得られたレビューは貼付コードの読解だけ。
- 18a3392 での旧 broker の対照 E2E（実行は 2b7ea05 の時点だけ）。
- #37 の終了条件の合格判定、`recovery-e2e.test.ts` をこの branch・統合 branch へ入れるかの判断。
- PR #46 の merge、統合 branch への合流（sam の了承待ち）。Gitea の mirror 設定の確認（触らない）。

### 再開手順
追記 7 の再開手順と同じ。件数の期待値は 257 / 55 / 453 / 320 / 81 / 44。push 後の GitHub の head は `git ls-remote` で確かめる（この追記を書いた時点では push 前で、GitHub は 2b7ea05）。

## 2026-12-27 JST 夜 追記 7: 独立レビューの指摘 2 件を修正 d3a992f、全体試験と #37 の E2E 3 回が通過。PR #46 は merge 保留のまま

対象: worktree `wt-br-d-dedupe-45`、branch `br/br-d-dedupe-45`、PR #46（base `int/broker-recovery-30`）。コードの head は d3a992f（その上はこの文書 commit）。push 先の規則と復旧の記録は下の追記 5。

### 実施内容
- 追記 6 の後の commit（古い順）: fc5b50d（core: acknowledge の前に uid を覚える、同じ object で取り除く、carried の上限を超えた未読を acknowledge しない）、c35e175（broker: relay 経路の uid の試験、`docs/protocol-and-library.md` に uid を記載）、d3a992f（下記）。
- c35e175 を対象に独立レビューを委任した。指摘は中 3 件・低 1 件。`packages/core/src/inbox.ts` と突き合わせた結果:
  - (a) 登録が変わる最中の取得（`stashOld`）で、既読の uid のメッセージが再表示される: 再現した。修正した。
  - (b) `restore` で戻したメッセージが `carried` の上限 200 件（`MAX_BUFFER`）で切り捨てられる: 再現した。修正した。
  - (c) `kept` の誤解除: 再現する経路を見つけられなかった（読解だけ。試験は書いていない）。コードは変えていない。
  - (d) 低: 1000 件での追い出し: 上限どおりの動作と判断し、変えていない。
- d3a992f の変更: `inbox.ts`（9 行: `stashOld` で `handedOut` にある uid を保持しない。`restore` と切替の 2 か所にあった `carried` の 200 件での切り捨てを除いた）、`packages/core/test/inbox-switch-race.test.ts`（新規 5 件）。
- GitHub の URL を明示した通常 push で `br/br-d-dedupe-45` を fc5b50d から d3a992f へ進めた（fast-forward、force なし）。

### 確認できた事実（実測）
- `inbox-switch-race.test.ts`: 修正前は 4 件失敗・1 件通過（`expected [ 'x' ] to deeply equal []` が 1 件、`expected 200 to be 250` が 3 件。通過した 1 件は uid なしの対照）。修正後は 5 件通過。
- d3a992f で `npm test` 全体は終了コード 0。出力の件数は 257 / 55 / 453 / 315 / 81 / 44（すべて通過、失敗の行なし）。`npm run typecheck` は終了コード 0。
- `packages/*/test` の `it.fails` は 0 件（追記 3 の再現試験 B の expected fail は残っていない）。
- #37 の `recovery-e2e.test.ts`（`br/br-g-e2e-37` c018ab7 のものを未追跡ファイルとして一時的に置いた）を d3a992f で 3 回実行: build 終了コード 0、3 回とも 1 件通過・終了コード 0、42.04 秒 / 41.79 秒 / 41.92 秒。実行後にそのファイルを消し、`git status --short` は空。
- 試験の前後で `pgrep` に一致したプロセスは PID 43718 の 1 つだけ（追記 6 と同じ、試験の前から動いていたもの。止めていない）。
- push の後の読み取り: GitHub の `br/br-d-dedupe-45` は d3a992f、`int/broker-recovery-30` は bf0d546。PR #46 は OPEN、MERGEABLE / CLEAN、head d3a992f、未 merge。
- `docs/protocol.md` はこの repo に無い。uid の記載は `docs/protocol-and-library.md` にある（`uid` を含む行は 2 行）。

### 未実施・未確認
- d3a992f の独立したレビュー（レビューの対象は c35e175 まで）。
- (c) の再現試験。
- d3a992f での uid なしの対照の E2E（対照の実行は追記 6 の c018ab7 の 1 回だけ）。
- 旧 broker（`uid` を返さない）と新 client の実機での組合せ（単体試験の対照だけ）。
- #37 の終了条件の合格判定（#37 の担当と親が行う）。`recovery-e2e.test.ts` をこの branch・統合 branch へ入れるかの判断。
- PR #46 の merge、統合 branch への合流（sam の了承待ち）。
- Gitea の mirror 設定の確認（sam の指示で触らない）。

### 再開手順
1. agent-messenger の `check_messages` で sam の指示を読む。
2. `git ls-remote --heads https://github.com/unagents/agent-messenger.git int/broker-recovery-30 br/br-d-dedupe-45` で親 bf0d546 と head を確かめる。親が消えていたら push を繰り返さず sam へ報告する。push は GitHub の URL を明示する（`git push origin` は使わない）。
3. `cd wt-br-d-dedupe-45 && npm test && npm run typecheck` で件数を確かめる。
4. E2E を再実行するとき: `git show br/br-g-e2e-37:packages/client/test/recovery-e2e.test.ts > packages/client/test/recovery-e2e.test.ts && npm run build && (cd packages/client && npx vitest run test/recovery-e2e.test.ts)`。終わったらそのファイルを消す。
5. PR #46 の merge は sam の了承の後。それまでは merge しない。

## 2026-12-27 JST 夜 追記 6（当時の記録。最新は上の追記 7）: #37 の `recovery-e2e.test.ts` を uid 実装で実行して通過、uid なしの対照は失敗。PR #46 は merge 保留のまま

対象: worktree `wt-br-d-dedupe-45`、branch `br/br-d-dedupe-45`、PR #46（base `int/broker-recovery-30`）。コードの head は 5b54ae0 のまま（その上は文書 commit だけ）。push 先の規則と復旧の記録は下の追記 5。

### 実施内容
- `br/br-g-e2e-37`（c018ab7）の `packages/client/test/recovery-e2e.test.ts`（399 行、2 つの stdio MCP ホストと実プロセスの broker、127.0.0.1 だけ）を、この worktree（head 04271af）に未追跡ファイルとして一時的に置き、`npm run build` の後 `packages/client` で `npx vitest run test/recovery-e2e.test.ts` を実行した。実行後にその 1 ファイルを消した。この branch には commit していない。
- 対照として `wt-br-g-e2e-37`（c018ab7 = 親 bf0d546 + 試験の 1 commit。`packages/core/src/inbox.ts` に `uid` の記述 0 件）で同じ build と同じ試験を実行した。

### 確認できた事実（実測、各 1 回の実行）
- uid 実装（04271af）: build 終了コード 0、試験 1 件通過、終了コード 0、41.7 秒。`RECOVERY_E2E_REPORT` は `result: passed`、開始 11:47:31Z、終了 11:48:12Z。
- 同じ report の値: held のメッセージ `held-s3-a2b` を含む check は rec-b の 15 回のうち 1 回（`checksB: [8]`）、`noticesB` 0、`checksA` 0。`heldRecovered` 1。fallback の state に残ったそのメッセージには `uid`（hex 32 桁）が付き、`delivered` 1、`acknowledged` 0（s4 の後）、s5 では `messages` と `held` は空。`registrations` a 5 / b 5、`reResolutions` a 4 / b 4、`fallbackSpawnedTotal` 2。猶予 `graceMs` 6000、`downToFallbackMs` 8112（s3）と 8120（s5）、`upToBackMs` 8842、`downToAlternateMs` 7549、`downToReachableMs` 591。停止中の送信 4 件（s1・s2・s3・s5）は ECONNREFUSED で失敗として `lost` に記録された。
- 対照（c018ab7、uid なし）: build 終了コード 0、試験 1 件失敗、終了コード 1。`recovery-e2e.test.ts:381` の `expect(occurrences(everything, held)).toBeLessThanOrEqual(1)` が `expected 2 to be less than or equal to 1`。
- 試験の後に `pgrep` に一致したプロセスは 1 つ（PID 43718、12/23 07:39 起動、`wt-web/.scratch/sam-relay/.../messenger-broker@0.14.4/.../dist/main.mjs`）。試験の前から動いていたもので、止めていない。
- 両 worktree とも実行後の `git status --short` は空。

### 未実施・未確認
- 実 broker で「`uid` を返さない broker のときは抑止されない」ことの対照（単体試験だけ）。旧 broker と新 client の実機での組合せ。
- E2E の繰り返し実行（各 1 回だけ）。#37 の終了条件 3（否定試験）・4（OS 別実測など）と、条件 1・2 の合格判定（判定は #37 の担当と親が行う。この実行は #45 の修正の確認）。
- `recovery-e2e.test.ts` は `br/br-g-e2e-37` にだけある（GitHub には無い。手元と `refs/backup/20261227/` にある）。この branch・統合 branch へ入れるかは未判断。
- 5b54ae0 の独立したレビュー、relay 経路専用の試験、`docs/protocol.md` などへの `uid` の記載、再現試験 B の修正、統合 branch への合流。
- Gitea の mirror 設定の確認と、`br/br-f-host-36`・`br/br-g-e2e-37` を GitHub へ戻すかどうかの判断（追記 5 のまま）。

### 再開手順
1. agent-messenger の `check_messages` で sam の指示を読む。
2. `git ls-remote --heads https://github.com/unagents/agent-messenger.git int/broker-recovery-30 br/br-d-dedupe-45` で親 bf0d546 と head を確かめる。親が消えていたら push を繰り返さず sam へ報告する。push は GitHub の URL を明示する（`git push origin` は使わない）。
3. E2E を再実行するとき: `git show br/br-g-e2e-37:packages/client/test/recovery-e2e.test.ts > packages/client/test/recovery-e2e.test.ts && npm run build && (cd packages/client && npx vitest run test/recovery-e2e.test.ts)`。終わったらそのファイルを消す。
4. PR #46 の merge は sam の了承の後。それまでは merge しない。

## 2026-12-27 JST 夜 追記 5（復旧の当時の記録。最新は上の追記 6）: GitHub の `int/broker-recovery-30` を bf0d546 で復元、PR #46 を再 open（merge 保留のまま）。全体試験を再実行

対象: worktree `wt-br-d-dedupe-45`、branch `br/br-d-dedupe-45`、PR #46（base `int/broker-recovery-30`）。コードの head は 5b54ae0 のまま（その上は文書 commit だけ）。

### 実施内容
- sam-http から復旧の承認を受けた（11:41:32Z のメッセージ）。条件: 手元の bf0d546 と全 `br/*` を消さず保全、push 先は URL で明示、force・mirror push・mirror 設定変更・他 branch 削除・master / develop の変更は禁止、再消失したら繰り返し push せず報告、PR #46 は merge 保留。
- 手元の保全: main リポで `int/broker-recovery-30` と `br/*` の 9 branch を `refs/backup/20261227/<branch>` に複製した（手元だけ。削除なし）。
- Gitea の `push_mirrors` API は再度 HTTP 403 で、mirror の実設定は確認できなかった。指示の「確認できない場合」に従い、GitHub へ `git push https://github.com/unagents/agent-messenger.git bf0d5464861503ddb67cf461149d91ed7bc21606:refs/heads/int/broker-recovery-30` を force なしで実行した。Gitea へは push していない。
- `gh pr reopen 46` で PR #46 を再 open した。merge はしていない。

### 確認できた事実（実測）
- 復元前の照合: GitHub と Gitea の branch 一覧はどちらも 96 本で差分 0 行、master はどちらも 27c509c。
- push は終了コード 0（`[new branch]`）。GitHub の activity 記録に 11:42:14Z `branch_creation refs/heads/int/broker-recovery-30 0 -> bf0d546`。25 秒後と、その後の 2 回の読み直しでも bf0d546 のまま。この間に新しい branch_deletion の記録は無い。
- PR #46: 再 open 後 OPEN、MERGEABLE、CLEAN、head 141ddc4、base `int/broker-recovery-30`、mergedAt null。
- 変えていないもの: GitHub の master 27c509c、develop b5e6081、PR #21 は OPEN で head 6d5ca0b。
- Gitea には `int/broker-recovery-30` が無いまま（復元後の読み取りで空）。Gitea には今回の誤 push でできた `br/br-d-dedupe-45`（141ddc4）がある。削除していない。
- `npm test` 全体（head c58187f。コードは 5b54ae0 と同じ）: 終了コード 0。件数は 255 / 55 / 453 / 304 と expected fail 1 / 81 / 44。`npm run typecheck` は終了コード 0。
- 手元の `br/*` と親 bf0d546 の関係: a-policy-35、b-health-33、c-spawn-lock-34、d-reregister-32、e-rejoin-31、f-core-36 は親に含まれる（PR #38〜#44 は MERGED）。GitHub へは戻していない。
- 親に含まれない branch: `br/br-d-dedupe-45`（PR #46、GitHub にある）、`br/br-f-host-36`（f3950d4、親より 127 commit 先、PR の記録は無い、10:23:56Z の削除記録に名前がある、GitHub には無い）、`br/br-g-e2e-37`（c018ab7、親より 1 commit 先、PR の記録は無い、今日の削除記録に名前が無く、GitHub に以前あったかは未確認）。後の 2 本は手元と `refs/backup/20261227/` にあり、GitHub へは戻していない。

### 事故の原因
- 確認できたこと: Gitea の `origin` へだけ push した 6 秒後に、GitHub で `br/br-d-dedupe-45` が同じ SHA へ進み、Gitea に無かった `int/broker-recovery-30` が削除された。
- 推定（未確認）: Gitea から GitHub への同期が、Gitea に無い branch を GitHub から消す。mirror の設定は 403 で読めていない。10:23:56Z の 9 件の削除が同じ原因かも未確認。
- 残る危険: Gitea に `int/broker-recovery-30` が無いので、次に Gitea 側の同期が走ると GitHub からまた消える可能性がある。

### 以後の push 先
- この worktree の `origin` は Gitea。`git push origin` は使わない。
- push は `git push https://github.com/unagents/agent-messenger.git <branch>` と URL を明示する。Gitea へは、同期の仕組みが確認できるまで push しない。
- push の後は `git ls-remote --heads https://github.com/unagents/agent-messenger.git int/broker-recovery-30` で親が残っているかを読む。

### 未実施・未確認
- Gitea の mirror 設定の確認（権限が要る）。Gitea 側に親 branch を置くかどうかの判断。
- `br/br-f-host-36`・`br/br-g-e2e-37` を GitHub へ戻すかどうかの判断。
- #37 の実 broker E2E、5b54ae0 の独立したレビュー、旧 broker と新 client の実機での組合せ、relay 経路専用の試験、`docs/protocol.md` などへの `uid` の記載、再現試験 B の修正、統合 branch への合流（追記 3 のまま）。

### 再開手順
1. agent-messenger の `check_messages` で sam の指示を読む。
2. `git ls-remote --heads https://github.com/unagents/agent-messenger.git int/broker-recovery-30 br/br-d-dedupe-45` と `gh pr view 46 -R unagents/agent-messenger --json state,headRefOid` で、親 bf0d546 と PR #46 の OPEN を確かめる。親が消えていたら push を繰り返さず sam へ報告する。
3. #37 の実 broker E2E を行う（追記 3 の再開手順 3）。通過と sam の了承まで PR #46 は merge しない。

## 2026-12-27 JST 夜 追記 4（事故の当時の記録。復旧後の最新は上の追記 5）: push 先の誤りの直後に GitHub の `int/broker-recovery-30` が削除され、PR #46 が CLOSED。復旧は未実施で sam の指示待ち

対象: worktree `wt-br-d-dedupe-45`、branch `br/br-d-dedupe-45`、PR #46。この追記の commit は手元だけにあり、push していない。

### 起きたこと（確認できた事実）
- 追記 3 の文書 commit 141ddc4 を `git push origin br/br-d-dedupe-45` で push した。この worktree の `origin` は Gitea（`http://192.168.1.202/gitea/unagents/agent-messenger.git`）で、GitHub ではない。push 先の誤り。それまでの push は GitHub の URL を直接指定していた。
- GitHub の activity 記録: 11:37:50Z に `refs/heads/int/broker-recovery-30` の branch_deletion（bf0d546 -> 0）と、`br/br-d-dedupe-45` の push（c197bf7 -> 141ddc4）が同じ秒に記録された。GitHub へは push していないのに head が進んだ。
- PR #46 の timeline: 11:37:50Z `base_ref_deleted`、11:37:51Z `closed`。merge はされていない。PR の記録は head c197bf7、base bf0d546。
- 同じ activity 記録に、10:23:56Z の branch_deletion が 9 件ある: `int/broker-recovery-30`（a273c32）と `br/` の 8 branch（a-policy-35、b-health-33、c-spawn-lock-34、d-reregister-32、e-rejoin-31、f-core-36、f-host-36。g-e2e-37 は記録に無い）。`int/broker-recovery-30` は 10:26:15Z に bf0d546 で作り直されている。つまり `br/*` が GitHub に無いのは今回の push より前から。
- 11:38Z の時点で GitHub と Gitea の branch 一覧は一致し、どちらにも `int/broker-recovery-30` は無い。
- 手元の main リポには `int/broker-recovery-30`（bf0d546）と `br/*` の全 branch がある。
- Gitea の repo 情報は `mirror: False`（pull mirror ではない）。`push_mirrors` の API は HTTP 403 で読めなかった。

### 原因（推定・未確認）
- Gitea への push をきっかけに Gitea から GitHub への同期が走り、Gitea に無い branch を GitHub から消した可能性。mirror の設定を読めていないので確定していない。10:23:56Z の削除が同じ原因かどうかも未確認。

### 未実施
- `int/broker-recovery-30` の GitHub への復旧、PR #46 の再 open、Gitea にできた `br/br-d-dedupe-45` の扱い。いずれも sam へ報告して指示待ち。
- #37 の実 broker E2E、5b54ae0 のレビューなど、追記 3 の未実施項目はそのまま。

### 再開手順
1. agent-messenger の `check_messages` で sam の指示を読む。指示が無いうちは復旧の push をしない。
2. この worktree から `git push origin` をしない（Gitea へ行く）。GitHub へ push するときは URL `https://github.com/unagents/agent-messenger.git` を明示する。Gitea への push が GitHub の branch を消すかどうかが分かるまで、Gitea へも push しない。
3. 復旧の了承が出たら: `git ls-remote --heads https://github.com/unagents/agent-messenger.git` で現状を読み、`int/broker-recovery-30` を bf0d546 で force なしに push し、PR #46 を再 open して state と base を読み戻す。merge 保留は変えない。
4. その後に追記 3 の再開手順へ戻る。

## 2026-12-27 JST 夜 追記 3（#45 子 branch の実装の記録。最新の状態は上の追記 4。統合 branch の最新は下の「#36 を PR #44 で」の節）: 案 A（broker が作る `Message.uid`）を実装 5b54ae0、署名方式は除去。PR #46 は merge 保留のまま

対象: worktree `wt-br-d-dedupe-45`、branch `br/br-d-dedupe-45`、PR #46（base `int/broker-recovery-30`）。コードの head は 5b54ae0（その上はこの文書 commit）。

### 実施内容
- sam-http の指示を受けた: 案 A を採用、署名方式は除去、`uid` の無いもの・形式の違うものは抑止しない、一般の send API から `uid` を指定させない、#37 の実 broker E2E 通過まで PR #46 は merge 保留。
- protocol（`packages/protocol/src/http.ts`）: `Message.uid?: string` を追加（optional）。
- broker（`packages/broker/src/state.ts`、`handlers.ts`）: `newMessageUid()`（`randomBytes(16)` の hex 32 桁）と `isMessageUid()` を追加。`queue()` で `m.uid = newMessageUid()` を必ず上書きする（メッセージと一緒に来た値は引き継がない）。`load()` は `messages` と `held` のうち `uid` が無い・形式の違うものに 1 回だけ発番し、発番したら `saveNow()` する。
- core（`packages/core/src/inbox.ts`）: 署名（`signature`・`carriedFrom`）を除去し、`uidOf()`（ping 以外で `/^[0-9a-f]{32}$/` に合う `uid` だけを採る）の一致で `handedOut`・carried の重複・`liveCopy` を判定する。`uid` が採れないメッセージは常に表示する。
- 試験: `packages/broker/test/uid.test.ts`（新規 6 件）、`packages/core/test/inbox-uid.test.ts`（新規 11 件）、`packages/core/test/inbox-redelivered-repro.test.ts`（新規。A・C・D1・D2 は `it`、B は `it.fails`）、`packages/core/test/inbox-redelivered.test.ts`（helper の `uid` を hex 32 桁に変更）。

### 確認できた事実
- 5b54ae0 の commit 直前の実行: core の 3 ファイル（redelivered・repro・uid）は 23 件通過と expected fail 1 件、broker の `uid.test.ts` は 6 件通過、`npm run typecheck` は終了コード 0。
- その前（試験ファイル冒頭のコメント 1 行を直す前、他は同じ内容）の `npm test` 全体は終了コード 0。出力の件数は 255 / 55 / 453 / 304 と expected fail 1 / 81 / 44。コメント修正後に全体は再実行していない。
- broker の `uid.test.ts` で通過した項目: 保存した各メッセージに別の uid が付き `/poll-messages` が返す、`/send-message` に付けた uid は採らない、名前で held して次の登録へ渡しても uid は同じ、再起動後も queued と held の uid は同じ、uid の無い旧 state file は load で 1 回発番して保存する、mesh で引き取ったメッセージはこの broker の uid になる。
- 既知の未修正（uid の変更とは別）: 再現試験 B。`carried` は上限 200 件（`MAX_BUFFER`）で、150 + 100 件を 2 回持ち越すと古い 50 件が落ちる。`it.fails` で記録してあり、直したら `it` に戻す。

### 未実施・未確認
- #37 の実 broker E2E（未実施）。通過まで PR #46 は merge しない。
- 5b54ae0 の独立したレビュー（未実施）。
- 旧 broker（`uid` を返さない）と新 client の実機での組合せ（単体試験だけ）。relay（fallback）経路で引き取ったメッセージの uid は、`queue()` を通る前提で読んだだけで、relay 専用の試験は書いていない。
- `docs/protocol.md` など handoff 以外の文書への `uid` の記載（`docs` に `uid` の記述は無い。追記は未実施）。
- 再現試験 B の修正。統合 branch への合流。

### 再開手順
1. `cd wt-br-d-dedupe-45 && git status && git log --oneline -3` で head を確かめる。agent-messenger の `check_messages` で sam-http の指示を読む。
2. `npm test && npm run typecheck` を全体で再実行して件数を記録する。
3. #37 の実 broker E2E を行う: 実 broker で、既読のメッセージが held から再登録へ渡されたとき表示されず ack されること、`uid` の無い broker では抑止されないことを対照つきで確かめる。
4. 通過と sam-http の了承の後に PR #46 を merge する。それまでは merge しない。

## 2026-12-27 JST 夜 追記 2（#45 子 branch の当時の記録。最新は上の追記 3。統合 branch の最新は下の「#36 を PR #44 で」の節）: PR #46 は merge 不可、設計提案を Issue #45 に提出

対象: worktree `wt-br-d-dedupe-45`、branch `br/br-d-dedupe-45`、PR #46（base `int/broker-recovery-30`）。コードの head は 0920cfb のまま（その上は文書 commit だけ）。

### 実施内容
- sam-http の指示（2026-12-27T11:14:21Z）を受けた: PR #46 は merge しない。現在の署名だけから既読と確定する判定は不可。実装の前に設計を Issue に提案して報告する。公開 protocol の拡張はまだ確定しない。
- Issue #45 に設計提案をコメントした: https://github.com/unagents/agent-messenger/issues/45#issuecomment-8118995715 。推奨は案 A（broker が `queue()` で発行する optional の `Message.uid`。client は `uid` が一致したときだけ抑止し、`uid` の無いメッセージは抑止しない）。案 B は state 世代の識別子 + id。採否は未決定。
- コードの変更はしていない。

### 確認できた事実（読み取り）
- `sendMessage` は `id: this.state.nextMsgId++`、`from_id: body.from_id ?? "cli"`、`sent_at: new Date().toISOString()` で Message を作る（broker の handlers.ts）。`BrokerState.nextMsgId` の初期値は 1 で、state file が無ければ 1 から始まる（state.ts）。
- 下の節の「レビュー #2: 成立条件が見当たらなかった」は、この指摘で改める。同じ URL に新しい state を置き、CLI 送信（`from_id` が `"cli"`）で同じ数値 id・同じ `sent_at`・同じ本文の独立したメッセージを作る反例を、現在の署名は既読と判定する。この反例の試験はまだ書いていない（未実証）。
- `sendMessage`・`enqueue`・`meshAccept` は `queue(m)` を通る。`relay.ts` の `collect` は `delivered === 0` の `messages` と `pending` だけを送り、held は送らない。`meshOutbox` も `delivered === 0` だけを返す。`RelayedMessage` に `uid` に当たるフィールドは無く、`mesh_key` は optional。
- 提案の表に書いた `notify`・`notifyPeerDown` が `queue` を通ること、`deliverHeld` と takeover が Message の object を書き換えずに渡すことは、このセッションでは読み直していない。実装の前に確認する。

### テスト・検証
- この追記の範囲では実行していない（コードの変更なし）。直近の結果は下の節の 0920cfb の記録。

### 未実施・未確認
- 案 A / 案 B の採否（sam-http の判断待ち）。採用後の実装と、提案に書いた試験 4 種（完全に同じ tuple の対照を含む）。
- 同じ #45 範囲の再現とレビュー: ack 失敗後の切替、buffer 上限（`carryOverOnce` の 200 件）、KEEP_UNREAD、stashOld。`restore` の経路は未実証の扱い。
- 0920cfb の独立した再レビュー。#37 の実 broker での対照。
- 統合 branch への合流（PR #46 は OPEN のまま。merge しない）。

### 再開手順
1. `gh issue view 45 -R unagents/agent-messenger --comments` で提案への返答を読む。agent-messenger の `check_messages` で sam-http の指示を読む。
2. 採否が出るまでは、`packages/core/test/inbox-redelivered.test.ts` に上の 4 項目の再現試験を足し、現在の `inbox.ts` での合否を記録する（合格・失敗をそのまま書く）。
3. 案 A が採用されたら、`notify`・`notifyPeerDown`・`deliverHeld`・takeover の実コードを読んでから、protocol の `Message` → broker の `queue` / `load` → core の `inbox.ts` の順に実装する。

## 2026-12-27 JST 夜 追記（#45 子 branch の当時の記録。上の節が最新）: Issue #45 既読メッセージの再表示の修正 0414a2d・レビュー対応 0920cfb（子 PR #46）

対象: worktree `wt-br-d-dedupe-45`、branch `br/br-d-dedupe-45`、PR #46（base `int/broker-recovery-30`）。この追記は 0920cfb の次の文書 commit に入っている。統合 branch へは未合流。

### 実施内容
- 0414a2d: `packages/core/src/inbox.ts`。carried から利用側（check_messages または handler）へ渡したメッセージの署名 [取得元 broker URL, id, from_id, sent_at, mode, text] を `handedOut`（上限 1000 件、process 内のみ）に覚え、同じ署名が現 broker から届いたら現登録で ack して表示しない。broker と公開 protocol は変更していない。試験 `packages/core/test/inbox-redelivered.test.ts` を 5 件追加。
- 独立レビュー（run 10645。依頼文に埋め込んだ抜粋だけを読むレビュー）が「必ず直す」を 4 件返した。実コードと照合した結果は下の「確認できた事実」。その前の run 10513 は道具呼び出しだけを返し、指摘は 0 件だった。
- 0920cfb（0414a2d との差分は 2 ファイル、86 行追加 3 行削除）:
  - handler が切替をまたいで KEEP_UNREAD を返したとき、その間に現 broker が再配布した同じメッセージを `kept` に入れる。handler へは再度渡さず、check_messages が 1 回だけ返す。
  - `restore`（取り消された check_messages の戻し）で、戻すメッセージの署名を `handedOut` から外す。
  - 試験を 3 件追加（restore 後の再配布、handler 実行中の再配布の通常と KEEP_UNREAD）。計 8 件。

### 確認できた事実
- レビュー #1（restore 後に未読が再配布で ack されて消える）: `check_messages` は取り消し時に `ctx.inbox.restore(list)` を呼ぶ（defs.ts）。ただし追加した restore の試験は、`inbox.ts` を 0414a2d に戻しても合格した。この順序では喪失は再現せず、`restore` の修正の効果は試験で示せていない。
- レビュー #2（同じ URL で id が再利用され、新規の未読を既読扱いにする）: 直していない。メッセージ id は `this.state.nextMsgId++`、`sent_at` は `new Date().toISOString()`、peer id は `generateId` の乱数 8 文字。今回読んだ範囲では成立条件が見当たらなかった。
- レビュー #3（`getUrl` の無い broker での衝突）: 直していない。`BrokerClient` の `getUrl(): string` は必須で、`createInbox` の呼び出しは messenger.ts の 1 か所。`options.brokerClient` で `getUrl` の無い実装を渡す利用者がいるかは未確認。
- レビュー #4（handler 実行中の a→b→a で handler へ 2 度渡る）: handler 実行中の再配布（通常）の試験は 0414a2d の `inbox.ts` でも合格した。KEEP_UNREAD の試験だけが 0414a2d で失敗し、0920cfb で合格する。
- GitHub の `br/br-d-dedupe-45` は 0414a2d から 0920cfb へ進んだ（force なしの push）。PR #46 は OPEN、MERGEABLE / CLEAN、head 0920cfb。CI の check は報告されていない。
- この worktree の `origin` は Gitea の mirror で、`br/br-d-dedupe-45` は無い。push 先は `https://github.com/unagents/agent-messenger.git`。

### テスト・検証
- 0414a2d の checkout（dirty 0）: `npm run build`・`npm run typecheck`・ルート `npm test` が exit 0。vitest 集計は 249・55・453・286・81・44 件。
- 0920cfb の内容（commit 直前の作業ツリー）: `npm run build`・`npm run typecheck`・ルート `npm test` が exit 0。vitest 集計は 20 ファイル 249 件、4 ファイル 55 件、54 ファイル 453 件、29 ファイル 289 件、10 ファイル 81 件、4 ファイル 44 件。
- `inbox-redelivered.test.ts` 単独: 0920cfb の内容で 8 件合格。`inbox.ts` だけを 0414a2d に戻すと 7 件合格・1 件失敗（KEEP_UNREAD の試験）。

### 未実施・未確認
- 0920cfb の独立した再レビュー。
- 統合 branch `int/broker-recovery-30` への合流（PR #46 は未 merge）。
- run 10645 の「直した方がよい」は未対応で、実コードとの照合もしていない: ack 失敗の後に切替が起きると `localBuffer` 由来の既読が `handedOut` に残らない。`carryOverOnce` が carried の上限 200 件であふれた分も旧 broker へ ack する。`stashOld` で入った旧登録の id を現登録で ack する。`redelivered` が ack できなくても true を返す。`handedOut` の上限 1000 件と process 内のみの保持。
- run 10645 が挙げた試験案のうち未追加のもの（state 作り直し、`getUrl` 無し、ack 失敗と切替、`carryOverOnce` の上限、`handedOut` の上限、`stashOld` の ack 先、`redelivered` の ack 失敗）。
- 実 broker での再現確認（同名で再登録して held から再配布される経路）。試験は偽の broker で peer id を書き換えている。
- Perry native build、Node 配布物での実行。master・release・本番への反映（指示により行わない）。

### 再開手順
1. `git ls-remote --heads https://github.com/unagents/agent-messenger.git br/br-d-dedupe-45` で GitHub 側の SHA を読み、ローカル `wt-br-d-dedupe-45` の HEAD と比べる。
2. `gh pr view 46 -R unagents/agent-messenger --json state,mergeable,mergeStateStatus,headRefOid` で PR の状態を読む。
3. sam-http の指示に従う。再レビューを行う場合は、上の「未実施・未確認」の「直した方がよい」を実コードと照合するところから始める。合流後は統合 branch で build・typecheck・`npm test` を実行する。

## 2026-12-27 JST 夜 追記（統合 branch の最新。#45 子 branch の最新は上の節）: #36 を PR #44 で int/broker-recovery-30 へ合流

対象: worktree `wt-br-int`、branch `int/broker-recovery-30`。この追記は merge commit a273c32 の次の文書 commit に入っている。

### 実施内容
- 8c5273e の独立した再レビュー（run 9641）を受けた。「必ず直す」は該当なし。前回レビューの「chunk size の正規表現の `$` が末尾の単独 CR / LF の前でも一致する」という指摘は成立しない、という判断も同じだった。
- PR #44（head `br/br-f-core-36` 8c5273e、base `int/broker-recovery-30` 34f89b0）を merge commit で merge した。親は 34f89b0 から a273c32 へ進んだ。子 branch は削除していない。

### 確認できた事実
- merge 直前の PR #44 は OPEN、head 8c5273e、MERGEABLE / CLEAN。merge 後は MERGED（2026-12-27T10:22:36Z、merge commit a273c32）。
- merge 後の Issue #36 は OPEN。GitHub の `br/br-f-core-36` は 8c5273e、`int/broker-recovery-30` は a273c32。ローカル `wt-br-int` も a273c32（fast-forward）。

### テスト・検証
- a273c32 の checkout で `npm install` exit 0、`npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0。vitest 集計は 20 ファイル 249 件、4 ファイル 55 件、54 ファイル 453 件、28 ファイル 281 件、10 ファイル 81 件、4 ファイル 44 件。
- この `npm install` は `package-lock.json` を書き換えた（18 行追加・173 行削除。`"dev": true`・`"peer": true` の行の削除など）。commit せず `git checkout -- package-lock.json` で戻した。上の build・試験は、その install が作った `node_modules` での結果。`npm ci` での実行はしていない。
- 子 branch 8c5273e の checkout では、`tsc --noEmit -p packages/nuxt` のエラーが 61 件、基点 34f89b0 でも 61 件、行・列番号を除いた差は新規 0 件・消滅 0 件だった。a273c32 では測っていない。
- PR #44 に CI の check は報告されていない（0 件）。

### 未実施・未確認
- run 9641 の「直した方がよい」: header 0 本の応答と、空の値・余剰 byte のある応答の正常系試験 2 件。共用経路（register・poll・heartbeat・list-peers）で、`:` の無い header 行を含む応答が失敗に変わったときの各経路の挙動の試験。
- run 9641 の「判断を要する」: 名前が不正な header 行（`Content Length: 100`、`: 100` など）と、header 値に単独 LF が混ざる応答は、長さを検査せず close まで読む成功になる。1xx の中間応答（`103 Early Hints` の後の 200 など）は status 1xx の非 2xx になり、send では `SEND_UNCONFIRMED` にならない。実際の broker / proxy がこれらを返すかは未確認。
- 下の「追記その 5」「追記その 4」の未実施のうち、push・再レビュー・親への合流以外の項目（CLI `runSend` の process ごとの試験、run 9073・run 9374・run 9553 の判断事項、branch の Development リンクなど）。
- `npm install` が `package-lock.json` を書き換える原因。
- Web ホスト経路の検証（#21 側）、#37（隔離 E2E）、親の最終検証。#36 は Web 検証がそろうまで close しない。
- 実 broker・別ホスト 2 台での確認、Perry native build、Node 配布物での実行。master・release・本番への反映（指示により行わない）。

### 再開手順
1. `git ls-remote --heads https://github.com/unagents/agent-messenger.git int/broker-recovery-30` で GitHub 側の SHA を読み、ローカル `wt-br-int` の HEAD と比べる。
2. `check_messages` で sam の返答（判断事項: 1xx・3xx・408・429 の扱い、`no answer from the broker` の文面、応答の形の厳しさ、不正な名前の header）を読む。
3. #37 を親の統合 SHA で進める。Web ホスト経路の検証を続ける。
4. 全修正と #36/#37 がそろった後、親で build・typecheck・`npm test` の最終検証を 1 回実行し、結果を sam へ報告する。

## 2026-12-27 JST 夜 追記その 5（#36 子 branch の最新。統合 branch の最新は上の節）: 41eef39 の再レビューへの対応（br/br-f-core-36）

対象: worktree `wt-br-f-core-36`、branch `br/br-f-core-36`。子 PR #44（base `int/broker-recovery-30`）。この追記は、下の実施内容と同じ commit に入っている（41eef39 の次の commit）。

### 受け取ったレビュー
- 41eef39 の再レビュー（run 9553）: 「必ず直す」2 件。(1) chunk size の正規表現の `$` が末尾の単独 CR / LF の前でも一致する。(2) `:` の無い header 行を無視するので、`Content-Length 100` のような行が消え、close まで読む成功になる。

### 実施内容
- (1) は誤りと確かめた。node で chunk size の正規表現と status line の正規表現を `"0\n"`・`"0\r"`・`"0;x\n"`・`"HTTP/1.1 200 OK\n"` などに当てると、すべて false だった。コードは変えず、`0\n\r\n\r\n` と `0\r\r\n\r\n` の 2 入力を試験に足した。
- (2) は `packages/core/src/broker.ts` の `parseResponse` を直した。`:` の無い header 行は `malformed HTTP response (header line without a colon)` で拒否する。`Content-Length 100` と `Transfer-Encoding chunked` の 2 入力を試験に足した。
- 試験は `packages/core/test/response-framing.test.ts` に 4 件追加（計 25 件）。

### 確認できた事実
- `broker.ts` だけを 41eef39 の内容に戻すと `response-framing.test.ts` は 2 件失敗・23 件合格（失敗は `:` の無い header の 2 件）。修正後は 25 件 exit 0。
- commit 前の作業ツリー（内容はこの commit と同じ）で `npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0。vitest 集計は 20 ファイル 249 件、4 ファイル 55 件、54 ファイル 453 件、28 ファイル 281 件、10 ファイル 81 件、4 ファイル 44 件。
- 41eef39 は GitHub の `br/br-f-core-36` に push 済みで、その checkout で build・typecheck・ルート `npm test` が exit 0 だった（28 ファイルの集計は 277 件）。`tsc --noEmit -p packages/nuxt` のエラーは 41eef39 で 61 件、基点 34f89b0 で 61 件、行・列番号を除いた差は新規 0 件・消滅 0 件。push 直後の PR #44 は OPEN、head 41eef39、mergeable は UNKNOWN（GitHub の計算前）、closing は #36。

### 未実施・未確認
- この commit の push、push 後の checkout での build・試験のやり直し、Nuxt の tsc エラーの基点との差。結果は再開手順 1 で確かめる。
- この commit（`:` の無い header 行の拒否）の独立した再レビュー。
- run 9553 の「直した方がよい」「判断を要する」は未対応: 1xx の中間応答（`100 Continue` の後の 200 を読まず、status 100 の非 2xx として扱う。send では `SEND_UNCONFIRMED` にならない）、chunk 拡張と trailer の構文検査、CLI が stderr の flush 前に `process.exit(1)` すること、core と CLI の判定規則の重複、head を utf8 で読むこと、`Transfer-Encoding` と `Content-Length` の併記。
- 下の「追記その 4」の未実施のうち、push と再レビュー以外の項目はそのまま残っている（CLI `runSend` の process ごとの試験、共用 `post` の各呼び出し側への影響、run 9073・run 9374 の判断事項、branch の Development リンク、Web ホスト経路の検証、親への合流、#37、親の最終検証）。

### 再開手順
1. `git ls-remote --heads https://github.com/unagents/agent-messenger.git br/br-f-core-36 int/broker-recovery-30` で GitHub 側の SHA を読み、手元の HEAD と比べる。
2. PR #44 の mergeable を読み、親 `int/broker-recovery-30` へ合流する。#36 は close しない。
3. sam へ結果と判断事項（1xx・3xx・408・429 の扱い、文面、応答の形の厳しさ）を報告し、`check_messages` で返答を読む。
4. Web / #37 を続ける。

## 2026-12-27 JST 夜 追記その 4（当時の記録。上の節が最新）: 再レビュー 2 件への対応（br/br-f-core-36）

対象: worktree `wt-br-f-core-36`、branch `br/br-f-core-36`。子 PR #44（base `int/broker-recovery-30`）。この追記は、下の実施内容と同じ commit に入っている（e61d039 の次の commit）。

### 受け取ったレビュー
- dc86d1e の再レビュー（run 9073）: 「必ず直す」3 件。(1) status line を `Number()` で読むので `2e2` が 200 になる。(2) `Transfer-Encoding` が `chunked` 以外（`gzip, chunked` など）・重複・折り返しのとき、長さを確かめられない本文を成功として読む。(3) chunk size を ascii で読むので、`0xb0` などの byte が `0` に化けて終端 chunk と読まれる。
- 6359c5c の再レビュー（run 9374）: 「必ず直す」は該当なし。`/send-message` を post する経路が MCP の道具と SDK のほかにあれば検査が漏れる、という指摘があり、grep で CLI の `runSend`（`packages/cli/src/commands.ts`）が該当した。

### 実施内容
- `packages/core/src/broker.ts` の `parseResponse`: status line は `HTTP/x.y` + 空白 1 個 + 3 桁でなければ malformed。空白か HTAB で始まる header 行（折り返し）は malformed。`Transfer-Encoding` の 2 本目は malformed。`Transfer-Encoding` の値が `chunked`（大文字小文字は問わない）以外は malformed。
- 同 `dechunk`: size 行を latin1 で読み、前後の空白は SP と HTAB だけを許す。
- `packages/cli/src/commands.ts`: `sendAnswerState` と `sendFailureText` を足し、`runSend` は post の失敗を `Failed: ...`（`requestSent === true` なら `SEND_UNCONFIRMED`）で exit 1、protocol の形でない 2xx も `SEND_UNCONFIRMED` で exit 1 にした。判定は core の `sendAnswerError` と同じ規則を CLI 側に持つ（client package は実行時に読み込むため）。
- 試験の追加: `packages/core/test/response-framing.test.ts`（21 件）、`packages/cli/test/send-answer.test.ts`（19 件、純関数のみ）。
- `:` の無い header 行を無視する挙動は変えていない。

### 確認できた事実
- `broker.ts` だけを e61d039 の内容に戻すと `response-framing.test.ts` は 14 件失敗・7 件合格。修正後は framing 関連 5 ファイル（response-framing・chunked-answer・content-length・send-unconfirmed・request-sent-boundary）で 85 件 exit 0。
- `send-answer.test.ts` は 19 件 exit 0。
- commit 前の作業ツリー（内容はこの commit と同じ）で `npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0。vitest 集計は 20 ファイル 249 件、4 ファイル 55 件、54 ファイル 453 件、28 ファイル 277 件、10 ファイル 81 件、4 ファイル 44 件。
- e61d039（6359c5c + 文書）は GitHub の `br/br-f-core-36` に push 済みで、その checkout で build・typecheck・ルート `npm test` が exit 0 だった。そのとき PR #44 は OPEN、head e61d039、MERGEABLE / CLEAN、closing は #36。
- 親の SHA の件は食い違いではなかった。c46a287（PR #43 の merge commit）は 34f89b0 の祖先で、34f89b0 はその後の文書 commit。GitHub の `int/broker-recovery-30` は 34f89b0。

### 未実施・未確認
- この commit の push、push 後の checkout での build・試験のやり直し、Nuxt の tsc エラーの基点との差（e61d039 の前の 6359c5c では新規 0 件）。結果は再開手順 1 で確かめる。
- この commit の独立した再レビュー。
- CLI の `runSend` を、5xx や形の違う 2xx を返す偽 broker に対して process ごと動かす試験（今あるのは純関数の試験と、実 broker での拒否の試験）。
- 共用の `post`（register・poll・heartbeat・health）で、以前は読めた不正な応答が失敗に変わることの各呼び出し側への影響。実 `net.Socket` で `write()` が同期 throw する条件。
- run 9073 と run 9374 の「直した方がよい」「判断を要する」の各項目（3xx・408・429 の扱い、`no answer from the broker` の文面、`message_id` が小数や `to_id` が空文字の応答など）は未対応。
- 既存 branch `br/br-f-core-36` 自体の Development リンク（紐付けは PR #44 経由のものだけ）。
- Web ホスト経路の検証（#21 側）、親への合流、#37、親の最終検証。

### 再開手順
1. `git ls-remote --heads https://github.com/unagents/agent-messenger.git br/br-f-core-36 int/broker-recovery-30` で GitHub 側の SHA を読み、手元の HEAD と比べる。
2. この commit の再レビュー結果を読む。「必ず直す」があれば直し、build・typecheck・`npm test` をやり直す。
3. PR #44 を親 `int/broker-recovery-30` へ合流する。#36 は close しない。
4. `check_messages` で sam の返答を読み、Web / #37 を続ける。

## 2026-12-27 JST 夜 追記その 3（当時の記録。上の節が最新）: sam の判断 3 点への対応 6359c5c（br/br-f-core-36）

対象: worktree `wt-br-f-core-36`、branch `br/br-f-core-36`。子 PR #44（base `int/broker-recovery-30`）。下の「追記その 2」は当時の記録。

### sam の判断（agent-messenger、2026-12-27 18:43 JST 受信）
- ① Content-Length も chunked も無い応答（接続 close まで読む）は既存互換で受ける。send は、正常 close かつ期待する broker 応答の形を満たすときだけ成功。異常 close・不完全・解釈不能は不明扱い。
- ② 宣言長を超える余剰 byte は捨てる（現状維持）。
- ③ 5xx は受理前を保証しないので、post 後の send / ping は `SEND_UNCONFIRMED`、自動再送なし。401/403 と broker が明示的に拒絶した 4xx は従来どおり。非 2xx 全部を未送信とはしない。post 後の 5xx と確実な拒否の対照試験を足す。
- 汎用 HTTP パーサの全面改築は不要。Nuxt の tsc エラーは基準との差で今回の新規 0 件を示せば完了扱い。PR の紐付けは維持し、branch のリンクは公式に可能な経路だけ（既存 branch の作り直し・削除はしない）。再レビュー後に親へ合流し、Web / #37 を続ける。#36 は Web 検証がそろうまで close しない。

### 実施内容
- 6359c5c: 5xx の応答と、2xx だが protocol の応答の形でないものを、send と ping で `SEND_UNCONFIRMED` にした。4xx は拒否のまま。変更は `packages/core/src/broker.ts`・`constants.ts`・`messenger.ts`・`tools/defs.ts`、試験 `packages/core/test/send-unconfirmed.test.ts`、`packages/client/test/peer-watch.test.ts`（偽 broker の send 応答に `message_id` を足した）。
- この追記と同じ commit: `docs/usage.md` と `packages/core/README.md` に 5xx と応答の形の扱いを追記。

### 確認できた事実
- `send-unconfirmed.test.ts` は修正後 2 回 exit 0（31 件）。`packages/core/src` を 6ac5496 の内容に戻した対照では 15 件失敗・16 件合格（5xx 3 件、4xx 3 件、形の合わない 2xx など）。
- 修正直後のルート `npm test` は exit 1 だった。`peer-watch.test.ts` の 2 件で、偽 broker の send 応答に `message_id` が無かったため。`message_id` を足した後、`peer-watch.test.ts` は 2 回 exit 0（12 件）。v0.4.0 の `src/broker.js` の send 応答は `message_id` を返している（204 行目）。
- その後の作業ツリー（コードは 6359c5c と同じ内容）で `npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0。vitest 集計は 20 ファイル 249 件、3 ファイル 36 件、54 ファイル 453 件、27 ファイル 256 件、10 ファイル 81 件、4 ファイル 44 件。
- `tsc --noEmit -p packages/nuxt` のエラーは 6359c5c で 61 件、基点 34f89b0 で 61 件。行・列番号を除いて比べた差は新規 0 件、消滅 0 件。
- 2026-12-27 19 時台 JST の `git ls-remote` で、GitHub の `br/br-f-core-36` は 6ac5496、`int/broker-recovery-30` は 34f89b0。

### 未実施・未確認
- dc86d1e の独立した再レビューは依頼済みで、この追記の時点で結果は届いていない。6359c5c の再レビューは未依頼。
- 6359c5c とこの追記の commit の push。結果は再開手順 1 で確かめる。
- 6359c5c の commit 後の checkout 上での build・試験のやり直し（上の結果は commit 前の作業ツリーのもの）。
- GitHub の `int/broker-recovery-30` が 34f89b0 と表示される件。下の統合 branch の節は c46a287 と記録しており、食い違いの原因は未確認。親へ合流する前に確かめる。
- 既存 branch `br/br-f-core-36` 自体の Development リンク（紐付けは PR #44 経由のものだけ）。
- 共用の `post`（register・poll・heartbeat）で、以前は読めた不正な応答が失敗に変わることの各呼び出し側への影響。実 `net.Socket` で `write()` が同期 throw する条件。
- Web ホスト経路の検証（#21 側）、親への合流、#37、親の最終検証。

### 再開手順
1. `git ls-remote --heads https://github.com/unagents/agent-messenger.git br/br-f-core-36 int/broker-recovery-30` で GitHub 側の SHA を読み、手元の HEAD と比べる。
2. dc86d1e の再レビュー結果を読む。6359c5c の再レビューを依頼する。「必ず直す」があれば直し、build・typecheck・`npm test` をやり直す。
3. 親の SHA の食い違い（34f89b0 / c46a287）を確かめてから、PR #44 を親へ合流する。#36 は close しない。
4. `check_messages` で sam の返答を読み、Web / #37 を続ける。

## 2026-12-27 JST 夜 追記その 2（当時の記録。上の節が最新）: 再レビュー指摘の修正 2470f93・c6be63b・dc86d1e（br/br-f-core-36）

対象: worktree `wt-br-f-core-36`、branch `br/br-f-core-36`。下の「#36 子 branch」の節は当時の記録で、食い違う箇所はこの節が最新。

### 受けた指示（agent-messenger、sam-http、2026-12-27T09:18Z）
- `br/br-f-core-36` を #36 の Development に紐付ける。PR #44 は GraphQL `addCloseIssueReferences` で紐付ける。
- Web 経路は #21 側の別 branch で実証する。PR #44 へ Web 候補を取り込まない。
- PR #44 は、Nuxt 試験の型エラー 4 件の解消、独立再レビュー（`written` の境界は 未書込 / 部分書込 / 応答喪失 の区別を対照確認）、現 head の build・typecheck・test を通してから親へ合流する。
- #36 は Web 検証がそろうまで close しない。#37 の準備は並行可。最終検証は全候補がそろった後。

### 実施内容（7daf4a4 からの commit 順）
- 2470f93: `packages/nuxt/test/host-distinct.test.ts` と `host-recovery.test.ts` の `mcp-defs` の import に `.js` を付けた。
- c6be63b: `written = true` を `sock.write` の前へ移した。数字だけでない Content-Length は `malformed HTTP response` にした。試験 `request-sent-boundary.test.ts`（`node:net` の connect を偽 socket に差し替え）と `content-length.test.ts`（生 TCP server）を追加。
- dc86d1e: c6be63b の再レビュー（「必ず直す」4 件）への対応。`packages/core/src/broker.ts` のみ。
  - `Number.isSafeInteger` でない Content-Length（桁数の多い値）は malformed。
  - 値の違う Content-Length の重複は malformed（同じ値の重複は受ける）。
  - `dechunk` は、終端 chunk が無い・chunk が宣言より短い・chunk の後の CRLF が無い・size が 16 進でない本文を例外にする（以前は途中までを黙って返した）。
  - URL 解析失敗・http 以外・`netConnect` の同期 throw にも `requestSent: false` を付ける。
  - `write()` が throw しても `written` を false に戻さない（c6be63b は戻していた。false は「未送信」を意味し再送を招くため）。
  - `connect` の listener の先頭に `if (settled) return`（timeout 後に connect が来ても書かない）。
  - 試験: `chunked-answer.test.ts` を追加、`content-length.test.ts` と `request-sent-boundary.test.ts` に上記の場合を追加。
- PR #44 と Issue #36 を `addCloseIssueReferences` で紐付けた（取り消しは `removeCloseIssueReferences`）。

### 確認できた事実
- dc86d1e の内容（commit 前の作業ツリー）で、対象 4 ファイル（`request-sent-boundary`・`content-length`・`chunked-answer`・`send-unconfirmed`）は 2 回とも exit 0（46 件）。`broker.ts` だけを c6be63b のものへ差し替えると 15 件が失敗した。
- 同じ作業ツリーで `npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0（core は 27 ファイル 238 件）。2470f93 の時点でも 3 つとも exit 0。
- `tsc --noEmit -p packages/nuxt` は exit 2 で 61 件のエラー（7daf4a4 では 67 件）。`host-distinct` / `host-recovery` のエラーは 0 件。残り 61 件の内訳は記録していない。ルートの `npm run typecheck` の対象外。
- PR #44 は紐付けの後の読み取りで OPEN、`closingIssuesReferences` は [36]。
- 試験後に残っていた broker プロセス 2 件は `wt-web/.scratch/sam-relay` 配下のもので、この worktree の試験が起動したものではない。
- 2026-12-27 18:40 JST ごろの `git ls-remote` で、GitHub の `int/broker-recovery-30` は 34f89b0 と表示された。下の統合 branch の節は c46a287 と記録しており、食い違う。原因は未確認。

### 未実施・未確認
- dc86d1e の独立した再レビュー（c6be63b までは実施済み）。
- この追記の時点で 2470f93・c6be63b・dc86d1e は GitHub へ未 push。この追記の commit と一緒に push する。結果は再開手順 1 で確かめる。
- 既存 branch `br/br-f-core-36` 自体の Development リンク。既存 branch に対する `createLinkedBranch` の挙動が未確認のため実行していない。紐付けは PR #44 経由のものだけ。
- 再レビューが「判断を要する」とした点は未対応: Content-Length も chunked も無い応答（接続 close まで読む）を受けるか、宣言長を超える余剰 byte を異常とするか、非 2xx（`requestSent` なし）を未受付とみなしてよいか（broker の契約次第）。
- 公開 `send_message` / `send_ping` の経路で、不完全な chunked 応答などの後に遅れた再送や別 broker への切替が起きないことの試験。今ある試験は `broker.post` と `sendUnconfirmedText` まで。
- 共用の `post`（register・poll・heartbeat）で、以前は読めた不正な応答が失敗に変わることの、各呼び出し側への影響。
- 実 `net.Socket` で `write()` が同期 throw する条件（偽 socket の試験は実 socket の挙動を証明しない）。
- Web ホスト経路の検証（#21 側）、親への合流、#37、親の最終検証。

### 再開手順
1. `git ls-remote --heads https://github.com/unagents/agent-messenger.git br/br-f-core-36 int/broker-recovery-30` で GitHub 側の SHA を読み、手元の HEAD と比べる。親の SHA の食い違い（34f89b0 / c46a287）もここで確かめる。
2. dc86d1e の再レビュー結果を読み、「必ず直す」があれば直して対象 4 ファイルと build・typecheck・`npm test` をやり直す。
3. `check_messages` で sam の返答を読む。「判断を要する」の 3 点は sam の判断を待つ。
4. 再レビューと検証が通ってから PR #44 を親へ合流する。#36 は close しない。

## 2026-12-27 JST 夜 追記（当時の記録。上の「その 2」が最新）: Issue #36 送信の未受付と受付結果不明の区別（br/br-f-core-36）

対象: worktree `wt-br-f-core-36`、branch `br/br-f-core-36`。基点は親 `int/broker-recovery-30` の 34f89b0。統合 branch の最新は下の節。

### 実施内容（34f89b0 からの commit 順）
- 08fda87: 試験。stdio と SDK/Nuxt が broker 停止をまたいで同じ session を保つ。
- 50f87e8: 要求を出した後に応答を得られなかった送信を `SEND_UNCONFIRMED` とし、再送しない（`broker.ts` の `requestSent`、`constants.ts`、`messenger.ts`、`tools/defs.ts`）。
- 8ea1efa: 試験。stdio ホストの実プロセスで、名前競合・broker の拒否・応答喪失・未送信・明示 close・起動失敗を区別する。
- d4c7a7b: core README に `SEND_UNCONFIRMED` を追記。
- a3f7d69: 再レビュー指摘 2 件。宣言した Content-Length より短い応答は例外（`truncated HTTP response`）にする。`written` は `sock.write` の後で立てる。
- 2f2661f: close 後の 0.14.x 互換 `send`・`ping` が `#ready()` を通らず broker へ届いていたため、`sendMode` の先頭で `CLOSED` にした。Nuxt 経路の区別試験 `packages/nuxt/test/host-distinct.test.ts` を追加。
- 4ae4be4: `docs/usage.md`、core README、Nuxt README に送信失敗の区別と close 後の送信を追記。

### 確認できた事実
- 短い応答の回帰試験は、修正前の `broker.ts` では失敗し（`expected a rejection`）、修正後は `send-unconfirmed.test.ts` が 2 回 exit 0（13 件）。
- Nuxt 区別試験は 2f2661f の修正前に 1 件失敗（close 後の SDK `m.send` が成功し `message_id: 7` が返った）。修正後は 2 回 exit 0（2 件）で、close 後は `CLOSED: client closed`。
- Nuxt の工具（`toMcpToolDefinitions`）と SDK の結果: 名前競合 `NAME_TAKEN`、拒否 `Failed to send: Peer ... not found` / `REQUEST_FAILED`、応答喪失 `SEND_UNCONFIRMED`、未送信 `ECONNREFUSED`（SDK の code は `UNKNOWN`）、close 後 `CLOSED`。
- 2f2661f の内容（その後は文書だけの変更）で `npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0。vitest 集計は 20 ファイル 249 件、3 ファイル 36 件、54 ファイル 453 件、24 ファイル 205 件、10 ファイル 81 件、4 ファイル 44 件。試験後の残留プロセスなし。

### 未実施・未確認
- push と子 PR は済んだ（当初この節は「未 push・PR 未作成」と書いていた。以下が最新）: GitHub の `br/br-f-core-36` へ 4389cad を push し、子 PR #44（base `int/broker-recovery-30`）を作った。作成後の読み取りで OPEN、mergeable MERGEABLE / CLEAN、CI の check は 0 件。その後この記述の修正 commit を同じ branch へ足した。
- PR #44 の本文に `Closes #36` を書いたが、Issue #36 の Development リンクは付いていない（`closingIssuesReferences` が空。#36 に紐付いている branch は `br/br-f-host-36` だけ）。紐付けは未解決。
- この worktree の `origin` は Gitea で、GitHub の remote は無い（push は URL を直接指定する）。
- Web ホスト経路の検証。この branch に Web ホストの package は無い。PR #21（`feature/web-http-events-resume` → master、OPEN）側の Web 専用差分の分離も未着手。
- `written` の位置の変更（a3f7d69）には試験が無い。
- `tsc --noEmit -p packages/nuxt` は `host-distinct.test.ts` に 4 件のエラーを出す（import の拡張子 1 件、暗黙の any 3 件）。直していない。ルートの `npm run typecheck` の対象外。
- a3f7d69 と 2f2661f の独立した再レビュー。4ae4be4 の checkout 上での build・試験（文書だけの変更）。
- 実 broker・別ホスト 2 台、Perry native build、Node 配布物での確認。親への合流、#37、親の最終検証。

### 再開手順
1. `git ls-remote --heads https://github.com/unagents/agent-messenger.git br/br-f-core-36` で GitHub 側の SHA と手元の HEAD の一致を確かめる。
2. Issue #36 と PR #44（または branch `br/br-f-core-36`）の Development の紐付け、および Web ホスト経路の扱い（PR #21 側で別に行うか、PR #44 に取り込むか）は、2026-12-27 18:17 JST ごろ agent-messenger で `sam` へ pull で問い合わせた（PR #44 の報告と同じ 1 通。await_reply 登録済み）。この追記の時点で返答は無い。`check_messages` で返答を読む。
3. 返答に従って紐付けと Web 経路の作業を行う。返答までは PR #44 を merge しない。
4. PR #44 の再レビューの後に親へ合流し、#37 へ進む。親の最終検証は全部そろってから 1 回。

## 2026-12-27 JST 夜 追記（当時の記録。冒頭の「#36 を PR #44 で合流」の節が最新）: #32 追加指摘の修正 1ec9662 を PR #43 で int/broker-recovery-30 へ合流

対象: worktree `wt-br-int`、branch `int/broker-recovery-30`。

### 実施内容
- PR #43（head `br/br-d-reregister-32` 357bc79、base `int/broker-recovery-30`）を merge commit で merge した。親は 0fb7152 から c46a287 へ進んだ。
- 含まれる変更: 1ec9662（`carryOverOnce` 末尾の ACK を、取得に使った登録が変わっていないときだけ送る）、29b3ba5（docs）、357bc79（親を子へ取り込む merge。衝突は `docs/handoff.md` のみで、コードの衝突はなし）。
- 親との差分（0fb7152..c46a287）: `docs/handoff.md`、`packages/core/src/inbox.ts`（8 行）、`packages/core/test/inbox-reregister-inflight.test.ts`（86 行）。

### 確認できた事実
- GitHub 側の `int/broker-recovery-30` は c46a287、ローカル `wt-br-int` も c46a287（fast-forward）。1ec9662 と e05adc9 を含む。master は 27c509c のまま。
- c46a287 と 357bc79 は内容が同一（`git diff --quiet` exit 0）。

### テスト・検証
- 357bc79（c46a287 と同一内容）で実行: `npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0。vitest 集計は 20 ファイル 249 件、3 ファイル 36 件、52 ファイル 449 件、23 ファイル 192 件、8 ファイル 78 件、4 ファイル 44 件。試験後の残留プロセスなし。
- c46a287 の checkout 上では build・試験を実行していない。
- PR #43 に CI の check は報告されていない。

### 未実施・未確認
- 1ec9662 の独立した再レビュー。
- 親の最終検証（sam-http の指示: 全修正と #36/#37 の完了後に 1 回）。
- 実 broker・別ホスト 2 台での確認、Perry native build、Node 配布物での実行。
- master・release・本番への反映（指示により行わない）。

### 再開手順
1. `git ls-remote --heads` で `int/broker-recovery-30` の GitHub 側 SHA とローカル HEAD の一致を確かめる。
2. #36/#37 を従来の範囲で進める。
3. 全修正と #36/#37 がそろった後、親で build・typecheck・`npm test` の最終検証を 1 回実行し、結果を sam-http へ報告する。

## 2026-12-27 JST 夜 追記（当時の記録。上の節が最新）: Issue #32 追加指摘の修正 1ec9662（子 PR #42）

対象: worktree `wt-br-d-reregister-32`、branch `br/br-d-reregister-32`。

### 実施内容
- 1ec9662: `carryOverOnce` の末尾の `/acknowledge-messages` は、`registrationChanged()` が偽のときだけ送る。直前の取得が失敗した場合と、再登録が続いて取得を打ち切った場合は、`localBuffer` の ids は旧登録のものなので、新しい (URL, peer id) へ ACK しない。メッセージは `carried` に残り、`checkMessages` で読める。
- 変更ファイル（848a864 との差分、91 行追加 3 行削除）: `packages/core/src/inbox.ts`（8 行）、`packages/core/test/inbox-reregister-inflight.test.ts`（86 行）。
- 追加した試験は `inbox-reregister-inflight.test.ts` の「carryOver, the final acknowledge ...（#32 review 3）」の 4 件（変更なしの対照、取得の保留中に peer id が変わり取得が失敗、同じく broker URL が変わり失敗、3 回の取得すべてで登録が変わる打ち切り）。

### テスト・検証（1ec9662 の内容で実行）
- 修正前: 同ファイル 16 件中 3 件が失敗（旧登録の id 1 が新しい登録へ ACK された）。対照の 1 件は修正前から通過。
- 修正後: `inbox-reregister-inflight.test.ts`・`inbox-reregister.test.ts`・`inbox-switch.test.ts` の 3 ファイル 29 件を 3 回、すべて exit 0。
- `packages/core` の vitest: 23 ファイル 192 件通過。
- `npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0。vitest 集計は 20 ファイル 243 件、3 ファイル 36 件、52 ファイル 449 件、23 ファイル 192 件、8 ファイル 78 件、4 ファイル 44 件。
- 試験後の残留プロセスなし（pgrep で確認）。

### 未実施・未確認
- 1ec9662 の独立した再レビュー。
- 実 broker・別ホスト 2 台での確認（試験は fake の broker のみ）、Perry native build、Node 配布物での実行。
- 統合 branch への合流（1ec9662 は統合 branch に入っていない。統合 branch は 0fb7152 のまま）。

### 残る制約
- 旧登録へ ACK しなかったメッセージは、旧 broker 側では未 ACK のまま残る。同じ登録へ戻った場合の再取得での重複は試験していない。

### 再開手順
1. `git ls-remote --heads` で `br/br-d-reregister-32` の GitHub 側 SHA がローカル HEAD と一致するか確かめる。
2. sam-http の指示に従い、統合 branch `int/broker-recovery-30` へ合流し、build・typecheck・`npm test` を実行する。

## 2026-12-27 JST 夕方 追記（当時の記録。上の節が最新）: #31・#32 のレビュー修正を int/broker-recovery-30 へ合流

対象: worktree `wt-br-int`、branch `int/broker-recovery-30`。

### 実施内容
- `br/br-e-rejoin-31`（2f41cc4、修正 e05adc9、子 PR #41）を merge した（2922e72）。
- `br/br-d-reregister-32`（848a864、修正 a60fba4、子 PR #42）を merge した（1bc1f9a）。
- 衝突は 2 回とも `docs/handoff.md` だけ。両側の節を残して解決した。packages 配下の衝突は無い。

### テスト・検証（1bc1f9a で 1 回実行）
- `npm run build` exit 0、`npm run typecheck` exit 0、ルート `npm test` exit 0。
- vitest 集計: 20 ファイル 249 件、3 ファイル 36 件、52 ファイル 449 件、23 ファイル 188 件、8 ファイル 78 件、4 ファイル 44 件。失敗 0。
- 試験後の残留プロセスなし（pgrep で確認）。

### 未実施・未確認
- e05adc9・a60fba4 の独立した再レビュー。
- 別ホスト 2 台の実機、Perry native build、Node 配布物、CLI の UNAUTHORIZED 表示。
- #36（Web）、#37（E2E）。master への merge、release、本番変更はしていない。

### 再開手順
1. `git ls-remote --heads` で `int/broker-recovery-30` の GitHub 側 SHA がローカル HEAD と一致するか確かめる。
2. PR #38〜#42 の状態を `gh pr list --state all` で確かめる。
3. sam-http の指示に従い、#36、#37 の順に進める。

## 2026-12-27 JST 夕方 追記（当時の記録。上の節が最新）: Issue #32 レビュー修正 a60fba4（子 PR #42）

対象: worktree `wt-br-d-reregister-32`、branch `br/br-d-reregister-32`。

### 実施内容
- a60fba4: `packages/core/src/inbox.ts` の `pollOnce` と `checkMessagesOnce` で、await の前に取った broker URL と peer id を各 await の後に検査する。変わっていたら、古い登録の応答は ACK せずに退避し（次の取得で carried として読める）、新しい登録で取り直す。`/poll-messages` と `/get-buffered-messages` は await 前に取った peer id で呼ぶ。`checkMessagesOnce` の取り直しは回数に上限がある。
- 変更ファイル（28860e5 との差分、369 行追加 15 行削除）: `packages/core/src/inbox.ts`（106 行変更）、`packages/core/test/inbox-reregister-inflight.test.ts`（新規 278 行）。
- 公開 export の追加なし。`packages/broker`、`packages/protocol`、`packages/client` は変更なし。

### 調査結果（修正前の対照）
- inbox.ts を 28860e5 の内容に戻して新規試験 12 件を実行: 8 件失敗、4 件通過。
- 失敗した 8 件: handler ありで応答保留中に peer id／broker URL が変わる 4 件、`the old state does not drop the new message with the same number` の 2 件、`the old answer is carried, not acknowledged on the new registration` の 2 件。既存の直列化（`exclusive`）では防がれていなかった。
- 通過した 4 件: handler なしで peer id／broker URL が変わる場合（新着が poll 経由・buffered 経由）。修正前から通る対照として残した。

### テスト・検証（a60fba4 の内容で実行）
- `npm run typecheck` exit 0、`npm run build` exit 0。
- `packages/core` の vitest: 23 ファイル 188 件通過（基準 28860e5 は 22 ファイル 176 件）。
- ルート `npm test` exit 0。vitest 集計は 20 ファイル 243 件、3 ファイル 36 件、52 ファイル 449 件、23 ファイル 188 件、8 ファイル 78 件、4 ファイル 44 件。
- `inbox-reregister-inflight.test.ts` と `inbox-reregister.test.ts` を 3 回、すべて exit 0。
- 試験後の残留プロセスなし（pgrep で確認）。

### 未実施・未確認
- a60fba4 の独立した再レビュー。
- 実 broker・別ホストでの確認（試験は fake broker のみ）。Perry native build、Node 配布物での実行。
- #31 のレビュー修正（`br/br-e-rejoin-31` の e05adc9）はこの branch に入っていない。統合 branch への合流も未実施。

### 再開手順
1. `git ls-remote --heads` で `br/br-d-reregister-32` の GitHub 側 SHA がローカル HEAD と一致するか確かめる。
2. sam-http の指示に従って統合 branch へ合流し、合流後に build・typecheck・`npm test` を実行する。

## 2026-12-27 JST 夕方 追記（この節が最新）: Issue #31 レビュー修正 e05adc9（子 PR #41）

対象: worktree `wt-br-e-rejoin-31`、branch `br/br-e-rejoin-31`。

### 実施内容
- e05adc9: pending 行に broker 内だけの `relay_id` を持たせて保存する。handover の再試行で同じ `mesh_key` を送り、受理が確認できた行だけを消す。`relay_id` の無い古い保存ファイルは `load` で採番し、全項目を読み終えた後に 1 回だけ保存する。
- 変更ファイル（530da5f との差分、205 行追加 13 行削除）: `packages/broker/src/handlers.ts`、`packages/broker/src/relay.ts`、`packages/broker/src/state.ts`、`packages/broker/test/rejoin.test.ts`。
- 追加した試験は `rejoin.test.ts` の 6 番台（同内容の別行、POST 待ち中に届いた同内容の行、受理応答の喪失後の再試行、`items` の無い旧 broker の部分受理と非 2xx、`relay_id` の再読込での維持）。

### テスト・検証（e05adc9 の内容で実行）
- `npm run typecheck` exit 0、`npm run build` exit 0。
- `packages/broker` の vitest: 20 ファイル 249 件通過（`rejoin.test.ts` は 16 件）。`rejoin.test.ts` 単独を 3 回、すべて exit 0。
- ルート `npm test` exit 0。vitest 集計は 20 ファイル 249 件、3 ファイル 36 件、52 ファイル 439 件、16 ファイル 113 件、8 ファイル 78 件、4 ファイル 44 件。
- 試験後の残留プロセスなし（pgrep で確認）。

### 未実施・未確認
- e05adc9 の独立した再レビュー。
- 別ホスト 2 台の実機での確認、Perry native build、Node 配布物での実行。
- 統合 branch への合流（e05adc9 は統合 branch に入っていない）。

### 互換性の制約（変更なし）
- 応答に `items` を返さない旧 broker、404 で `/send-message` へ迂回する相手では重複防止を保証しない。exactly-once は主張しない。

### 再開手順
1. `git ls-remote --heads` で `br/br-e-rejoin-31` の GitHub 側 SHA がローカル HEAD と一致するか確かめる。
2. sam-http の指示に従い、#32 の修正がそろってから統合 branch へ合流する。合流後に build・typecheck・`npm test` を実行する。

## 2026-12-27 Issue #32 [BR-D] 再登録の世代境界（当時の記録。上の節が最新）

- 対象: worktree `wt-br-d-reregister-32` / branch `br/br-d-reregister-32` / 基点 0f4af0e。
- 実施: 同じ broker URL で peer id だけ変わる再登録を、inbox の URL 切替と同じ境界にした。`doneIds` / `ackPending` を捨て、未 ACK は carried へ移す。送信中の `/acknowledge-messages` は送信開始時の peer id を使い、失敗しても置き換わった id には保持しない。
- 認証拒否: 再解決の `UNAUTHORIZED` は 27c509c 同様、`NAME_TAKEN` だけ `failWith`。起動時の stream `UNAUTHORIZED` は connect 失敗のまま。messenger.ts は変更しない。
- watch はクライアントが対象を保持しない（都度再送しない）。別 peer への継承は追加しない。
- 試験: `packages/core/test/inbox-reregister.test.ts` 2 件を 3 回成功。`packages/core` vitest 142、`packages/client` vitest 211、`npm run typecheck` と `npm run build` exit 0、`npm test` exit 0（protocol 38 / core 142 / broker 61 / client 211 / cli 12）。
- 残: 同時障害の再登録 1 回、切替中の遅延 register の取り消しは既存試験（reresolve-double / reresolve-switch / set-broker / held-reregister / peer-watch）が基点で合格。新しい状態機械は足していない。

## 2026-12-27 Issue #34 review fixes (br/br-c-spawn-lock-34)

Latest state: review fixes are committed locally. This is not a completion of the whole issue, and nothing was pushed.

- Branch `br/br-c-spawn-lock-34`, worktree `wt-br-c-spawn-lock-34`. Review base `5472233`. Local commits on top: `3a7aca2` (implementation), `985add0` (real-process tests), `67d3b04` (host-token expectation). Working tree clean as of the status check in this note.
- `ensureBroker` treats only `status === "ok"` as a running broker. Non-broker JSON 200 on the local autoStart unnamed path goes to `startLocalBroker` and can fail as `port_in_use`. Other paths still throw `BROKER_UNREACHABLE`. `release` renames, checks the nonce, and restores a newer lock. Lock and fail file names include a sanitized hostname. Unused messenger imports removed. Timing comment is 25200 ms.
- Tests: `ensure-broker-foreign.test.ts`, `spawn-lock-procs.test.ts` plus `spawn-lock-client.mjs` and `spawn-lock-fake-broker.mjs`, and lock-name expectations in `broker-start.test.ts`.
- Verified 2026-12-27: the three changed test files passed 3 times (21 tests each run). Then `packages/core` vitest 19 files / 134 tests passed, `packages/client` vitest passed, `npm run typecheck` and `npm run build` ran inside the same command, and root `npm test` exited 0. Observed package counts in that `npm test`: client 52 files / 439 tests, core 19 files / 134 tests, nuxt 8 files / 78 tests, protocol 4 files / 44 tests. Process tests assert their own pids are gone in `afterEach`. A one-line expectation fix (`67d3b04`) was committed after an earlier failure; the repeated runs above are after that fix.
- Not verified: Node/Perry distribution artifacts. Not changed: timeout plural wording, concurrent fail-file writes, repeated-call spawn spacing. Do not push.

## 2026-12-27 Issue #31 [BR-E] fallback broker の再合流（完了・ローカルコミット済み）（当時の記録。上の節が最新）

- 対象: worktree `wt-br-e-rejoin-31`、branch `br/br-e-rejoin-31`。
- 基点: `27c509c`（Merge branch `release/0.14.5`）。
- 実装コミット: `5a2494d6bd9fc88c3b4f1405dbcfe4773767005b`
  `broker: fallback handover keeps what was not confirmed, dedups by mesh_key, checks the target first (#31)`。
- 作業ツリーは実装コミット時点で clean。push はしていない。

### 実施内容

- fallback の handover 前に発見先の `/health` と認証付き `/list-peers` を確認する。不通・認証不適合なら relay せず居残る。
- relay は `mesh_key`（`<broker id>:<message id>`）を付け、応答の `items` で confirmed なものだけ消す。POST 待ち中に受理した分は snapshot に含めず残す。
- 受理側は `relayKeys`（保存項目 `relay_keys`、読み込み時末尾 4000 件）で再受理を duplicate とする。drain 中の新規 `/send-message` は再送可能な拒否。
- 旧 broker（`items` 無し、または 404 で `/send-message` 迂回）では重複防止を保証しない。コメントに書いた。exactly-once は主張しない。
- held は既存契約どおり relay 対象に含めない。保存されていない停止中データは回収しない。

### 確認できた事実

- `git diff --stat 27c509c HEAD`（実装コミット）: handlers.ts +34/-、index.ts +20/-、relay.ts +198/-、state.ts +8、rejoin.test.ts +480、protocol http.ts +16。合計 6 files, 709 insertions, 47 deletions。
- このセッションで `cd wt-br-e-rejoin-31 && npm test` は終了コード 0。標準出力は途中で切れており、全ワークスペースの最終件数行は見ていない。件数を成功の根拠にしない。
- 先行セッションで broker の `npx vitest run`（rejoin 10 件を含む）と `npm run typecheck` / `npm run build` が成功した記録がある。このセッションでは再実行していない。

### 変更ファイル（実装コミット）

- `packages/broker/src/relay.ts`
- `packages/broker/src/index.ts`
- `packages/broker/src/handlers.ts`
- `packages/broker/src/state.ts`
- `packages/broker/test/rejoin.test.ts`
- `packages/protocol/src/http.ts`

`packages/core` と `packages/client` は未変更。

### 残作業

- push と GitHub Issue 更新は依頼範囲外。未実施。
- 引継ぎ追記コミットは、この文書を書いた後にローカルのみ行う。
