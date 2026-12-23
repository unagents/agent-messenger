# 引継ぎ: AM-C（Issue #10）broker mesh の間欠失敗の基点比較と対策

旧 PR #4 は closed・未 merge。この文書は再開後の AM-C の作業記録で、旧経緯は同じ dir の `task.md`（編集しない）にある。実 URL・実ホスト名・token はここに書かない。

## 2026-12-23 追記 3（最新。独立レビューの結果）

- 独立レビュー: 3 回目の委譲で報告を得た。実装者とは別の担当（サブエージェント）が、PR #16 の `packages/broker/src` の差分と実装者の説明を読んで評価したもの。レビュー担当は周辺 code の読取りと試験の実行をしていない（差分の読取りだけ）。
- 総合判定: 「merge 可」。merge 前に必須の修正は無い、という判定。
- 指摘と、その後の扱い:

| 重大度 | 指摘 | 扱い |
|--|--|--|
| 中（条件付き） | 古いとして捨てた要求・応答の `moved`・`taken_at` が一度きりの取出しなら takeover が欠ける。全量を毎回載せるなら実害なし | 実装者が code を読んで確認: `meshTakeovers()` は `state.moves` の複写と `state.takenAt` の全量を毎回載せ、消すのは保持期間による刈込み（`pruneTakeovers`）だけ。送信で消費しない。捨てた一覧より新しい一覧に同じ情報が載る。試験での確認はしていない（読取りだけ） |
| 軽微 | 有限の巨大な `n` を一度記録すると、同じ `boot` の通常の `n` が適用されない。正当な送り手の加算では起きない | 未対応（追記 2 の限界 3 と同じ）。要求の `from` と mesh の MAC の id が結び付いているかは未確認 |
| 軽微 | 回帰試験 5 件のうち 4 件は、修正を外すと `meshSnap` が無い TypeError で落ちる。判定を緩めた回帰は 1 件でしか検知できない | 未対応（追記 2 の限界 5 と同じ） |
| 軽微 | `snap` が `packages/protocol` の型に無く cast で読む。旧 broker が余分な field を拒否するかは未確認 | 未対応（残件 2） |

- レビュー担当の提案: 仕様書へ「任意の `snap`、未知なら無視、同じ `boot` で小さい `n` の一覧は peers・protocols・moved を適用しない、`boot` 違いと `snap` なしは到着順」の 4 点を書く。未実施（Issue の変更範囲が broker mesh の実装と試験のため、Sam の判断待ちとして Issue #10 へ書く）。
- レビュー担当が未確認とした点: `meshApplyPeers` が例外で途中まで書き込むか、適用側の `originSeen` との前後関係。どちらも追加の確認はしていない。
- この追記の commit の後に、Issue #10 へ終了報告（Sam 宛・AM-C）を投稿する。この文書を書いた時点では未投稿。

## 2026-12-23 追記 2（追記 3 より前の状態。PR #16 作成後の、実装者自身による検査）

- PR: #16（`feat/messenger-resume-c` → `feature/web-http-events-resume`、作成時の head `fc6fc44e04370c00666cefd52ae3196090cc34e0`、OPEN、mergeable）。この追記の commit で head は進む。
- 独立レビュー: 別担当への委譲を 2 回試み、2 回とも報告本文なしで終わった。独立した第三者のレビューは未実施のまま。以下は実装者（AM-C）自身が同じ観点を再現試験と読取りで検査した結果で、独立レビューの代わりにはならない。
- 再現試験は git 管理外の `amc-c-runs/review/zz-review.test.ts`（5 件、実行時だけ `packages/broker/test/` へ複写して削除済み）。

