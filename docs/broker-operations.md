# broker の運用

## fallback broker と client の再解決（0.7.0〜）

- 解決順 4 番目の `127.0.0.1:7901`（client が自動起動するローカル broker）は fallback broker（`AGENT_MESSENGER_FALLBACK=1`）として起動する。`/health` と発見応答に `"fallback": true` が付く。常設 broker は付かない。
- fallback broker は `AGENT_MESSENGER_FALLBACK_INTERVAL_MS`（既定 10 秒）ごとに UDP 発見で他の broker を探す（`AGENT_MESSENGER_DISCOVERY=off` なら探さない）。自分自身と別の fallback は対象外。本来の broker が見つかると、未配信メッセージを `POST /relay-messages` で転送してから自己終了する。転送が失敗したら終了せず次の周期で再試行する。
- `/relay-messages` は宛先を peer の名前（+ホスト名）で指定する。受け側は登録済みの該当 peer にすぐ配信し、まだ登録されていなければ保留（state file の `pending`、TTL 1 時間）して、その名前の peer が登録または改名した時点で配信する。名前の無い peer 宛は届けられず破棄する。`/relay-messages` を知らない旧 broker（404）には `/send-message` で名前宛に送る（登録済みの peer にのみ届く）。
- client は broker に繋がらなくなると、同じ URL を猶予（`AGENT_MESSENGER_GRACE_MS`、既定 30 秒）の間再試行し、過ぎたら broker を再解決する（env → config → 発見 → ローカル fallback 起動。成功まで最大 5 秒間隔）。fallback が自己終了した後も同じで、猶予後に本来の broker へ戻って再登録する。heartbeat が拒否された場合は猶予なしで再解決し、再登録する。
- 既知の事（0.14.0〜、理屈の上だけ。手当てしない）: `set-name` で名前を受け継いだ直後、client が受け継ぐ前の古い id のまま `/events` に再接続すると、broker はその id を知らない（unknown peer）ので client の再解決・再登録が走り、受け継いだ id（takeover）が使われなくなり得る。
- 発見結果は fallback でない broker を優先して並べる。

## 常設 broker メッシュ（0.11.0〜）

常設 broker を複数台（例: 拠点ごとに 1 台）置く場合に相互同期し、どの broker に繋いだ peer からも `list_peers` で全ホストの peer が見えるようにする。

