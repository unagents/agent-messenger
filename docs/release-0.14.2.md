# リリース 0.14.2（broker・protocol・core・nuxt を 2026-12-12 に publish）

0.14.2 は broker の直し（名前の受け継ぎ・残した message・mesh）と、未読の知らせの文の直し。出す物: broker・protocol・core・nuxt の 0.14.2（2026-12-12 に publish）。client（stdio）・native・cli は出さない（client の知らせの文の届け方は利用者に確かめ中）。master への取り込み・tag はまだしていない。

## 公開の承認

- 2026-12-12、利用者の返事「A」。内容: 未読が消える件を直す（停止・再起動の後に同じ名前で登録し直すと、それまでの未読が届く。知らせの文も毎回変える）。broker の新しい版を出し、202 の broker も入れ替える。

## 公開した tarball

- 作った commit: 0f0a15c（a005fd9 は cli の test だけの直しで、tarball に影響しない）。
- protocol: shasum 8da269349056104f26f5b0e2586269dc112d23a6（file 4）
- broker: shasum 476a32202e8de8c67c8a1d1ef8685eb76a9dfac1（file 8）
- core: shasum f3562b0c7d4e5e7a0fc0bef1f4bd8c95efd2c441（file 19）
- nuxt: shasum d9979e100fcca69eab719970959bc0bc9f7b5cda（file 21）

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

- `AGENT_MESSENGER_HELD_TTL_MS`: 残す期間（既定 43200000 = 12 時間）。
- `AGENT_MESSENGER_HELD_MAX_PER_NAME`: 1 名前あたりの件数の上限（既定 200）。
- `AGENT_MESSENGER_HELD_MAX_BYTES_PER_NAME`: 1 名前あたりの本文の合計の上限（既定 1 MiB）。
- `AGENT_MESSENGER_HELD_MAX_TOTAL`: 全体の件数の上限（既定 1000）。

## 既知の事（0.14.x の候補）

- (a) 古い client（0.12.3・0.13.1）は名前の衝突の答え（200 で `ok:false`、`NAME_PENDING`・`NAME_TAKEN`）を読めず、「Registered as peer undefined」のまま道具が使えない。ただし前の持ち主が死んでいれば、起こし直しの直後に名前を受け継ぐ（`fix/fast-takeover`。別の実測で、kill の 2 秒後の起こし直しが 0.13 秒・0.23 秒で使えた）。死んだとみなす条件: 直接の持ち主で、`/events` の stream が開いておらず、最後の要求（register・heartbeat・poll・stream）から 1.5 秒（`FAST_TAKEOVER_MS`）を超える。生きている持ち主の名前は今どおり `NAME_PENDING`・`NAME_TAKEN`。同じ名前が生きている間の 2 つ目は、古い client では今どおり「Registered as peer undefined」のまま。
- (a2) 生きた持ち主が 1.5 秒を超えて黙っていた時（poll の止まり、stream の 1.5 秒を超える切断）は、持ち主が死んだ物とみなされ、同じ名前の後から来た物に名前を取られる。
- (b) mesh をまたいで渡し直す時だけ、受け側の broker が message の id を振り直す（送り手の id・送った時刻・本文は保つ）。同じ broker の中の渡し直しでは id は変わらない。
- (c) 形103 の直しで、外れた複製は最長 10 秒（同期の間隔込みで 10〜15 秒）一覧に残り、その間の送信は受け付けられる（名前が在れば後で held になる）。`peer_down`(timeout) もその分遅れる。
- (d) 同じ名前の古い複製が残っている間に新しい直接の peer が作られると、後でその複製が消えた時の message は held に入り、同じ名前の peer が居ても次の登録し直しまで渡らない（期限で消える）。
- (e) bun の e2e の script（branch `feature/e2e-matrix` の `scripts/e2e-mcp.mjs`）は、新しい知らせの文に合わせて直した。
- (f) 0.13 以降の client が `/events` の stream を張り直している最中（再接続の待ちは最大 10 秒）に、同じ名前で 2 つ目が来ると、生きていても名前を受け継がれる（`handlers.ts` の `isGoneFast`。受け継ぎで id と message は保たれる）。
- (g) `movePeer`（set_name の受け継ぎ）と mesh の id の移りで、`lastReq`・`streamOpen` の古い id の entry が消えずに残る（broker の再起動まで。数は peer の入れ替わりの回数だけ）。
- (h) client の test `resolve.test.ts > config file brokers list is used when no env` が 1 度だけ落ちた（再実行で通る）。

## 確かめ（2026-12-12、`release/0.14.2`）

- `npm ci`・`npm run build`・`npm run typecheck`: 通った。
- test: protocol 44、core 104、client 429、broker 208、nuxt 78。全て通った。
- `node scripts/e2e-mcp.mjs --no-native`: 97 passed, 0 failed。golden（`packages/client/test/fixtures/stdio-surface.json`）は不変。
- `core-release-check.mjs`: 39 passed, 0 failed。`nuxt-release-check.mjs`: 30 passed, 0 failed。
- 別の host（R2）: test 2 回とも全て通過。e2e(node) 97/0、e2e(bun) 103/0、nuxt の e2e 14。古い client 0.12.3・0.13.1 で、受け手を kill して 80 秒後に同じ名前で起こし直すと、未確認だった message が送り手の id・送った時刻・本文を変えずに届いた。
- 最後の独立 review（R3、別の host、0f0a15c）: 要修正 0。古い client 0.12.3・0.13.1 の実物で、kill の 2 秒後の起こし直しが約 0.3〜0.4 秒で使え、未確認の message が本文・送り手の id・時刻を変えずに 1 通ずつ届いた。生きている持ち主の名前は取られなかった（0.13.1 で 5 秒、0.12.3 の poll 中に 10 秒）。tarball の shasum は 4 つとも一致。
