# Issue #11（AM-B）引継ぎ: web 起動時の git ハングと CLI stdout / 版表示

- 担当: AM-B。worktree `wt-resume-b`、branch `feat/messenger-resume-b`、基点 `2f12789e6687cd05399e2caadef7c2b17b911395`。
- PR 先: `feature/web-http-events-resume`（統合は AM-A）。master への merge、版の変更、publish、broker 設定の変更はしていない。
- 共有の `task.md` は編集していない（編集の競合を避けるため、この文書を #11 専用の引継ぎにした）。

## 最新状態（2026-12-23 20:50 JST）

### 実施内容

1. `packages/core/src/peer.ts`
   - `git()` の `spawnSync` に `timeout: HELPER_TIMEOUT_MS`（3000 ms）と `killSignal: "SIGKILL"` を付け、try/catch で囲んだ。git が無い・非 0 終了・空出力・例外・時間切れのどれでも `null` を返す。
   - `detectTty()` の `ps` にも同じ上限を付け、`r.error` または stdout 無しなら `null`。
   - `HELPER_TIMEOUT_MS` を export した。
2. `packages/cli/src/main.ts`
   - 引数が `--version` だけのときは citty を通さず `process.stdout.write(VERSION + "\n")`。
   - それ以外は `runMain(main, { showUsage })` で、usage を `renderUsage` の結果のまま stdout へ書く（consola を通さないので `[log] ` が付かない）。エラー文は従来どおり consola 経由で stderr。
   - `web` の説明文に「この help の版は CLI loader の版、`web --version` は client の版」を足した。版の値は変えていない。
3. 追加した試験（Sonnet への委譲で作成、AM-B が実物を読み実行して検査）
   - `packages/core/test/helpers/fake-git.ts`（hang / fail / empty / none の偽 git。PATH は試験内だけで差し替え）
   - `packages/core/test/git-root.test.ts`（6 件）
   - `packages/client/test/web-git-hang.test.ts`（6 件。再登録の検査は AM-B が empty から hang の偽 git に変更）
   - `packages/cli/test/ci-stdout.test.ts`（CI="1" / "true" / 未設定 × `--version` / `--help` / 不明コマンド、9 件）

### 確認できた事実（macOS arm64、node v24.16.0、npm 11.13.0 での実測）

旧版（src の 2 ファイルだけを基点に戻して build）:

- `git-root.test.ts`: 4 成功 / 2 失敗。hang は `detectGitRoot` が 30.2 秒（偽 git の sleep 30 が終わるまで）、empty は `''` を返す。
- `web-git-hang.test.ts`: 5 成功 / 1 失敗。hang は 15 秒待っても listen の行が出ない。
- `CI=1` の `ci-stdout.test.ts` と `cli.test.ts`: 5 失敗 / 29 成功。`--version` の stdout は `[log] 0.13.1\n`。

修正版:

- `git-root.test.ts` 6/6。hang は 3.0 秒で `null`、偽 git のプロセスは残らない。
- `web-git-hang.test.ts` 6/6。`/health` 200 まで real 0.1 秒、none 0.1 秒、fail 0.3 秒、empty 0.3 秒、hang 3.1 秒。どの条件でも認証付き `POST /mcp` の initialize が 200。hang の偽 git で broker を再起動して再登録させても `rev-parse --show-toplevel` の呼び出しは 1 回のまま。
- `CI=1` / `CI=true` / `CI` 未設定で `ci-stdout.test.ts` と `cli.test.ts` は 34/34。
- `CI=1 node packages/cli/dist/main.mjs --version` の stdout は `0.13.1\n`、stderr は空。`--help` の先頭に `[log] ` なし。不明コマンドは exit 1、usage は stdout、`[error] Unknown command ...` は stderr。
- `npm run build` exit 0。`npm run typecheck` は `CI=1` と未設定の両方で exit 0。
- `npm test` は `CI=1` と未設定の両方で exit 0（225 / 47 / 513 / 119 / 78 / 44、失敗 0）。

### 2.1 の原因