- 参加するのは `AGENT_MESSENGER_MESH=on` で起動した broker のみ。相手は設定ファイル無しで UDP 発見により見つける。fallback の broker（`AGENT_MESSENGER_FALLBACK=1` または `startBroker({ fallback: true })`）は `AGENT_MESSENGER_MESH` の値に依らず常に参加する（0.14.0〜）。
- 同期は `POST /mesh/sync`（全 mesh broker が相互に送る）。自分に直接登録された peer を送り、相手の peer を受け取る。相手の peer 宛の未配信メッセージも一緒に転送し、相手が受理してから手元で破棄する。
- 片側が停止中でも、もう一方は送受信を続ける。停止側の peer 宛メッセージは手元に積まれ、復帰後の次の同期で届く。複製 peer は元 broker の同期が途絶えて `AGENT_MESSENGER_MESH_PEER_TTL_MS` 経つと消える。
- 相手の見つけ方: mesh broker は起動時に 1 回 probe し、以後 `AGENT_MESSENGER_MESH_ANNOUNCE_MS` ごとに UDP で自分を告知（announce）する。受けた broker は **同じ token の broker だけ**を相手にする。token は UDP に流さず、token を鍵にした HMAC で照合する。token が違う broker は相手にならない（broker ログに `token mismatch` を 1 回出す）。
- 相手の失効: announce が途絶えて告知間隔の 3 倍 + 5 秒を過ぎ、かつ直近の同期も失敗している相手を一覧から外す。UDP だけが落ちて同期が通っている間は残る。複製した peer の寿命（`AGENT_MESSENGER_MESH_PEER_TTL_MS`）とは別の時計。
- 自分自身は id で除外する。mesh broker ごとに `AGENT_MESSENGER_BROKER_ID` を別の値にする。
- 発見を使うので `AGENT_MESSENGER_MESH=on` では `AGENT_MESSENGER_DISCOVERY=off` にしない（相手を見つけられない。起動時に警告を出す）。UDP broadcast が届かない LAN は `AGENT_MESSENGER_DISCOVERY_TARGETS` で相手の発見ポートを明示する。
- 旧 broker の `config.json` の `brokers` を相手一覧として読む動作は廃止した（broker 側のみ。client の保存した接続先としては 0.12.0 まで読む）。
- クライアントの変更は不要。旧 client（0.6.3）はそのまま使える（`list_peers` は従来の peer 形式を返す）。
- 全 broker で `AGENT_MESSENGER_TOKEN` を同じ値にする（相手の照合と同期の認証に使う）。
- **混在注意**: メッシュ broker は同時に 0.11.0 以上へ上げる。0.11 の mesh broker は 0.10 の broker を発見で相手にしない（0.10 の応答に mesh の印が無いため）。0.10 側が config で 0.11 を指していれば 0.10 → 0.11 の同期だけ成立し、peer は両側に見えるが、0.11 から 0.10 側 peer 宛のメッセージは 0.10 を 0.11 に更新して次の同期が通るまで 0.11 側に保留される。
- 有効化は常設 broker の起動環境に `AGENT_MESSENGER_MESH=on` を足す（systemd なら `deploy/agent-messenger-broker.service` の該当行のコメントを外す）。
- 封筒（envelope。0.14.0〜）は mesh の同期と fallback の relay でもそのまま運ぶ。受け口（`/mesh/sync`・`/relay-messages`）で通らない封筒は封筒だけを落とし、message は積み、broker ログに warn を出す。
- 既知の制限: `/send-message` は push の封筒と 51 文字以上の push を断るが、mesh と relay の受け口ではどちらも断らない（送り元の broker で確かめ済みの前提）。
- 既知の制限: 名前を受け継いだ（0.14.0〜。`NAME_PENDING` の後の再試行で前の持ち主の複製 peer を引き取った）後も、元の broker には同じ id・同じ名前の直の登録が残る（元の broker の heartbeat 切れで消えるまで。手当てしない）。
- 名前の早い受け継ぎ（0.14.2〜）: 同じ名前の直接の持ち主が全て死んだとみなせる時は、`NAME_PENDING` を挟まず、登録の要求でその場で名前を受け継ぐ。死んだとみなす条件は、直接の持ち主（mesh の複製でない）で、`/events` の stream が開いておらず、最後の要求（register・heartbeat・poll・stream の開閉）から 1.5 秒（`FAST_TAKEOVER_MS`）を超える事。生きている持ち主の名前は今どおり `NAME_PENDING`・`NAME_TAKEN`。既知の事: 生きた持ち主が 1.5 秒を超えて黙った時（poll の止まり、stream の 1.5 秒を超える切断）は、同じ名前の後から来た物に取られる。

## broker の接続制御（0.11.0〜）

