# web relay（HTTP MCP の隔離環境）

`agent-messenger web`（Streamable HTTP の MCP）を、既存の broker・relay に触れずに loopback だけで立てて検査する手順。スクリプトは `scripts/web-relay/`。

## 前提

- node 20 以上、`npm`、`curl`、`lsof`、`perl`、`tar`（macOS / Linux の標準）。
- repo で `npm ci && npm run build` 済み。
- 作業 dir は必ず `RELAY_DIR` で指定する（既定値は無い。repo 内の `.scratch/<名前>/` など git 管理外の場所を勧める。state・token・log・pid・npm cache・インストール先は全てこの下）。
- port は環境変数で替えられる。既定は broker 17910 / web 17911 / registry 17921（`RELAY_BROKER_PORT` `RELAY_WEB_PORT` `RELAY_REGISTRY_PORT`）。79xx は常設の環境が使うので拒否する。
- bind は 127.0.0.1 のみ。HTTPS 終端は別途、合意済みの経路で前段に置く（この repo のスクリプトは公開を行わない）。
- 外向きの通信が 1 種類ある。疑似 registry（`registry.mjs`）は `@unagents/*` 以外のパッケージの取得を公開の npm registry へ中継する（読み取りだけ）。それ以外の通信は loopback だけ。
- 許可ホスト（`AGENT_MESSENGER_WEB_ALLOWED_HOSTS`）は、前段を置く場合だけ `RELAY_ALLOWED_HOSTS` で渡す。未指定なら設定しない。

## 手順

```bash
export RELAY_DIR=$PWD/.scratch/relay      # 必須
S=scripts/web-relay
bash $S/pack.sh                            # protocol・broker・client・cli を npm pack → $RELAY_DIR/tgz/、版を versions.env へ
bash $S/relay.sh start                     # registry → broker → web → 試験 peer（channel 確認まで待つ）
bash $S/relay.sh status
node $S/verify.mjs                         # 項番 (1)〜(9)
bash $S/rotate-web-token.sh                # token 入れ替え = 旧 token の失効（web だけ再起動）
node $S/verify.mjs --rotated               # (10) 旧 token 401、新 token で (3)〜(9)
bash $S/relay.sh stop
```

`pack.sh` は引数でも作業 dir を受ける（`pack.sh <作業 dir>`）。core・nuxt は client / cli に取り込まれるので pack しない。

## 接続

- URL: `http://127.0.0.1:<web port>/mcp`（既定 17911）
- 認証: `Authorization: Bearer <token>`。token は `$RELAY_DIR/web-token`（0600）にあり、標準出力・log・コマンド引数には出さない。起動する子プロセスの環境変数には載るので、同じ user のプロセスからは読める。
- 起動時に `AGENT_MESSENGER_*` と `CLAUDE_CODE_MESSAGING_*` を全て unset し、`AGENT_MESSENGER_DISCOVERY=off`、config・client state は作業 dir 内の存在しない file へ向ける。これで常設の broker（LAN 上）に接続しない。PATH は node の dir とシステムの dir だけにする。

## 検査

| 項番 | 内容 |
|---|---|
| 1 | token なしの POST /mcp が 401 |
| 2 | 誤った token が 401 |
| 3 | initialize で Mcp-Session-Id |
| 4 | tools/list に list_peers・send_message・check_messages |
| 5 | list_peers に試験 peer、隔離 broker の peer 数が 2（web + 試験 peer）|
| 6 | send_message |
| 7 | check_messages で nonce 付き echo を取得 |
| 8 | DELETE /mcp で session 終了 |
| 9 | 終了後の session id が拒否（404）|
| 10 | `--rotated`: 旧 token 401、新 token で 3〜9 |

全 PASS で exit 0、FAIL があれば 1。出力は token を `<token>` に伏せる。

試験 peer（`testpeer.mjs`）は、未読の束ごとに echo を 1 通、束の先頭の件の送信元 ID へ返す。名前に依らないので、HTTP 側の peer が `set_name` で改名した後も返信は届く。`RELAY_REPLY_TO=<名前>` を渡して起動したときだけ、その固定の名前へ返す（下の中継 peer の試験で使う）。送信元 ID を読めない束には返信せず、log に `SKIPPED` を出す。

## token の入れ替え（失効）

`rotate-web-token.sh` は web を止め、`web-token` を `web-token.revoked-<時刻>` に退避し、新 token を作って web だけ再起動する。broker・registry・試験 peer は動いたまま。旧 token は直ちに 401 になる。

## イベント（登録 → 購読 → 着信 → 本文取得 → 購読解除）

web の callback は既定で https・公的アドレスだけ。loopback の fixture に届けるには、web を `RELAY_ALLOW_PRIVATE_CALLBACKS=1`（web の `AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS=1`。loopback bind のときだけ有効。開発・試験専用）で起こす。