| 観点 | 結果 | 確かめた方法 |
|--|--|--|
| `snap` の比較 | 同じ `boot` で `n` が小さい一覧だけ適用しない。等しい・大きい `n`、`boot` 違い、`snap` なし・null・文字列・空の `boot`・NaN・Infinity・文字列の `n` は適用する。どの場合も例外なし | 再現試験 14 通り |
| 要求と応答の計数 | 同じ計数から取る（要求 n=1、次の応答 n=2、`boot` 同一）。新しい応答の後に届いた古い要求は、消えた peer を戻さない | 再現試験 |
| 古い一覧を捨てた後 | origin の生存時刻は更新、replica は残る、応答は現在の一覧を返す。その後 origin が peer を落とした新しい一覧は従来どおり replica を消す | 再現試験 |
| 永続化 | `snap` の記録は memory だけ（`state.ts` に `snap`・`boot` の記述なし） | 読取り |
| mesh の MAC | `meshMac(token, nonce, id, port)` で、要求 body を入力にしていない | 読取り |
| 既存試験の無変更 | `git diff 2f12789 fc6fc44 --stat -- packages` は `handlers.ts`・`mesh.ts`・新規 `mesh-order.test.ts` の 3 file だけ | 実行 |
| 再実行 | `mesh.test.ts` + `mesh-order.test.ts` 3 回中 3 回合格（20 件）、broker 全体 1 回合格（230 件）、root `npm run typecheck` rc=0 | 実行 |

検査で分かった、対策の限界（いずれも未対応）:

1. 再起動した origin の、前の起動の一覧が新しい起動の一覧より後に届くと、`boot` が違うので適用される（前の起動の peer が一時的に戻る）。次に届いた新しい一覧で消えることは再現試験で確認した。修正前と同じ挙動で、今回の対策の対象外。
2. 受け側の記録 `meshSnapSeen` は origin の id ごとに 1 件で、消す処理は無い（50 origin で 50 件）。
3. origin が有限の巨大な `n` を送ると、同じ `boot` の間はそれより小さい `n` の一覧が適用されない（`n=1e308` の後の `n=7` は不適用）。その origin の再起動で解ける。
4. 古いとして捨てた要求・応答に載っていた `moved`・`taken_at`・`protocols` も適用しない（messages の受理は行う）。これで takeover の伝播が遅れる経路があるかは試験していない。
5. `mesh-order.test.ts` は修正を外すと 5 件とも失敗するが、うち 4 件は `meshSnap` が無いことによる TypeError で落ちる（順序の expect まで進まない）。順序の不具合そのものの再現は、修正前の反復実測（下の表）と到着順を固定した scene 2-ii の確認による。
6. 旧 broker（`snap` を知らない）との混在は、新 broker 同士の実 HTTP の試験（`mesh.test.ts`）が通ることしか確かめていない。旧 broker 側が余分な field を拒否しないことは未確認。

## 2026-12-23 21:45 JST 頃（追記 2 より前の状態。PR 作成直前）

### branch / worktree

- 固定候補: `2f12789e6687cd05399e2caadef7c2b17b911395`。master 側の基点: `6da675d5f53ddfedfdd450aac5dbb639f867eb6d`。基点→候補で `packages/broker`・`packages/protocol` の差分は 0 file。
- 作業 branch: `feat/messenger-resume-c`（worktree `wt-resume-c`）。PR 先は `feature/web-http-events-resume`（統合担当は AM-A のみ）。
- 比較用: `wt-resume-c-base`（基点の detached worktree。無変更に戻してある）。
- 実測の生ログ・観測 fixture は git 管理外の `amc-c-runs/`（worktree の親 dir）にある。commit していない。

### 環境

macOS arm64、12 core、node v24.16.0、npm 11.13.0、vitest 5.0.2。loopback と一時 dir だけを使い、常設 broker には触れていない。計測中、別担当の worktree の vitest が同じ機械で動いていた（load average は下表）。

### 1. 基点と候補の比較（修正前、同一環境・交互実行）

