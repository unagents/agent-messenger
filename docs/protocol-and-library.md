# protocol・ライブラリ・Nuxt module

## protocol（0.10.0〜）

セッションが「どんな種類のメッセージを、どんな形で話すか」を宣言し、相手を protocol で探せるようにする。

- protocol repo は、ルートに `protocol.json`（必須。`name` / `version` / `description` / `messages`）と `PROTOCOL.md`（任意。運用説明）を置いた Git repo、またはそのローカルディレクトリ。`set_protocol` が受け付けるのは **public** の GitHub / Gitea repo とローカル path のみ（private repo は `REPO_UNREACHABLE`）。
- `set_protocol(repo, version?)` は tag（`1.2.0` / `v1.2.0`）の `protocol.json` と `PROTOCOL.md` を取得し、hash を付けて broker に登録する。1 セッションに複数の protocol を宣言でき、同じ name は版を置き換える。
- 定義を repo の root 以外（monorepo の下の dir など）に置く時は、repo の root に `.protocol/protocol.json` を置き、protocol の名前と定義の dir（repo の root からの相対 path）を紐付ける（0.14.0〜）。この file は紐付けだけを持つ。
  ```json
  { "protocols": [{ "name": "bantou", "path": "protocols/bantou" }] }
  ```
  - 紐付けの先の dir に `protocol.json`（と任意の `PROTOCOL.md`）を置く。版はその `protocol.json` の `version`（semver 必須）で、tag とは照らさない。1 つの repo に複数の protocol を並べれば、それぞれの `protocol.json` が自分の版を持つ。
  - 読む commit は `ref`（tag・branch・commit。省けば既定の branch の先頭）で、読む時に commit の sha に固めて記録する（同じ session の中で中身が動かない様に）。紐付けの有る repo の `version` は照合だけ（先の `protocol.json` の `version` と違えば `VERSION_MISMATCH`）で、ref の意味は持たない。`ref` を指して、その commit に `.protocol/protocol.json` が無ければ、root の `protocol.json` を同じく照合だけで読む。`ref` を省き、既定の branch に紐付けが無ければ今のまま（`version` は tag）。`ref` は remote の repo だけ（local の path に渡すと `UNSUPPORTED_REPO`）。
  - 紐付けの `name` と、先の `protocol.json` の `name` が違えば `INVALID_DEFINITION`。`path` が repo の外を指す（`..`・絶対 path。local では symlink の先も）物、同じ `name` の重複、形の崩れた file も `INVALID_DEFINITION`（大き過ぎる file は `TOO_LARGE`）。
  - `AgentMessenger` の `set_protocol({ protocol, version?, name?, ref? })` と `options.protocols` の要素（例: `[{ protocol: "owner/repo" }]`）は、key `protocol` に repo（owner/name・URL）か local の path を受ける（形121 (1)）。`repo` は `protocol` と同じ意味の別名として受ける（両方渡して値が違えば error）。文字列 1 つ（`set_protocol("owner/repo")`）も受ける。返り値の形は変えていない（connect の前の控えは `{ repo, version?, name?, ref? }`）。名前（`name`）と `ref` は、この `set_protocol` と `options.protocols`（connect の前の控えも）、core の `loadProtocol` が受ける。紐付けが 1 件だけなら名前は省ける。MCP の道具の `set_protocol` の引数は変えていない（名前を渡さないので、道具から使えるのは 1 件だけの紐付け）。connect の前の `unset_protocol(name)` は、名前を指した控えはその名前で、他は repo で照らす。
  - broker に繋がずに定義を読む: `import { loadProtocol } from "@unagents/messenger-core"`。`loadProtocol({ protocol | path, name?, ref?, version?, cwd? })`（`protocol` は `set_protocol` と同じく repo か local の path。`repo` は `protocol` の別名） → `{ name, version, ref, json, markdown }`（`ref` は読んだ commit の sha、local は `"local"`。`json` は `protocol.json` を読んだ物、`markdown` は `PROTOCOL.md`、無ければ `""`）。`path` は local の dir（相対は `cwd` から）。失敗は `CodedError`（`code` は `PROTOCOL_LOAD_FAILED`、本文に元の code: `VERSION_MISMATCH`・`REPO_UNREACHABLE`・`INVALID_DEFINITION` など）。
  - connect でロードした定義は `AgentMessenger` の `protocols()` で読む（形は `loadProtocol` と同じ。connect の前は `[]`）。読み直さない（読むのは connect の時と、呼んだ `loadProtocol`・`set_protocol` の時だけ）。
  - local の path も同じ: その dir に `.protocol/protocol.json` が在れば紐付けで引き（`version` は今と同じく `protocol.json` との照合だけ）、無ければ今のまま直下を読む。
  - `.protocol/protocol.json` が無い repo は今のまま（root の `protocol.json`、版は tag）。