- `get_broker` は現在の接続先・決まり方・保存済み・発見中の broker を返す。発見は呼ぶたびに 1 回実行する。
- `set_broker(url, persist?)` の手順: 新 URL の `/health`（2 秒）→ 旧 broker の未読を手元へ退避（`check_messages` で読める）→ 旧 broker に unregister → 新 broker に名前・summary・protocol 宣言を引き継いで登録。新 broker に登録できなければ旧 broker へ戻す。
- 固定（pin）は `AGENT_MESSENGER_HOST` より優先する。固定先が落ちても猶予（`AGENT_MESSENGER_GRACE_MS`）の間は同じ URL を再試行し、猶予が尽きたら固定を外して通常の解決順で別の broker に移る。固定先が復帰しても自動では戻らない。
- 指定した broker の方針（`AGENT_MESSENGER_BROKER_POLICY`、ライブラリは `MessengerClientOptions.brokerPolicy`。優先順は option → 環境変数 → 既定 `strict`）。指定した broker とは、`set_broker` の固定、`AGENT_MESSENGER_HOST`、ライブラリの `brokers` の事。
  - `strict`（既定、設定が無かった頃と同じ）: 指定先だけを使う。応答しなくても発見やローカル broker へは進まず、同じ指定先を再試行する（接続後の `set_broker` の固定だけは、上のとおり猶予後に外れる）。
  - `preferred`: 指定先を、固定 → `AGENT_MESSENGER_HOST` → `brokers`（書いた順）の順に `/health` で確かめ、最初に応答した物を使う。応答しない物は飛ばし、どれも応答しない時だけ、保存済み（`brokers` 指定時は除く）→ 発見 → ローカルへ進む。ローカル broker を起動するのは `autoStartBroker` が許す時だけ（方針は起動の権限を増やさない）。
  - `preferred` でも迂回しない場合: 指定先が `/health` に 401 / 403 を返す（`UNAUTHORIZED`）、または broker の応答でない物を返す（`BROKER_UNREACHABLE`）。他に使える指定先が無ければ、発見やローカルへ進まずエラーにする。`close()` の後は解決も登録もしない。
  - 戻り方の規約: 移った先の broker が動いている間は、指定先が復帰しても自動では戻らない。次に再解決が起きた時（移った先が猶予を超えて落ちた時、`set_broker()`）は、また指定先から順に確かめる。
- `set_broker()`（url 省略）は固定を外して再解決する。`persist: true` を付けると保存した接続先（`client.json`）を書き換える（url 省略時は削除）。
- エラー: `INVALID_BROKER_URL` / `BROKER_UNREACHABLE`（変更なし）/ `BROKER_SWITCH_FAILED`（旧 broker に復帰）/ `BROKER_SWITCH_BUSY` / `SAVE_FAILED`（切替自体は成功）。
- ライブラリ: `MessengerClient.getBroker()` / `setBroker(url?, { persist? })`。Nuxt の `useMessenger()` からも同じ。

### 指定した broker の方針の設定・移行・戻し方（Issue #30）

- 何もしなければ `strict` のまま。変数も option も無い構成は、方針が無かった頃と同じ動きをする（指定先が応答しなければ `BROKER_UNREACHABLE`、発見・保存済み・ローカルへ進まない）。更新だけでは挙動は変わらない。
- `preferred` にする手順（client 側だけの設定。broker 側の設定は変えない）:
  1. 対象の host（MCP の stdio / Web、ライブラリ、Nuxt）の起動環境に `AGENT_MESSENGER_BROKER_POLICY=preferred` を足す。ライブラリは `brokerPolicy: "preferred"` でもよい（option が環境変数より優先）。
  2. host を起動し直す。`get_broker` で接続先と決まり方を確かめる。
  3. ローカル broker の起動まで許すかは `autoStartBroker` で決まる（方針は起動の権限を増やさない）。token は今までと同じ値を使う。別 token の broker と 401 / 403 は迂回しない。
- 復旧した時の状態:
  - 指定先が復帰しても、移った先が動いている間は自動では戻らない。戻すには `set_broker()`（url 省略で再解決）か `set_broker(url)` を使う。
  - fallback broker は常設 broker を見つけると未配送の message を relay して終了する。relay が全件確認できない間は終了せず、手元に残す。
  - held（外れた名前宛ての保留）は別 broker へ relay しない。fallback に残った held は、その fallback が終了すると回収できない。回収は保証しない。
  - 保存されていない停止中のデータ、結果が曖昧な送信の自動再送は対象外。