| 条件 | worktree | 回数 | 合格 | 失敗 | 失敗形 | 所要秒 中央値/最大 | load1 の範囲 |
|--|--|--|--|--|--|--|--|
| `mesh.test.ts` 単独 | 基点 | 12 | 11 | 1 | `mesh.test.ts:425`（scene 2-ii） | 6.04 / 7.16 | 4.77-27.71 |
| `mesh.test.ts` 単独 | 候補 | 12 | 12 | 0 | なし | 5.94 / 6.84 | 4.62-27.97 |
| broker package 全体 | 基点 | 10 | 10 | 0 | なし | 7.19 / 7.23 | 7.35-21.73 |
| broker package 全体 | 候補 | 10 | 10 | 0 | なし | 7.20 / 7.48 | 7.00-20.39 |
| CPU 負荷（`yes` 12 本）下の単独 | 基点 | 10 | 9 | 1 | `mesh.test.ts:404`（scene 1、peer_down reason=timeout 1 件） | 6.45 / 6.75 | 25.52-54.02 |
| CPU 負荷下の単独 | 候補 | 10 | 10 | 0 | なし | 6.37 / 6.79 | 25.36-54.10 |

scene だけを 1 file 内で反復する観測試験（毎回 broker を新規起動、合否は元の試験の expect と同じ）:

| 回 | scene | 基点 失敗/反復 | 候補 失敗/反復 |
|--|--|--|--|
| 1 回目 | scene 1 | 1/150 | 1/150 |
| 1 回目 | scene 2-ii | 0/150 | 0/150 |
| 2 回目 | scene 1 | 1/500 | 3/500 |
| 3 回目 | scene 1 | 0/500 | 1/500 |
| 合計 | scene 1 | 2/1150 | 5/1150 |

- 旧 PR #4 で報告された 392 行（`/watch` が ok:false）は再現していない（全体 20 回、観測 fixture 20 回で 0 回。2 peer が見えた後に `/watch` が ok:false になった回も 0）。
- 判断: 失敗は基点（master）にもあり、候補で新しく入ったものではない。broker・protocol の code は基点と候補で同一で、反復での失敗率（基点 2/1150、候補 5/1150）は件数が少なく、差があるとは言えない。候補で悪化した証拠は無い。

### 2. 原因（観測で確定した部分）

- `Mesh.syncWith` は round の開始時に自分の peer 一覧を載せた `/mesh/sync` 要求を組む。相手 broker が listen を始める前に出した connect は、多くは ECONNREFUSED になるが、成立することがあり、その一部は遅れる。観測した失敗回では、A が 0.77ms に組んだ空の一覧の要求が、B の listen 開始（1.34ms）より前に出て、91.8ms に B へ届いた。B はその前の 82.5ms に、自分の要求への A の応答から新しい一覧（peer あり）を適用済みだった。要求の処理自体は 0.1ms 未満。
- B は一覧を origin ごとに丸ごと置き換えるので、遅れて届いた古い空の一覧が新しい一覧を消し、replica を `timeout` で落とす。watch があれば peer_down が出る（404 行の失敗形）。replica が消えた後の `/register` は `NAME_PENDING` ではなく id を返す（425 行の失敗形。到着順を固定した試験で、修正なしではこの形になり、修正ありでは `NAME_PENDING` のままになることを確認）。
- 単体の計測（`net.connect` を listen の直前に出す。1000 回を 2 度）: 成功 50 回（うち 1 回 29.5ms）、成功 157 回（うち 2 回 30.5ms・31.2ms）。listen と同じ tick・listen 後は全て 5ms 未満で成功。
- 未確認: connect が遅れる OS 側の理由（SYN の再送などの推測はできるが測っていない）。fake timer・heartbeat・takeover の順序は、失敗の直接原因ではなかった（Date を進める前の段階で replica が消えている）。
- 緊急通信経路（web / HTTP / Events）とは無関係。既存の、試験より前からある順序の問題。

### 3. 対策（broker mesh の実装と試験だけ）