- 同じ `name@version` で中身が違う定義は `PROTOCOL_CONFLICT` で拒否される。宣言者がいなくなった定義は broker から消える。定義は `broker.json` に保存され、broker の再起動後も heartbeat で復旧する。
- `list_peers(protocol, version?)` で話せる相手を探し、`get_protocol(name)` で定義を読み、`send_message(meta: {protocol, version})` で従う protocol を付けて送る。受け側の表示に `Protocol: name@version` が付き、自分の宣言と版が違えば mismatch が示され、返信の結果に警告が付く。
- 0.9 の broker では `set_protocol` / `list_peers(protocol)` が `BROKER_UNSUPPORTED` になる（0.10.0 以上が必要）。meta 無しの送受信は従来どおり。

## protocol の道具（issue #52。0.14.7。client は private 配布のみ）

protocol の主体（その protocol を担う側。`set_protocol` 済みの program）が message に道具の id を載せて送ると、受け手の session に、その道具が自動で出る。受け手は `set_protocol` しない。broker は道具の定義を取りに行かず、運ばない。

流れ:

1. 主体が `sendProtocolEvent({ to, message, protocol, version?, tools })` で送る。封筒は `kind: "event"` で、`tools`（道具の id の配列）が付く。
2. broker は、その message の通知（`/events` の `message` の行）に `protocol: { name, version?, subject_id, subject_name }` を付ける（protocol の通知）。主体 = 送り手。通知に道具の id と定義は載せない。`protocol` の無い行は普通の通知。
3. 受け手の client は、protocol の通知を受けた時点で（message を取りに行く前に）、主体へ `kind: "list"` の message を送り、`list_result` を待つ（既定 5 秒。`DEFAULT_LIST_TIMEOUT_MS`）。
4. 受け手の client は message を取り、封筒の `tools` に在る id の道具だけを道具の組に足し、`notifications/tools/list_changed` を出す。その後で未読の知らせを出す。
5. 知らせの文は `未読 N 件（…）。protocol <名前> の道具（<道具の名前>・…）で確かめる`。道具が 1 つも足せなかった時は、今までと同じ `…。check_messages で読む`（理由は log に出る）。本文は今までと同じく `check_messages` で読める。
6. session が道具を呼ぶと、`kind: "call"`・`tool: <道具の id>` の message が主体へ送られ、主体の `call_result` の本文が、そのまま道具の返り値になる（既定 60 秒。`DEFAULT_CALL_TIMEOUT_MS`。時間切れは `PROTOCOL_CALL_TIMEOUT` の error。遅れて届いた `call_result` は普通の message として残る）。

項目の形:

| 置き場 | 形 |
|---|---|
| 封筒（`Envelope`）の `tools` | 道具の id の配列。`kind: "event"` の時だけ。空でない・重複なし・各 id は `ENVELOPE_TOOL_PATTERN` |
| 通知（`MessageEvent`）の `protocol` | `{ name, version?, subject_id, subject_name }`。形の崩れた値は読み捨て、普通の通知として読む |
| `/health` の `features` | `"protocol-notice"`（`FEATURE_PROTOCOL_NOTICE`） |
| `list` の本文 | `{}`（主体が出す道具の全部）か `{ "tools": ["<id>", …] }`（その id だけ） |
| `list_result` の本文 | `{ "tools": [{ "name", "description", "inputSchema" }, …] }`。封筒の `reply_to` = `list` の `id` |
| `call` の本文 | 引数の JSON（`server` を除く）。封筒の `tool` = 道具の id |
| `call_result` の本文 | 返り値の文。封筒の `reply_to` = `call` の `id`。失敗は `error: true` |

道具の名前と組:

- session に出る名前は `<protocol>_<major>-<minor>_<道具の id>`（例: `demo` の `1.2.0` の `status` → `demo_1-2_status`）。封筒に版が無い時は `<protocol>_<道具の id>`。
- 組は protocol と major.minor ごと。同じ組の 2 通目の message は、まだ無い道具だけを足す。在る道具の定義は変えない。
- 定義に `server` の引数が在る道具、名前が 64 文字を超える道具、別の組と名前が重なる道具、組み込みの道具（`check_messages` など）や `confirm_channel` と名前が重なる道具は、組に足さない（log に出る）。同じ message の他の道具は足す。例: protocol `check` の道具 `messages` は `check_messages` になるので足さない。
- 主体が居なくなった後も、足した道具は session が終わるまで組に残る。呼ぶと、送れない時の error か `PROTOCOL_CALL_TIMEOUT` になる。
- 出る道具の引数には、任意の `server`（呼び出しを送る先の peer）が足される。省けば主体へ送る。
- 求めた相手ではない peer からの `list_result`・`call_result` は、返事として受け取らない。

道具が出る host:

- stdio の client（`agent-messenger` の本体）: 出る。`capabilities.tools` は `{ listChanged: true }`。`createMessengerClient` の option `protocolToolsOnNotices: true` で有効になり、`tools/list` に protocol の道具を足し、組が変わると `notifications/tools/list_changed` を出す。
- `AgentMessenger.attach(server)` で載せた MCP の server: 出る。
- web host（HTTP）: 出ない。HTTP の client へ `list_changed` を出す道が無いため。主体へ `list` を送らないので、`list_result` が未読に混ざる事は無い。道具つきの message は今までと同じ未読の知らせになり、本文は `check_messages` で読める。
- 主体へ定義を聞いている間（最長 5 秒）、その message の未読の知らせは保留する。この間に知らせの出し直し（channel の確認の直後など）が起きても、知らせは出さない。決まった後（道具が入った、または待ちを諦めた）に 1 度だけ出す。保留中も `check_messages` では読める。
- `list`・`list_result`・`call`・`call_result` の message は client が受け取って ack し、未読にも `check_messages` にも出さない（時間切れの後に遅れて届いた返事を除く）。

主体の側の口（`AgentMessenger`）:

```ts
const off = messenger.serveProtocolTools("demo", [
  { name: "status", description: "…", inputSchema: { type: "object", properties: { task: { type: "string" } } },
    handler: (args, from) => `status of ${args.task}: open` },
]);
await messenger.sendProtocolEvent({ to: "peer", message: "task 7 changed", protocol: "demo", version: "1.2.0", tools: ["status"] });
```

- `serveProtocolTools` は `list` と `call` に返事を返す（その message は ack し、未読に出さない）。`handler` の返り値は文字列か `{ content, isError? }`。無い道具の `call` には `PROTOCOL_TOOL_UNKNOWN` を `error: true` で返す。
- `sendProtocolEvent` の `tools` が空なら `INVALID_ARGUMENT`。

古い物が混ざった時:

- broker の `/health` の `features` に `protocol-notice` が無い時、`sendProtocolEvent` は送らずに `BROKER_TOO_OLD` で断る（古い broker は封筒の `tools` を黙って落とすため）。broker に届かない時は `BROKER_UNREACHABLE`。普通の message は今までと同じに送れる。
- 受け手が古い client の時、通知の `protocol` は読まれず、道具は出ない。今までと同じ未読の知らせになり、本文は `check_messages` で読める。これは 0.14.6 の `decodeEvent` の code を読んで確かめた事で、古い client を実際に動かす test は無い。

この issue で作っていない物（未決）: 自分から主体へ話しかける側に道具を出す道、同じ protocol の主体が複数 在る時の組と宛先、`check_messages(protocol)`、なりすましの対策。

## ライブラリと Nuxt module（0.8.0〜）

ツール定義と受信処理は stdio MCP から切り離してライブラリとして使える。stdio の挙動（ツール一覧・文言・instructions・capabilities）とは golden fixture で一致を確認している。