- 既存版との互換:
  - `strict` / `preferred` 以外の値は警告を出して `strict` として扱う。
  - relay 先が `/relay-messages` を持たない古い broker なら `/send-message` へ迂回する。応答に `items` を返さない古い broker では、全件を受理した応答の時だけ手元を消し、一部でも落とした応答では残す。応答の `items` が `null`・配列以外・件数違いの時は古い broker とは見なさず、何も消さない。
  - 古い broker への迂回（`/send-message`）は残す。この経路は message に論理 ID を付けないので、古い broker が受理した後にその応答が失われると、再試行で同じ message がもう一度届き得る（重複防止は保証しない。試験 `rejoin.test.ts` 6o）。応答を得た分は 1 件ずつ手元から消すので、応答を得た message は再送しない（6m）。
  - `/relay-messages` を持つ broker は、受理した message の論理 ID を直近 4000 件まで覚え、その ID が未読・保留（pending / held）に残っている間も重複として扱う。受け手が読み終えてどこにも残らず、かつ 4000 件の記録からも落ちた後に同じ ID の再試行が届いた場合は、新しい message として受理する（重複抑止の保証外）。記録を無期限には持たない。
- 戻し方: `AGENT_MESSENGER_BROKER_POLICY`（または `brokerPolicy` option）を外して host を起動し直すと `strict` に戻る。保存データの変換は無い。`preferred` の間に別の broker へ移っていた host は、起動し直した時に指定先へ繋ぎ直す（指定先が応答しなければ `BROKER_UNREACHABLE`）。
- 確かめていない事: native 版、macOS 以外、別の物理 host をまたぐ構成、時間設定を既定値のままにした場合。

### 指定先の経路が落ちた時に別経路へ移るか（Issue #50）

対象の構成: `AGENT_MESSENGER_HOST` が経路 A（例: LAN のアドレス）を指し、発見は off（`AGENT_MESSENGER_DISCOVERY=off`）、旧 `config.json` の `brokers` に経路 A、その後ろに別経路 B（例: Tailscale のアドレス）を書いてある host。

- `strict`（既定）: A が応答しなくても B へは移らない。`config.json` の `brokers` は確かめもしない。稼働中に A が落ちると host は A のまま再試行を続け、tool は接続失敗（`ECONNREFUSED` など）を返す。`get_broker` は `source: env`・`not answering`。プロセスと MCP セッションは終了しない。
- `preferred`: A が応答しなければ `config.json` の B を使う（`get_broker` は `source: saved`）。起動時に A が無応答なら B で起動する。稼働中に A が落ちた時は、猶予（`AGENT_MESSENGER_GRACE_MS`）の後、同じプロセス・同じ MCP セッションのまま B へ移り、`list_peers`・`send_message`・`check_messages`（B で受けた pull の確認）が B で通る。A が応答する間は A を使い、`config.json` は確かめない。
- `AGENT_MESSENGER_HOST` が無い host は、`strict` でも `config.json` の `brokers` を先頭から確かめ、応答した最初の物を使う。
- つまり、上の構成で別経路へ移らせるには `AGENT_MESSENGER_BROKER_POLICY=preferred` が要る。設定の手順と戻し方は前の節と同じ。`preferred` を持たない版の host では、この変数を足しても効かない（0.14.4 の dist には `preferred` が無い事を確かめた）。
- 試験（どれも隔離環境。source の変更は無い）:
  - `packages/core/test/route-fallback-50.test.ts`: 解決の層。経路 A・B を loopback の URL にした場合と、非 loopback の URL にした場合（broker への問い合わせは偽物で、実ネットワークへは出ない）。
  - `packages/client/test/route-fallback-50-web.test.ts`（Web host）、`packages/client/test/route-fallback-50-stdio.test.ts`（stdio host）: `127.0.0.1` の 2 つのポートで別々の broker を経路 A・B に見立てる。
  - `packages/client/test/route-fallback-50-proxy.test.ts`（Web host、`preferred`）: 1 つの broker の前に TCP proxy を 2 本置き、同じ broker への 2 経路にする。A が起動時に不通の場合と、稼働中に A を切った場合のどちらも、B 経由で登録は 1 件、`send_message` は配達され、pull で受けたメッセージは `check_messages` で読めて broker の未読から消えた。ローカル broker の起動コマンドは実行されなかった（コマンドを印ファイルの作成に差し替えて観測）。