citty 0.1.6 は `--version`・`--help`・usage を `consola.log` で出す。consola 3.4.2 は `CI` が設定されていると BasicReporter を選び、各行に `[log] ` を付けて stdout に書く。`packages/cli/test/helpers.ts` の `cliEnv` は `CI` を親から引き継ぐので、`CI=1` の既存試験 `help / version` が落ちていた。試験は緩めていない。

### 2.2 版の差の根拠（Sonnet の静的照合を AM-B が確認）

- CLI `--version` と help 見出しは `packages/cli/package.json` の 0.13.1（CLI loader の版）。`web` に version が無いので citty が親の版を見出しに使う。
- `web` の起動 log・MCP `serverInfo.version`・道具の説明は core / client の 0.14.4。
- `docs/release-0.14.0.md`〜`release-0.14.4.md` が「cli の版は変えない（0.13.1）」と記録し、`packages/cli/test/cli.test.ts` が `VERSION` を `0.13.1` に固定、`plugin-version.test.ts` が plugin の版を CLI の版に合わせている。package ごとに別の版を持つ運用で、値の誤りではない。
- ただし `web --help` の見出しは動く client の版ではないので、説明文に注記を足した。
- 読み取りだけの結論: `agent-messenger web --version` は client の `web.mjs` に渡り 0.14.4 を出す（package の取得が走る経路なので未実行）。

### 未実施・未検証

- Linux での実行（この担当の実測は macOS arm64 だけ）。
- native（Perry）client の build と実行。`spawnSync` の `timeout` / `killSignal` が Perry で同じに働くかは未確認。
- 実物の `git` が実際に止まる環境での `web` 起動（偽 git での実測だけ）。
- `agent-messenger web --version` の実行。
- broker の mesh のフレークは AM-C 担当で、扱っていない。この担当の 4 回の `npm test`（CI=1・未設定 各 2 回）では失敗 0。

### 設計の判断

- 上限 3000 ms: 通常の `git rev-parse` は 0.3 秒以内（実測）。上限を超えたら git root なしで登録する。git root は peer の表示・絞り込み用で、メッセージの送受信には不要。
- `SIGKILL`: 止まった git は SIGTERM に応じないことがある。
- 時間切れのとき子の git が生んだ孫プロセスまでは止めない（`spawnSync` は直接の子だけを kill する）。

### 残作業と再開手順

1. 独立レビューは実施済み（下の「独立レビュー」節）。
2. GitHub へ branch `feat/messenger-resume-b` を push し、`feature/web-http-events-resume` 向けの子 PR を作る（PR 番号は下の「提出」節に追記する）。
3. Issue #11 に結果を「Sam宛・AM-B」で記録する。
4. 再実測の手順: `npm run build && npm run typecheck`、`CI=1 npm test`、`env -u CI npm test`。旧版の再現は `git stash push -- packages/core/src/peer.ts packages/cli/src/main.ts` の後に build して `packages/core` の `npx vitest run test/git-root.test.ts`、`packages/client` の `npx vitest run test/web-git-hang.test.ts`、`packages/cli` の `CI=1 npx vitest run test/ci-stdout.test.ts test/cli.test.ts`。終わったら `git stash pop` と build。

## 独立レビュー（2026-12-23、commit 802c565 が対象）

- 別のサブエージェントが差分 7 ファイルを読み、試験を実行した。要修正は 0 件。
- 修正を勧める 1 件: `web-git-hang.test.ts` の hang の検査が偽 git の起動しか見ていなかった。時間切れ後に偽 git のプロセスが残らないことの断言を足した（反映済み）。
- 任意の指摘（変更していない）: 上限 3 秒は遅い disk で git root が null になり得る（送受信は続く。延ばすなら `HELPER_TIMEOUT_MS` だけ）。空の stdout は修正前の `""` から `null` に変わる。`--version` の判定は citty と同じ「引数が `--version` だけ」。TTY での usage の色は未実測。client の試験が core の `test/helpers` を相対 import している。`withPath` は process の PATH を差し替えるので threads プールでは競合し得る。tmp が git repo の中にある環境では「非 git」の検査が落ちる。
- 反映後の再実測（macOS arm64）: `web-git-hang.test.ts` 6/6、`npm run typecheck` exit 0、`CI=1 npm test` と `env -u CI npm test` はどちらも exit 0（225 / 47 / 513 / 119 / 78 / 44、失敗 0）。偽 git の残プロセスと tmp の残骸は 0。
- レビュー中の事故: レビュー担当が指定外の `-v` を 1 回実行し、既定の `mcp` が既存の broker に短時間登録された（プロセスは終了済み、設定の変更なし）。Issue #11 に報告する。