- `@unagents/messenger-client/tools`: `TOOL_DEFS` / `INSTRUCTIONS` / `toolDescriptors()` / `createToolRegistry(ctx)`（`list()` と `call(name, args)`）/ `formatPeer` / `formatMessage`
- `@unagents/messenger-client`（`"."`）の `createMessengerClient(options?)`。`connect()` / `close()` / `send` / `ping` / `listPeers` / `setName` / `setSummary` / `checkMessages` / `onMessage(handler)` / `getBroker()` / `setBroker(url?, { persist? })`。`autoStartBroker` の既定は `false`
- 受信 handler の再配信は同一プロセス・同一 peer id の範囲のみ（失敗した handler の配り直しは 1・2・4・8・16・30 秒の間を置き、その後は 30 秒。poll では早く配り直さず、後ろの message もその配り直しまで待つ）。プロセス再起動や再登録（新 id）を跨いだ再配信はしない。handler は冪等にし、恒久的に失敗する入力は自分で握りつぶす（失敗し続ける handler は無制限に再試行される）
- メッセージの `uid`（#45、`Message.uid`、optional）: broker が保存するメッセージごとに作る hex 32 桁（`randomBytes(16)`、形は `/^[0-9a-f]{32}$/`）。`/poll-messages` などで返すメッセージに付く。送信者は指定できない（`/send-message` に付けた値は採らず、broker が必ず上書きする）。名前で held して次の登録へ渡す時と broker の再起動では同じ値のまま。mesh・relay（fallback）で別の broker から引き取ったメッセージは、引き取った broker が新しい値を作る。`uid` の無い旧 state file は、load の時に 1 回だけ発番して保存する
  - 受け側（core の inbox）は、一度渡した（handler・push の配信・`checkMessages`）メッセージの `uid` を覚え、同じ `uid` がもう一度来たら表示せず acknowledge する（acknowledge が broker に届かないまま再登録した時の、既読の再表示を防ぐ）。`uid` が無い、または形の違うメッセージ（旧 broker）は抑止せず、常に表示する。ping は対象外
- 1 プロセスに `createMessengerClient` を複数作らない（broker は同じ pid + hostname を 1 peer として扱う）。0.14.0〜は、下の `instanceId` を名前ごとに別の値にすれば複数作れる
  - 0.14.0〜: 1 プロセスで複数の名前を持つ時は、`createMessengerClient` / `AgentMessenger` の option `instanceId`（1〜400 の整数）を名前ごとに別の値にする。`/register` の `pid` が整数の `process.pid + instanceId × 10,000,000`（例: pid 1234・`instanceId` 2 → `20001234`）になり、broker（0.13.1 以前も）は別の登録として全てを残す。pid は整数のまま（u32 に収まる）。本物の pid（Linux の上限 4,194,304、macOS の 99,998）より大きい桁なので他の process の登録を外さない。本物の pid は `pid % 10,000,000`。broker は pid で生存を確かめない（`last_seen` だけ）。`list_peers` の `PID` にはこの値が出る。同じ process で同じ値を 2 つに渡すと外し合う。範囲の外は、`new AgentMessenger` では `CodedError`（code `INVALID_ARGUMENT`、message は `INVALID_ARGUMENT: …`）。`createMessengerClient` と `registrationPid()` は `RangeError`。渡さない時は今のまま（`process.pid`）