- 非 loopback の対照（解決の層）: `strict` で A が無応答・B が応答する時、起動は `BROKER_UNREACHABLE` で失敗する。B には問い合わせず、ローカル broker の起動コマンドも実行しない。`preferred` は B を使う（`source: saved`）。
- A も B も使えない時、401 / 403 が返る時は、既存の試験が扱う（この Issue では足していない）:
  - `packages/core/test/broker-policy.test.ts`: 「options.brokers all down: BROKER_UNREACHABLE, discovery not taken」「options.brokers: the first answers 401 and the second is alive: the second (also named) is taken」「options.brokers: one answers 401, the other is down: UNAUTHORIZED, discovery not taken」「pin answers 403, env down: UNAUTHORIZED」。
  - `packages/core/test/discovery-reachability.test.ts`: 「a 401 answer, autoStartBroker on: connect fails UNAUTHORIZED and no local broker is started」。
  - `packages/client/test/set-broker.test.ts`: 「running, preferred: options.brokers all down: discovery off, autoStartBroker false: no local broker is started」「running, preferred: the env broker answers /health with 401: not gone around」。
  - `config.json` の A・B が両方無応答の時の `preferred` は、`route-fallback-50.test.ts` の「preferred, A and B both down」が解決の層で確かめる（結果はローカルの段、kind fallback）。
- `preferred` を含む版: 導入は commit `73dbe12`（#35、2026-12-27）。`develop` の `4d99cc5` に含まれる。手元の tag で見る限り、`v0.14.4`・`v0.14.5` の tag には含まれない（`git tag --contains 73dbe12` に release tag は出ない）。`preferred` を含む正式 release は、この記述の時点では行っていない。
- 対象にした実 host の起動の形（2026-12-28 に読み取りだけで確認。値は書かない）: `@unagents/messenger-client` 0.14.4 の `dist/web.mjs` を `node` で直接起動した常駐プロセス（親は pid 1。`launchctl list` と `~/Library/LaunchAgents` に該当する job は無い）。設定は環境変数で渡している: `AGENT_MESSENGER_HOST`、`AGENT_MESSENGER_PORT`、`AGENT_MESSENGER_DISCOVERY=off`、`AGENT_MESSENGER_NAME`、`AGENT_MESSENGER_CLIENT_STATE`、`AGENT_MESSENGER_WEB_STATE`、`AGENT_MESSENGER_WEB_ALLOWED_HOSTS`、`AGENT_MESSENGER_WEB_TOKEN`。`AGENT_MESSENGER_BROKER_POLICY` は無い（`strict`）。
- この構成の host を別経路へ移れるようにする手順（未実施。release と実 host の切替は別に判断する）: (1) `73dbe12` を含む版の client に入れ替える。(2) `config.json` の `brokers` に A、その後ろに B がある事を確かめる。(3) 起動時の環境変数に `AGENT_MESSENGER_BROKER_POLICY=preferred` を足して host を起動し直す。(4) `get_broker` で接続先と `source` を読む。戻す時は、この変数を外して起動し直す（前の節の「戻し方」と同じ）。版も戻すなら、元の版の `dist/web.mjs` を同じ環境変数で起動し直す。
- 確かめていない事: 実際の LAN と Tailscale の 2 経路、稼働中の実 host、上の手順そのもの、猶予を既定値（30 秒）のままにした場合。非 loopback の URL は解決の層と起動だけで確かめ、host を動かした稼働中の切替は loopback だけで確かめた。loopback の試験では、`strict` の起動時に host がローカル broker の起動を試みて `BROKER_START_FAILED` になる（A が loopback である事による）。2026-12-27 昼に実 host で起きた失敗の原因そのものは特定していない。