## 提出（2026-12-23）

- branch `feat/messenger-resume-b` を GitHub へ push した。子 PR は #15（base `feature/web-http-events-resume`、作成時の head `e1d68e3`、open、mergeable）。PR に CI の check は付いていない。
- この節の追記 commit は文書だけの変更で、コードと試験は `e1d68e3` と同じ。
- 残り: PR #15 のレビュー対応と、統合 branch への取り込み（AM-A 担当）。master への merge と正式 release はしていない。
- 再開手順: `wt-resume-b` で `git status` と `gh pr view 15 -R unagents/agent-messenger` を確認し、指摘があればこの branch に commit を足して push する。
- Issue #11 へ「Sam宛・AM-B」の完了報告を投稿した（終了条件 1〜3 の照合、未検証の一覧、レビュー中の指定外の `-v` 実行の報告、上限 3 秒の判断依頼）。上の「残作業と再開手順」の 1〜3 は済み。Issue の checkbox と close は Sam の判断に任せ、触れていない。

## 追加実測: Linux と TTY（2026-12-23、head `1f76e0b` が対象）

上の「未実施・未検証」のうち Linux と TTY の 2 項目は、この節が最新。他の項目は未検証のまま。

- 環境: 使い捨ての Docker container（`node:24-bookworm`、Linux aarch64、node v24.24.0、root で実行）。`git archive` の写しを container 内で git repo にして使った。常設 broker には接続していない。
- HEAD: `npm ci`、`npm run build`、`npm run typecheck` は exit 0。`CI=1 npm test` と `env -u CI npm test` はどちらも exit 1 で、件数は 225 / 47 / 512 成功・1 失敗（513 中）/ 119 / 78 / 44。失敗は `packages/client/test/web-events.test.ts` の「a 410 removal that could not be written comes back after a restart and ends again on the next 410」の 1 件だけ（496 行の断言）。この担当が追加した試験（`git-root`、`web-git-hang`、`ci-stdout`）に失敗は無い。
- 同じ試験ファイルを基点 `2f12789` でも実行した: 基点も HEAD も root で 2 回ずつ、同じ 1 件が失敗（29 成功 / 1 失敗）。この担当の変更より前からある失敗で、macOS arm64 では出ていない。原因は未特定。`web-events.test.ts` はこの担当の変更ファイルではないので直していない。
- container 内の一般ユーザー（node）での実行は exit 1 で試験結果の行を得られず、root 以外で通るかは未確定。
- Linux で `CI=1` と未設定の `--version` の stdout はどちらも `0.13.1` と改行の 7 byte。
- TTY（macOS、`script` の疑似端末）: `--help` は `CI=1` と未設定のどちらも色付き（ANSI あり）で、`[log] ` は付かない。
- 未検証のまま: Linux x64、Linux の一般ユーザーでの実行、native（Perry）client、実物の git が止まる環境、`agent-messenger web --version`。
- 再実測: `git archive HEAD | docker run -i --rm node:24-bookworm bash -c '...'` で写しを展開し、`npm ci && npm run build && npm run typecheck`、`CI=1 npm test`、`env -u CI npm test`。

## Sam の回答と終了時の状態（2026-12-23、旧。最新は末尾の節）