`@unagents/messenger-nuxt`（`packages/nuxt/`）は上記ライブラリを使う Nuxt 4 module。導入手順・runtimeConfig・`useMessenger()`・`messenger:message` hook・`/mcp` のセキュリティ注意は [`packages/nuxt/README.md`](../packages/nuxt/README.md) を参照。

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@unagents/messenger-nuxt'],
  messenger: { name: 'my-nuxt', brokers: ['http://127.0.0.1:7901'] },
})
```

- `messenger:message` に listener があればそこへ配信（全 listener 成功で ack、失敗は再配信）。無ければ消費せず `useMessenger().checkMessages()` で取得
- `@nuxtjs/mcp-toolkit` を入れた場合のみ、ツールを `/mcp` に追加する。`/mcp` 自体に認証は無く、broker の token を迂回できる点に注意

## core の broker の選び（0.14.0〜）

`@unagents/messenger-core` は broker を次の順で選ぶ: connect の前の `set_broker(url)`、env の `AGENT_MESSENGER_HOST`（と `AGENT_MESSENGER_PORT`）、`options.brokers`（空でない時。`/health` が通った最初の物。保存した選びより先に試し、保存した選びには移らない。形123 (2)）、保存した選び（`client.json`。`options.brokers` を渡さないか空の時）、発見（UDP）、手元（`127.0.0.1`）。

- 発見は古い broker（`/health` の `features` に `events` が無い物。0.12 以前）を飛ばして次の候補へ進み、log に 1 行出す。全ての候補が古い時だけ `BROKER_TOO_OLD`。起動の後の再解決でも同じ（形120 (3)）
- broker を指名する 3 つの手: (1) env の `AGENT_MESSENGER_HOST`・`AGENT_MESSENGER_PORT`、(2) `options.brokers`（書いた順に試し、`/health` が通った最初の物）、(3) connect の前の `set_broker(url)`。指名した broker は古くても飛ばさず、`BROKER_TOO_OLD` で失敗する
- 指名した broker が全て届かない時は、発見と手元（`127.0.0.1`）へ進まず、library（`AgentMessenger`・`createMessengerClient`）の `connect()` が `BROKER_UNREACHABLE` で reject する（形122 (2)）。発見の宛先に生きた broker が在っても繋がない。起動の後の再解決でも、`options.brokers`・`AGENT_MESSENGER_HOST` の broker が落ちている間は発見へ移らず、試し直して戻った broker に繋ぎ直す。connect の前の `set_broker` で指した broker も、落ちて猶予が過ぎても指定を外さず、同じ broker に試し直す（形123 (3)。connect の後の `set_broker(url)` の pin は前のとおり猶予の後に外れて解決し直す。引数なしの `set_broker()` は指定を外して解決し直す）。`options.brokers` が複数なら、その時に届く最初の物に繋ぐ。手元の broker を起こす条件（stdio の本体だけ）は変わらない
- connect に失敗して idle に戻った後に connect の前の `set_broker` を呼び直すと、次の connect はその新しい値で指す（connect の度に、connect の前に指した値から指定を入れ直す。形123 (8)）
- connect の前の `set_broker` で `127.0.0.1` を指した時も、`autoStartBroker: true` でも手元の broker を起こさず `BROKER_UNREACHABLE`（猶予の後の試し直しでも起こさない。`options.brokers` で `127.0.0.1` を指した時と同じ。形123 (9)）
- `AGENT_MESSENGER_HOST=127.0.0.1` が届かない時も、library と nuxt は `autoStartBroker: true` でも手元の broker を起こさず `BROKER_UNREACHABLE`（形123 (5)。前は起こしていた）。stdio の本体は今のまま起こす（UC5）
- `set_broker("host:port")` の様に scheme の無い値は、connect の前も後も `http://host:port`（port が無ければ 7901）に正規化する（形123 (6)）。正しくない値は `INVALID_BROKER_URL`
- 同じ host に古い broker（例: bantou の server 0.9.x が中で立てる 0.10.0）が在り発見で当たり得る時も、新しい broker が答えればそちらへ繋ぐ。確実に決めたい時は指名の手を使う

## core の attach（0.14.0〜）

`@unagents/messenger-core` の `AgentMessenger.attach(server, { channel?, onGiveUp?, confirm? })` は、道具と channel の知らせを MCP の server（公式 SDK の `Server` か、同じ 4 つの口を持つ物）に載せる。

- 呼ぶ順: `attach(server)` → `messenger.connect()` → `server.connect(transport)`。
  - `attach` は `server.connect` の前に呼ぶ。後だと `MCP_ALREADY_CONNECTED`。
  - `attach` は `messenger.connect()` の前に呼ぶ。後に呼ぶと、それまでに届いた ping は捨てられる（push は channel の確認の後に出る）。
    - connect の後の `attach` を code では拒まない（形114 (9)）。前に呼ぶのは利用者の側の決まり。
- `channel` の既定は `true`。MCP の client が channel を確認する（`confirm_channel` を呼ぶ）までは、`confirm_channel` の他の道具は `CHANNEL_UNCONFIRMED: …` の error の結果を返す（定数 `CHANNEL_UNCONFIRMED` は `.` から出る）。
  - channel を持たない MCP の client には `attach(server, { channel: false })` を使う（確認の往復も `CHANNEL_UNCONFIRMED` も無い）。
  - 確認は時間では切れない。確認の前に `confirm_channel` の他の道具が 3 回（`UNCONFIRMED_CALL_LIMIT`）呼ばれると、`onGiveUp(reason)` が呼ばれる（`reason` は `UNCONFIRMED_EXIT_REASON`）。
  - `onGiveUp` の既定は messenger の `close()`（core は process を終えない）。この時の `state` の出来事（`closed`）の `error` は code `CHANNEL_UNCONFIRMED` を持つので、`on('state')` で閉じた訳が分かる。その後の道具の呼び出しは `CLOSED`。終わらせ方を変える時は `onGiveUp` を渡す。