```bash
RELAY_ALLOW_PRIVATE_CALLBACKS=1 bash $S/relay.sh start     # 既に起動済みなら stop-web のあと start-web
node $S/events-fixture.mjs                                 # fixture の port: RELAY_FIXTURE_PORT（既定 17931）
```

流れ: events/list → events/subscribe（fixture が署名つき verification に challenge で応答）→ 試験 peer へ送って着信 1 件 → webhook の受信と署名（HMAC-SHA256）・timestamp・eventId の検証 → check_messages で本文取得（event に本文は入らない）→ events/unsubscribe → 解除後は届かないこと。口が無い・拒否された場合は「未実測」と理由を出して exit 3（成功扱いにしない）。

## 中継 peer（試験用。隔離 broker 2 個の間）

`bridge.mjs` は隔離 broker 2 個（A・B）に stdio の peer を 1 個ずつ持ち、A では許可した送信元 1 件（既定は A の web）、B では `BRIDGE_B_PEER` 1 件の本文だけを、反対側の同じ固定宛先へそのまま転送する。

- 宛先は固定で、本文から宛先を決めない。`send_message` に相関用の欄は無いので、相関 ID は本文に入れて運ぶ（本文は書き換えない）。
- 受信の束は件数と各件の見出し行で検査し、合わなければ束ごと捨てる（本文に偽の見出しを入れる注入を通さない）。このため、空行で挟んだ `---` を本文に含む通信は転送されない。
- 許可する相手の id は起動時に `list_peers` で 1 件へ固定し、以後は id で照合・送信する。名前が 0 件または複数件のとき、`BRIDGE_A_PEER_ID` / `BRIDGE_B_PEER_ID` で指定した id の peer が無い・名前が合わないときは、`bridge: ready` を出さずに終了 code 1 で終わる。同名の peer が複数ある broker では id を必ず指定する。
- 転送は at-most-once。受信は取得と同時に既読になるので、送信に失敗した 1 件は失われる（送り直さない。`lost 1` と件数だけ log に出す）。
- peer の一覧は中継しない。log は件数と文字数だけで、本文・token は出さない。
- `relay.sh stop` は中継 peer を止めない。起動時に pid を控え、その pid へ TERM を送って止める（下の例）。
- `side.sh <cmd...>` は、`env.sh` の隔離環境のまま任意のコマンドを 1 個の隔離 broker 向けに起動する。

```bash
A=$PWD/.scratch/relay-a; B=$PWD/.scratch/relay-b
BE="RELAY_BROKER_PORT=18910 RELAY_WEB_PORT=18911 RELAY_REGISTRY_PORT=18921"
RELAY_DIR=$A bash $S/pack.sh && env $BE RELAY_DIR=$B bash $S/pack.sh
RELAY_DIR=$A RELAY_REPLY_TO=relay-bridge bash $S/relay.sh start          # 試験 peer の返信先を中継 peer にする
env $BE RELAY_DIR=$B RELAY_REPLY_TO=relay-bridge bash $S/relay.sh start
RELAY_DIR=$A BRIDGE_B_DIR=$B BRIDGE_B_BROKER_PORT=18910 BRIDGE_B_WEB_PORT=18911 BRIDGE_B_REGISTRY_PORT=18921 \
  BRIDGE_B_PEER=relay-test-peer node $S/bridge.mjs > $A/logs/bridge.log 2>&1 &    # log に `bridge: ready` が出るまで待つ
echo $! > $A/bridge.pid
RELAY_DIR=$A BRIDGE_B_DIR=$B BRIDGE_B_BROKER_PORT=18910 BRIDGE_LOG=$A/logs/bridge.log node $S/bridge-verify.mjs   # 項番 B1〜B11
```

`bridge-verify.mjs` の項番: B1 initialize、B2 両 broker の peer 数が 3、B3 list_peers に中継 peer、B4〜B6 相関 ID つきの往復（B の試験 peer の束は 1 件だけ増える）、B7〜B8 許可していない送信元の本文を捨て、どちらの側にも届かない、B9 2 回目の往復に前の ID が混ざらない、B10 log に本文が出ない、B11 session 終了。

この中継 peer は隔離 broker 同士の試験用。常設の broker につなぐ使い方は、この repo のスクリプトでは行わない（承認が要る）。

## 後片付け

```bash
kill "$(cat $A/bridge.pid)"  # 中継 peer を起こした場合だけ。先に止める
bash $S/relay.sh stop      # 各 process を process group ごと止める（A・B それぞれの RELAY_DIR と port で実行）
bash $S/relay.sh status    # listeners が 0 であること
```

作業 dir は不要になったら手で削除する（token が残るため、使い終えたら消す）。

## 既存環境に触れないための注意

- 既存の broker・relay の port（79xx）は使わない・止めない・再起動しない。
- 実行の前後に、既存の health と listen pid が変わっていないことを確かめる。
- 実 URL・実ホスト名・IP・token をこの手順書や log に書かない。