- `packages/broker/src/handlers.ts`: broker の 1 回の起動を表す `boot`（起動ごとの乱数）と、一覧を送るたびに 1 増える `n` を `snap` として、`/mesh/sync` の要求と応答の両方に載せる。受け側は origin ごとに適用済みの最新 `snap` を覚え、同じ `boot` で `n` が小さい一覧は適用しない（origin の生存だけ記録し、メッセージの受理と応答は従来どおり）。`boot` が違う（origin の再起動）・`snap` が無い（旧 broker）場合は従来どおり到着順で適用する。
- `packages/broker/src/mesh.ts`: 要求に `snap` を載せ、応答の一覧も同じ判定を通す。
- `packages/broker/test/mesh-order.test.ts`（新規、5 件）: 到着順を固定して、遅れた古い要求・古い応答が新しい一覧を消さないこと、新しい一覧は従来どおり丸ごと置き換えること、`snap` なしの一覧と再起動した origin の扱いを確かめる。
- 既存の試験は変更していない（sleep の追加・expect の削除なし）。`packages/protocol` の型と `docs/` の仕様書には `snap` を足していない（Issue の変更範囲が broker mesh の実装と試験のため。残件に記載）。

### 4. 修正後の検証

| 項目 | 結果 |
|--|--|
| scene 1 反復（観測試験） | 1200 回で失敗 0。この間に受けた一覧 30387 件のうち 3501 件が古いとして適用されなかった |
| scene 1・scene 2-ii 反復 | 各 300 回で失敗 0 |
| `mesh.test.ts` + `mesh-order.test.ts` 単独 | 12 回中 12 回合格（20 件） |
| broker package 全体 | 10 回中 9 回合格（230 件）。1 回は `mesh-held.test.ts` の `GetPortError`（下記） |
| root の `npm test`（1 回） | 全 package 合格: broker 230、messenger 38、client 507、core 113、nuxt 78、protocol 44 |
| root の `npm run typecheck` | rc=0 |

- `mesh-held.test.ts` の失敗: 固定 port 7931〜7934 を使う試験で、7931 を取れなかった。この file は基点と差分が無い。単独 12 回ずつでは、修正後候補 12/12 合格、未修正の基点 11/12（同じ `GetPortError` が 1 回）。計測中は別担当の worktree の vitest が動いていた。衝突相手は特定していない。今回の変更とは別の、既存の問題として残す。

### 未検証・残件

1. 独立レビューは 3 回目の委譲で実施済み（差分の読取りだけ、判定は「merge 可」。上の追記 3）。レビュー担当による試験の実行は無い。
2. `snap` を `packages/protocol` の `MeshSyncRequest` / `MeshSyncResponse` と仕様書へ載せるかどうかは未決定（今は broker 内の型で扱う。旧 broker は余分な field を無視する前提だが、旧 broker との混在は実機では試していない）。
3. `mesh-held.test.ts` の固定 port は、同じ機械で試験を並走させると落ちうる。未対応。
4. connect が遅れる OS 側の理由は未確認。
5. node v26 での再実測はしていない（旧 PR #4 の報告は別環境の node v26）。
6. 旧 PR #4 の 392 行の失敗形は再現しておらず、今回の対策で消えるかどうかは確認できていない。

### 再開手順

1. `cd wt-resume-c && npm ci && npm run build`。
2. `cd packages/broker && npx vitest run test/mesh.test.ts test/mesh-order.test.ts`、続けて `npx vitest run`。
3. 反復の観測は `amc-c-runs/zz-r2-probe.test.ts` を `packages/broker/test/` へ一時的に複写し、`AMC_N=<回数> AMC_PROBE_OUT=<出力先>.json npx vitest run test/zz-r2-probe.test.ts`（終わったら削除する。commit しない）。
4. 質問・依頼は Issue #10 に「Sam 宛・AM-C」で書く。