- 確認の始め方（`confirm`。形120 (2)）:
  - `"initialized"`（既定。stdio の今の流れ）: `initialized` の直後に確認の出来事（kind=confirm）を送る。
  - `"manual"`: attach は自分で送らない。呼び手が `messenger.startChannelConfirm()` で始める。道具の呼び出しの流れで確認の出来事が 1 度も出ていない間の、確認の前の道具の呼び出しは、上の 3 回に数えない（`startChannelConfirm()` で送った物は数え始めに入れない。SDK は GET の SSE が無い時に知らせを捨てても正常に返るので、届いたかが分からない）。MCP の server が `extra.sendNotification` を渡さない時は、確認は送り直すが数え始めないので、give up しない。
  - どちらでも、確認の前に `confirm_channel` の他の道具が呼ばれると、確認の出来事をその呼び出しの流れ（SDK の `extra.sendNotification`。`relatedRequestId` つき）で送り直す。stdio では今と同じ知らせになる。stdio でも送り直しはこの道（`extra.sendNotification`）を通る。取り消された呼び出しでは送らず（SDK が何もしない）、次の呼び出しで送り直す。
- streamable HTTP（SDK の `StreamableHTTPServerTransport`）で使う時:
  - MCP の session ごとに `Server` と `AgentMessenger` を作り、`attach` する（1 つの messenger に 1 回なので、session の間で使い回さない）。同じ process で複数の session の messenger を broker に繋ぐ時は、session ごとに別の `instanceId`（1〜400）を渡す（渡さないと最後の 1 つしか broker に残らない。形120 (1)）。`instanceId` は 1〜400 の整数で、番号は呼び手が名前ごとに重ならない様に振る（自動で振る仕組みは無い）。
  - `initialized` の直後は client の GET の SSE がまだ開いておらず、SDK は request に紐づかない知らせを黙って捨てる。既定のままだと最初の確認の出来事は届かない。
  - 確認は、client が道具を呼んだ時に、その POST の答えの stream に載って届く（上の送り直し）。client が `confirm_channel` を呼んだ後の未読・push などの知らせは、GET の SSE で、その session の client にだけ届く。
  - HTTP では `confirm: "manual"` を勧める（既定の `"initialized"` のままだと、最初の確認が捨てられるので、give up までの猶予が stdio より 1 回少ない）。
  - 道具を待たずに確認を出したい時は `confirm: "manual"` にし、GET の SSE が開いた後に `startChannelConfirm()` を呼ぶ（SDK 1.32.1 の server の transport は、GET が開いた事を知らせる口を持たない。早すぎて捨てられても、道具の呼び出しでの送り直しで届く）。`startChannelConfirm()` は既定の `"initialized"` でも確認をもう 1 通送る。
  - SDK の `enableJsonResponse: true` では、request に紐づく知らせは答えに載らない（SDK が書かない）ので、送り直しの確認も届かない。SDK は正常に返るので attach は届いた物と見て数え、3 回で `onGiveUp`（既定は `close()`）になる。この形では使えない（SSE の答えを使う）。
- 0.14.0 の道具の組（ToolSet）は固定なので、`notifications/tools/list_changed` は出さない（形120 (4)。capability の `tools.listChanged` は今のまま `true`）。
- `attach` は 1 つの `AgentMessenger` に 1 回だけ。2 回目は `ALREADY_ATTACHED`。`close()` の後は、attach していない messenger でも `ALREADY_ATTACHED`（server に何も付けない。形114 (3)）。`close()` で `attach` の listener は外れる。
- `watch_peer`（と `send_message` の `await_reply: true`）の watch は、見張る相手から自分宛てに push か pull が届くと broker が外す（返事が来た印。broker の `clearWatchOnReply`。ping では外れない。知らせは出ない）。返事の後も見張るなら `watch_peer` し直す。
- 取り消された道具の呼び出し（MCP の `notifications/cancelled`）の結果は、`CALL_CANCELLED: …` の error の結果。
- channel の部品（`createChannelGate`・知らせを組む関数・`confirm_channel` の定義・文の定数）は `@unagents/messenger-core/channel` から出る。