- Issue #11 の Sam の回答（完了報告の後、追加実測の報告の前に投稿）: 3 秒上限と git root null での通信継続、CI stdout の修正と試験、独立レビューの報告を確認。Linux / native は #6 の統合受入で検証する。指定外の短時間の broker 登録は終了済みの報告として確認、再試行しない。PR #15 は AM-A（統合担当）へ引継ぎ、他レーン待ちで再実装しない。
- これにより AM-B の実装作業は終了。上限 3 秒は変更しない。
- 回答待ち: Linux container で基点 `2f12789` でも落ちる `packages/client/test/web-events.test.ts` の 1 件の担当割り当て（Issue #11 の追加実測の報告で Sam に依頼済み、回答は未着）。AM-B は直していない。
- 終了時の状態: PR #15 は open、MERGEABLE、merge state CLEAN、レビュー 0 件。Issue #11 は open で、checkbox と close には触れていない。統合 branch `feature/web-http-events-resume` は基点のまま。
- 再開するのは、Issue #11 か PR #15 に AM-B 宛の指示や指摘が入ったときだけ。手順は上の「提出」節のとおり。

## AM-A（Issue #9）への引継ぎ（2026-12-23、旧。最新は末尾の節）

- #11 の成果、PR #15、独立レビューの記録を、統合担当 AM-A（Issue #9 のタスク 4.1）へ引き継ぐ。AM-B は再実装しない。
- 引き継ぐもの: branch `feat/messenger-resume-b`（remote に push 済み）、PR #15（base `feature/web-http-events-resume`、open）、この文書（独立レビューは上の「独立レビュー」節）。この節を含む commit が最終で、その SHA は Issue #9 と Issue #11 のコメントに記録する。
- コードと試験は `e1d68e3` から変えていない。以後の commit はこの文書だけ。
- 検証済み: macOS arm64 で `npm run build`、`npm run typecheck`、`CI=1 npm test`、`env -u CI npm test` がすべて exit 0（失敗 0）。
- Linux: Docker container（aarch64、root）の実測だけ。build と typecheck は exit 0、`npm test` は `packages/client/test/web-events.test.ts` の 1 件が基点 `2f12789` でも HEAD でも失敗する（原因は未特定、担当の割り当ては Sam の回答待ち）。Linux x64 と一般ユーザーでの実行は未検証。
- native（Perry）client、実物の git が止まる環境、`agent-messenger web --version` は未検証。Linux / native は #6 の統合受入で検証する（Sam の回答）。
- 片付け: この commit の push と remote との一致を確認した後、専用 worktree `wt-resume-b` だけを `git worktree remove` で外す。branch と PR は残す。結果は Issue #11 のコメントに記録する。
- Issue #11 は統合受入まで open のまま。
- 再開手順: `git worktree add wt-resume-b feat/messenger-resume-b`（local に無ければ remote の同名 branch を fetch）、`npm ci && npm run build`、その後は上の「提出」節のとおり。

## 片付けの結果と最終状態（2026-12-23、この節が最新）

上の各節は経緯の記録。状態はこの節が最新。

- 専用 worktree `wt-resume-b` は、local と remote の SHA の一致、未 commit なし、stash 0 件を確認した後、`git worktree remove`（force なし）で削除した（上の節の「片付け」は予定の記述で、これが結果）。他の worktree には触れていない。
- この節の追記のために worktree を一時的に作り直し、文書だけを commit・push して再び削除する。コードと試験は `e1d68e3` から変えていない。
- branch `feat/messenger-resume-b`（local と remote）と PR #15 は残している。最終 SHA はこの節を含む commit で、Issue #9 と Issue #11 の最後の AM-B のコメントに記録する（上の節が指す `883a5e1` より後）。
- PR #15: open、MERGEABLE、merge state CLEAN、レビュー 0 件、CI の check なし（`883a5e1` の時点の読み取り）。
- AM-A（Issue #9）への引継ぎは Issue #9 のコメントで通知済み。Issue #11 と #9 は open のままで、checkbox と close には触れていない。
- 回答待ち: Linux container で基点 `2f12789` でも落ちる `packages/client/test/web-events.test.ts` の 1 件の担当割り当て（Sam 宛、未着）。
- 未検証: Linux x64、Linux の一般ユーザーでの実行、native（Perry）client、実物の git が止まる環境、`agent-messenger web --version`。
- 再開手順: `git worktree add wt-resume-b feat/messenger-resume-b`、`npm ci && npm run build`、その後は「提出」節のとおり。