## 引継ぎ停止: 登録を残して止める（Issue #9、0.14.6。client は private 配布のみ）

- 通常の停止は今まで通り `/unregister` を送る。名前と id の登録は消え、同じ名前の後継は別の id で登録される。
- 引継ぎ停止は `/unregister` を送らない。登録（名前・id・未読）は broker に残り、同じ名前で登録した後継が同じ id と未読を引き取る。broker 側の変更は無い。
- 指定方法:
  - core: `client.close(undefined, { handover: true })`。
  - Web host: `web.close({ handover: true })`。
  - Web の入口（`dist/web.mjs`）: `SIGUSR2` が引継ぎ停止。`SIGINT`・`SIGTERM` は通常の停止のまま。Windows（`process.platform` が `win32`）では `SIGUSR2` の listener を登録しないので、入口からの引継ぎ停止は無い（独立 review の指摘による。Windows での起動は実行して確かめていない）。
- 引継ぎ停止でも変わらない事: 起動時の指定（`options.startup`）で protocol を宣言している時は、通常の停止と同じく、宣言の取り下げ（unset-protocol）を先に行う（source を読んで確認。試験では確かめていない）。残るのは名前・id・未読で、protocol の宣言は後継が宣言し直す。
- 後継を待たせずに引き取らせる条件: 旧側の stream が閉じ、旧側からの要求が `FAST_TAKEOVER_MS`（1.5 秒）を超えて無い事（broker の fast takeover）。試験は停止から 2 秒待って後継を起動した。1.5 秒以内に後継を起動した場合（`NAME_PENDING` を経る経路）は確かめていない。
- 登録が残るのは broker の失効までの間。失効した後は前の節までと同じで、未読は次の節の held に移り、同じ名前の後継は別の id になる。
- 試験（loopback、OS が選んだポート、discovery off、一時 state。実ネットワークへは出ない）:
  - `packages/client/test/close-handover.test.ts`（broker 1 台、4 件）: 後継が同じ id を得る。停止前・停止中の名前宛・停止中の旧 id 宛が送った順に 1 回ずつ届き、引き取り後の名前宛・旧 id 宛も届く。同じ host の別 process で戻した時（rollback）も同じ id で未読を読める。option なしの `close()` と `{ handover: false }` は unregister し、後継は別の id になる。
  - `packages/client/test/close-handover-mesh.test.ts`（broker 2 台、1 件）: 送り手が broker A、旧側と後継が broker B。停止前・停止中（名前宛・旧 id 宛）・引き取り後が送った順に 1 回ずつ届き、後の mesh 同期で 2 回目は届かない。名前の登録は両 broker で 1 件。
- 正式な切替の手順（未実施。実 host の切替は別に判断する）: (1) 旧側をこの変更を含む版の client にする（`SIGUSR2` を扱うのは旧側）。(2) 新側を同じ名前（`AGENT_MESSENGER_NAME`）、同じ broker で起動できるように用意する。(3) 旧側の process に `kill -USR2 <pid>` を送り、終了を待つ。(4) 2 秒待ってから新側を起動する。(5) `list_peers` で名前の登録が 1 件で id が前と同じ事を読み、`check_messages` で未読を読む。戻す時は、新側を同じく `SIGUSR2` で止め、2 秒待って旧側を同じ名前で起動する。
- 試験の作り方による限界（独立再 review の指摘で追記）: 旧側・後継・戻した側の client は、すべて試験の 1 つの process の中で作った。別 host は `client.peer.hostname` を書き換えた見立てで、別 process は `instanceId`（broker に渡す pid）を変えた見立て。送り手は `/register` を直接 POST した登録（架空の pid、hostname は `other-host`）で、実際の client ではない。mesh の broker 2 台は試験の process の中で `startBroker` を 2 回呼んだ物で、別の OS process でも別の host でもない。単一 broker の試験の broker は helper の `startBrokerPort` で起動した。実際の別 host、別 OS process の client 同士、別 process・別 host の broker による mesh は確かめていない。mesh で 2 回目の配達が無い事は、mesh の同期間隔の 10 回分を待った範囲だけで見た。
- 確かめていない事: 実 host、上の手順そのもの、後継が旧側と別の broker に登録する場合、`AGENT_MESSENGER_WEB_STATE`（購読）の移し替え、stdio host からの指定（入口は足していない）。

