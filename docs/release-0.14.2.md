# リリース 0.14.2（broker・protocol・core・nuxt。client（stdio）は利用者に確かめ中）

0.14.2 は broker の直し（名前の受け継ぎ・残した message・mesh）と、未読の知らせの文の直し。出す物は決めていない: broker・protocol・core・nuxt。client（stdio）は利用者に確かめ中。npm への公開・tag はまだしていない。

## 版

- `packages/broker`・`packages/protocol`・`packages/core`・`packages/client`・`packages/nuxt`、native の `packages/client-linux-x64`・`packages/client-darwin-arm64` の `version` を 0.14.2。
- `packages/core/src/version.ts`・`packages/client/src/version.ts` の `VERSION` を 0.14.2。
- 依存: broker・core・client の `@unagents/messenger-protocol`、client・nuxt の `@unagents/messenger-core`、nuxt の devDependencies の broker を `"0.14.2"`。lock file を合わせた。
- cli の `version` は変えない（0.13.1）。ただし cli の dependencies の `@unagents/messenger-protocol` は workspace の protocol を指し続ける様に `"0.14.2"` にした（これが 0.13.1 のままだと lock が registry の protocol を取りに行く）。
- `scripts/nuxt-release-check.mjs`、`docs/core-release.md`・`docs/nuxt-release.md` の「0.14.1」を 0.14.2 に合わせた（公開済みの broker 0.13.1 に対する確かめの所は変えない）。

## 直した事

- 残した message（`feat/broker-held`）: 名前の在る peer が外れた時、未確認の pull / push の message を名前ごとに残し、同じ名前の登録（register・set_name・mesh の複製）に渡す。渡す時、message の id・送り手の id（from_id）・送った時刻・本文は変えない（変わるのは `to_id`・`delivered` だけ）。ping と peer_down は残さない。
- 名前の受け継ぎ（feature/name-fixes の取り込み、形82〜89・97）と、heartbeat・`/events` が登録した pid を送る直し（instanceId の messenger）。
- mesh 3 台（`test/mesh3`）: 形103。`meshApplyPeers` で、元の broker が外した複製を、他の生きている broker が同期するまで最長 10 秒待ってから消す（`MESH_DROP_GRACE_MS`）。3 台の mesh の test を足した。
- 未読の知らせの文（`feat/notice-text`）: 「未読 N 件（最新 #id・送り手・通知 seq）。check_messages で読む」。続けて届いた知らせごとに文が変わる。meta に `latest_id`・`seq` を足した。
- 調べた疑い（残した message の送り手の id が、送った時と違った）: broker に message の `from_id`・`from_name`・`sent_at`・`text`・`id` を書き換える所は無かった（`movePeer` が変えるのは `to_id`・`delivered`、`deliverHeld` も同じ）。送り手が再登録・受け継ぎで id を変えても、既に宛てた message の `from_id` は送った時のまま。再現の test `held.test.ts`「the sender re-registering … does not change id, from_id, sent_at, text」を足した（通る）。別の host で見えた違いは、broker の書き換えでは説明できない（送り手の現在の id と比べた等、見る側の事情の可能性）。なお fallback relay（`enqueue`）と mesh の転送は、受け側で message の `id` を振り直す（`from_id` は保つ。既存の動き）。

## 古い client との相性（別の host の実測）

- 古い client 0.12.3・0.13.1 は落ちず、残した message を受け取れる。
- 同じ名前の 2 つ目は「Registered as peer undefined」のまま道具が使えない。
- 持ち主を kill して 60 秒以内に同じ名前で起こすと、約 30 秒使えない（heartbeat の再登録で受け継ぐ）。
- 旧 broker では同じ名前が 2 つ並んで送れなくなっていた。

## 環境変数（broker、残した message）

- `AGENT_MESSENGER_HELD_TTL_MS`: 残す期間。
- `AGENT_MESSENGER_HELD_MAX_PER_NAME`: 1 名前あたりの件数の上限（既定 200）。
- `AGENT_MESSENGER_HELD_MAX_BYTES_PER_NAME`: 1 名前あたりの本文の合計の上限（既定 1 MiB）。
- `AGENT_MESSENGER_HELD_MAX_TOTAL`: 全体の件数の上限（既定 1000）。

## 確かめ（2026-12-12、`release/0.14.2`）

- `npm ci`・`npm run build`・`npm run typecheck`: 通った。
- test を 3 回続けた: protocol 44、core 103、client 429、broker 208、nuxt 78。3 回とも全て通った。
- `node scripts/e2e-mcp.mjs --no-native`: 97 passed, 0 failed。golden（`packages/client/test/fixtures/stdio-surface.json`）は不変。
- e2e（bun 1.4.5、feature/e2e-matrix の `e2e-mcp.mjs`）: 101 passed, 2 failed。落ちた 2 件は古い知らせの文を期待する物（kind=unread event、channel kind=unread）で、新しい文になった為。現在の `scripts/e2e-mcp.mjs` は新しい文に合わせてある。
- nuxt の e2e（bun を含む）: 14 passed。
- `core-release-check.mjs`: 39 passed, 0 failed。`nuxt-release-check.mjs`: 30 passed, 0 failed。
