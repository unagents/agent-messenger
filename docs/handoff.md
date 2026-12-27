# handoff

## 2026-12-27 Issue #31 [BR-E] fallback broker の再合流（完了・ローカルコミット済み）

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