## 登録が外れても未読を残す（held、0.14.2）

- 名前の在る peer が外れる（`/unregister`・失効・同じ pid と host の再登録・mesh で複製が消えた時）と、その peer 宛ての未確認の pull・push の message は消さず、名前ごとに broker の state の file（`held`）へ移す。名前の無い peer の分、ping、peer_down は今まで通り消す。
- 同じ名前の登録（`/register`・`/set-name`・mesh の複製）で、残した message を新しい peer に渡す。message の id・送り手の id・送った時刻・本文は変えない（変わるのは宛先の id と delivered=0）。順は id の順。
- 外れた名前宛ての `/send-message` は今まで通り `Peer not found`。改名は救わない（旧名で登録し直すと届く）。mesh では未配信（delivered=0）の物だけ別 broker の複製に渡す。別 broker への relay はしない。
- 期限は 12 時間（`AGENT_MESSENGER_HELD_TTL_MS`）。期限切れは 30 秒ごとの sweep で消す。上限は名前ごと 200 件・1 MiB、全体 1000 件で、超えたら id の小さい順に捨てる。値は環境変数 `AGENT_MESSENGER_HELD_MAX_PER_NAME`・`AGENT_MESSENGER_HELD_MAX_BYTES_PER_NAME`・`AGENT_MESSENGER_HELD_MAX_TOTAL`。
- state の file に残るので broker の再起動をまたぐ（期限は外れた時刻から数え、停止中も進む）。`held` の無い古い file も読める。

## 開封確認と宛先なしの通知（0.14.5）

- broker 自身が出す通知は `from_id` が `broker`、`from_name` が `agent-messenger-broker` の push の message（返信不要。開封確認の対象にしない。push の 50 字の上限は掛からない）。
- 開封確認: pull の message は、宛先が `check_messages` で受け取った（`/acknowledge-messages`）時点で開封と見る。broker は未開封の pull を `AGENT_MESSENGER_RECEIPT_INTERVAL_MS`（既定 1 分）ごとに確かめ、宛先へ「開封依頼（n/5 回目）」を送る（同じ宛先の分は 1 通にまとめる）。`AGENT_MESSENGER_RECEIPT_MAX`（既定 5）回送り、さらに 1 間隔たっても未開封なら、送り手へ「未開封」を 1 回知らせる。間隔 `0` で止まる。
- 対象は、この broker に直接登録して生きている peer 宛ての pull だけ。push・ping・peer_down・broker 自身の通知・別 broker の複製宛て（転送待ち）は追わない。送り手が broker に居ない（CLI、離脱済み）時は未開封を知らせない。
- 確かめる周期は間隔の 1/4（最長 15 秒）なので、依頼はその分まで遅れる。追跡は state の file の `receipts` に残り、再起動をまたぐ。`receipts` の無い古い file も読める。
- 宛先なし（送る時）: `/send-message` の宛先（peer id・名前）に当たる peer が無い時、今まで通りの `ok: false` に加えて、送り手へ「宛先なし」を知らせる。名前が複数に当たる時（ambiguous）と ping は対象外。
- 宛先なし（送った後）: 宛先が外れて未確認の message を捨てた時、送り手ごとに 1 通知らせる。名前の在る peer の pull・push は held に残る（上の節）ので、外れた時に知らせるのは名前の無い peer 宛ての分。held に残した message を期限切れ・上限超過で捨てた時は、送り手が broker に居れば、送り手と名前ごとに 1 通「宛先なし」を知らせる（捨てた message_id を載せる）。

## broker の再起動と client の切替の違い（#37 の実測、0.14.5）

隔離 E2E（`packages/client/test/recovery-e2e.test.ts`）で、再起動しない stdio host 2 つを相手に確かめた範囲を書く。

- 再起動（同じ URL で、猶予 `AGENT_MESSENGER_GRACE_MS` の内に戻る）: client は同じ URL を再試行してつなぎ直す。別の broker へは移らず、ローカル broker も起動しない。実測では state file を引き継いだ再起動の後、peer の登録 id は停止前と同じだった。
- 切替（猶予を過ぎても戻らない）: client は再解決して別の broker（発見した常設 broker、無ければローカルの fallback）へ登録し直す。登録 id は切替のたびに新しくなる。名前と protocol の宣言は引き継がれ、`list_peers` の同じ名前は 1 件だった。
- 切替の後の ACK: `check_messages` の ACK は、その時点でつながっている broker の、現在の登録 id に対して行われる。各段階で、その broker に現在の id 宛ての未 ACK が `check_messages` の前に 1 件、後に 0 件であることを確かめた。
- 停止中の送信: broker に届かなかった送信はエラーで返り、復帰後に届くことは無かった（再送しない）。送り直しは利用者の判断で行う。
- fallback につながっている間に送られて未読のまま残った pull 1 件は、常設 broker の復帰後に受信側が `check_messages` で 1 回受け取った。
- 戻り方: 常設 broker が復帰すると fallback は自己終了し、client は猶予の後に常設 broker へ登録し直す。復帰から戻るまでは、猶予の分だけ掛かる。

実測値（2026-12-27 の 1 回、猶予 6000 ms、`AGENT_MESSENGER_FALLBACK_INTERVAL_MS` 300、`AGENT_MESSENGER_DISCOVERY_TIMEOUT_MS` 300。既定値での値ではない）:

| 段階 | 値 |
| --- | --- |
| 短い停止から同じ broker に再びつながるまで | 599 ms |
| 長い停止から別の常設 broker へ移るまで | 7529 ms |
| 全 broker 停止からローカル fallback につながるまで | 8126 ms、8037 ms（fallback の起動は各 1 回） |
| 常設 broker の復帰から戻るまで | 8877 ms |

測定範囲と未実証:

- 実測は Node の stdio host 2 つ、broker の実プロセス、開発機の Mac 1 台、`127.0.0.1` の空き port と一時 directory でのもの。本番の broker と既定の port は使っていない。
- 「1 回だけ届く」は試験の観測窓の内での確認で、窓の後に来る重複までは見ていない（配信の重複は送信の後 0.7 秒、`peer_down` の重複は最初の 1 件から 1.5 秒）。
- 送信の成否が分からない場合（`SEND_UNCONFIRMED`）と ACK の回数は `recovery-evidence-e2e.test.ts`、指定先が応答しない・認証で断られる場合は `negative-e2e.test.ts` にある。
- 未実証: native binary（この作業ツリーの `packages/client-darwin-arm64` には binary が無く、build はしていない）、Windows / Linux、別の物理 host 2 台、既定値（猶予 30 秒、fallback の周期 10 秒）での所要時間。Web MCP は Issue #36 の範囲。SDK と Nuxt は、それぞれの既存の試験（`packages/core/test`、`packages/nuxt/test/host-recovery.test.ts`）の範囲で、この段階を通した E2E は行っていない。
- 試験が空き port を取ってから使うまでの間に他のプロセスがその port を取る競合はあり得る。再現は無く、手当てしていない。
