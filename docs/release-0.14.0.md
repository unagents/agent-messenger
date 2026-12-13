# リリース 0.14.0（@unagents/messenger-core と @unagents/messenger-nuxt を出す）

0.14.0 は `@unagents/messenger-core` 0.14.0 と、その上に作り直した `@unagents/messenger-nuxt` 0.14.0 を一緒に npm に出す（nuxt は core 0.14.0 に普通の依存として頼る。形121・形122 (6)）。broker は 0.13 以降が要る。0.12 の broker では `connect` が `BROKER_TOO_OLD` で失敗する（[互換](#互換)）。設計の正本は core-module の 20-open-and-settled の形102（範囲）・形104（公開の形）。確かめ方と公開の細部は [core-release.md](core-release.md)。公開の承認: 2026-12-02、利用者の返事「ok」で、最後の確かめが通ったら npm に publish する事を承認。確かめ（core-release-check 39/0、nuxt-release-check 30/0、独立 review の要修正 0）が通り、2026-12-02 22:20Z ごろに `@unagents/messenger-core@0.14.0` と `@unagents/messenger-nuxt@0.14.0` を publish した。

## 範囲（形102）

出す物: `@unagents/messenger-core` 0.14.0 と `@unagents/messenger-nuxt` 0.14.0（core 0.14.0 を `dependencies` に持つ。形122 (6)）。core の中身は

1. core の名前の処理の直し
2. core の口（`AgentMessenger`・`connect`・`on`・道具と同じ名前の method）
3. MCP の server に載せる口（`attach`・ToolSet）と channel の部品の公開
4. core の公開（bun で取り込める事、型の宣言が出さない package を参照しない事）

出さない物:

- 本体（`@unagents/messenger-client`）・broker・protocol・cli（`@unagents/messenger`）・native（`client-*`）の公開。これらの版は 0.13.1 のまま。client だけは core と版を揃える為に 0.14.0 にする（形104 (2)。出さない）
- 本体・cli の core の上での作り直し（stdio の本体の分を含む）。nuxt は core の上に作り直して出す（形121・形122）
- 道具の定義の上書き（`defineMessengerTool`）、1 回だけの口、core 3 段目（規約）と `.protocol` の索引
- broker の名前の直し（`feature/name-fixes`。broker を出す版まで branch に置く）

## 版

- `packages/core`・`packages/client` の `version` を 0.14.0、`packages/core/src/version.ts`・`packages/client/src/version.ts` の `VERSION` を 0.14.0。client の devDependencies の `@unagents/messenger-core` も 0.14.0（`packages/client/test/version.test.ts` が core と client の版の一致を確かめる）。
- `packages/nuxt` の `version` を 0.14.0。dependencies は `@unagents/messenger-core` 0.14.0（普通の依存。client には頼らない。形121・形122 (6)）。
- 他の package（broker・protocol・cli・native）の版は上げない。

## 公開の口（今の時点。2026-12-02、feature/core-release）

`@unagents/messenger-core`（ESM だけ。node 20 以上・bun）:

| 入口 | 物 |
|---|---|
| `.` 値 | `AgentMessenger`、`loadProtocol`（broker に繋がずに定義を読む。`loadProtocol({ protocol | path, … })`。`repo` は `protocol` の別名。形113・決25 の段 (3)・形121 (1)）、`createMessengerClient`、`createBrokerClient`、`loadConfig`・`isLocalHost`、`resolveBroker`・`discoverBrokers`・`readConfigBrokers`・`normalizeBrokerUrl`・`rankBrokers`、`readSavedBroker`・`writeSavedBroker`、`VERSION`、`CodedError`、error の code（`ABORTED`・`BROKER_START_FAILED`・`BROKER_TOO_OLD`・`BROKER_UNREACHABLE`・`CLOSED`・`PROTOCOL_LOAD_FAILED`・`CHANNEL_UNCONFIRMED`）と `BROKER_TOO_OLD_MESSAGE`、`constants.ts` の定数（port・環境変数の名前・`PUSH_BODY_MAX_CHARS`・`pushBodyError` など） |
| `.` 型 | `AgentMessengerOptions`・`MessengerClient`・`MessengerClientOptions`・`SendResult`・`LinkState`・`LinkStateEvent`・`BrokerClient`・`BrokerInfo`・`ClientConfig`・`Env`・`ResolvedBroker`・`DiscoveredBroker`・`BrokerKind`・`Logger`・`InboundMessage`・`MessageHandler`・`Notifier`・`ToolRegistry`（公開の d.ts が参照する。形119 (3)）・`PeerState`・`ProtocolInfo`・`LoadedDefinition`（`{ name, version, ref, json, markdown }`）・`LoadProtocolOptions`（`{ protocol?, repo?, path?, name?, ref?, version?, cwd? }`。`repo` は `protocol` の別名）・`ProtocolArg`（`set_protocol` と `options.protocols` の要素。`{ protocol | repo, version?, name?, ref? }`。形121 (1)）・`WatchResponse`・`UnwatchResponse`など、protocol から写した `Peer`・`MessageMeta`・`StreamEvent` など |
| `./tools` | `TOOL_DEFS`・`INSTRUCTIONS`・`TOOLS`・`createToolRegistry`・`toolDescriptors`・`formatPeer`・`formatMessage`・`formatBrokerInfo`、型 `ToolDef`・`ToolRegistry`・`ToolResult` など |

`AgentMessenger`（feature/core-stage2 f86ce1d・feature/core-attach 09916b4 を合わせた後。形106・形107・形109）:

| 口 | 中身 |
|---|---|
| method（道具と同じ名前・13 個） | `set_name`・`set_summary`・`set_protocol`・`unset_protocol`・`set_broker`（connect の前は控えるだけ。connect の最中は終わるのを待つ）、`list_peers`・`send_message`（`await_reply` の watch の失敗は `watch: { error }`）・`send_ping`・`check_messages`・`get_protocol`・`get_broker`・`watch_peer`・`unwatch_peer`（connect の前は `NOT_CONNECTED`、close の後は `CLOSED`、古い broker は `BROKER_TOO_OLD`）。`set_protocol({ protocol })` と `options.protocols` の要素は key `protocol`（repo か local の path。`repo` は同じ意味の別名。両方渡して値が違えば error。文字列 1 つも受ける。形121 (1)）と、任意の `name`（`.protocol/protocol.json` の中の名前）と `ref`（読む git の ref。sha に固める）を受ける（形113。MCP の道具の引数は変えない）。他に `connect({ signal })`・`close()`・`state()`・`peer`・`instructions()`・`protocols()`（connect でロードした定義。`loadProtocol` と同じ形。読み直さない）、今の library の口の写し（`send`・`checkMessages`・`onMessage` など。0.15.0 で外す） |
| option `instanceId` | 1 process で複数の名前（形120 (1)）。名前ごとに 1〜400 の別の整数を渡すと、`/register` の `pid` が整数の `process.pid + instanceId × 10,000,000` になり、broker（0.13.1 以前も。broker は上げない）が全ての名前を残す。渡さない時は今のまま（同じ process の 2 つ目の登録が前の登録を外す）。pid は整数のまま。本物の pid は `pid % 10,000,000`（`list_peers` の `PID` は `20001234` の様に出る）。同じ process で同じ値を 2 つに渡すと外し合う。core の `createMessengerClient`（`.` から出る物）の option にも在る。詳しくは [protocol-and-library.md](protocol-and-library.md) |
| 出来事 | `on(name, handler)`・`off`。`message`・`push`・`ping`・`peer_down` の handler は `(event, next) => …`、`state` は `(event, next) => …`。後から足した handler が外側。`next()` を呼ばないと program が受け取った物として ack、`next()` は内側（一番内側は既定の動作）。handler が投げたら残して今の時計で配り直す。handler の中で遅れて呼んだ `next()` も待ってから ack する。attach を使う時、channel の確認の後に keep した物の配り直しで、handler が同じ id を 2 度見る事がある（channel への知らせは二度出さない。形110 (3)）。型 `MessageEventName`・`MessengerEventName`・`MessageEventHandler`・`StateEventHandler`・`DefaultEventAction` を `.` から出す |
| `attach(server, { channel?, onGiveUp?, confirm? })`・`startChannelConfirm()` | MCP の server（公式 SDK の `Server`、または同じ 4 つの member を持つ物）に道具と channel の知らせを載せる。server の connect の前、messenger の `connect()` の前に呼ぶ（後だと、それまでに届いた ping は捨てられる。messenger の connect の後の attach を code では拒まない。形114 (9)）。1 つの messenger に 1 回（2 回目と、`close()` の後は attach していなくても `ALREADY_ATTACHED`）。attach は 4 つの出来事に `(e, next) => next()` を足し、既定の動作（`setDefaultAction`）で channel に知らせる。channel の確認の前に届いた物は残し、確認の後に 1 度だけ知らせる（同じ id は二度知らせない）。attach の前に置いた `oninitialized` は包んで呼ぶ。**attach の後に `oninitialized`・tools/list・tools/call の handler を代入しない**。`close()` で attach が置いた listener・timer・`oninitialized` を外す。tools/list・tools/call の受け口（fallback）は残し、`close()` の後の tools/call は `CLOSED` を返す。`confirm`（形120 (2)）: `"initialized"`（既定。stdio の今の流れ）か `"manual"`（attach は確認を自分で送らず、呼び手が `startChannelConfirm()` で始める。道具の呼び出しの流れで確認の出来事が出る前の呼び出しは give up の数に入れない。SDK の `enableJsonResponse` では届かず 3 回で give up）。確認の前に道具が呼ばれると、確認の出来事をその呼び出しの流れ（`extra.sendNotification`）で送り直す（streamable HTTP で GET の SSE が開く前でも届く）。`startChannelConfirm()` は attach の前・channel なし・確認の後・`close()` の後は何もしない。0.14.0 は `list_changed` を出さない（ToolSet が固定。形120 (4)） |
| `tools`（ToolSet） | `list()`・`call(name, args, { signal })`・`onChange(fn)`。0.14.0 は既定の道具（TOOL_DEFS）だけ。`call` は method と同じ判定（connect の前は `NOT_CONNECTED`、close の後は `CLOSED`）を通り、取り消しの signal は道具の処理（`ctx.signal`）まで渡る。取り消した呼び出しは `CALL_CANCELLED` |
| `./channel` | `createChannelGate`・`CHANNEL_METHOD`・`confirmEvent`・`unreadEvent`・`messageEvent`・`pingEvent`・`peerDownEvent`・`CONFIRM_CONTENT`・`CONFIRM_TOOL_DESCRIPTOR`・`UNCONFIRMED_TEXT`・`TOKEN_MISMATCH_TEXT`・`UNCONFIRMED_EXIT_REASON`・`HELD_LIMIT`・`CHANNEL_UNCONFIRMED`、型 `ChannelEvent`・`ChannelGate`・`ChannelGateOptions`。足した口（形120 (2)）: `ChannelGateOptions.confirmOffered`（既定 `true`。`false` だと、道具の呼び出しの流れ（`via`）で確認の出来事が出るまでの呼び出しを数えない。`start()` は数え始めない）、gate の `call(name, args, next, via?)` の 4 つ目（確認の送り直しをその呼び出しの流れで送る関数） |
| error の code | `ABORTED`・`ALREADY_ATTACHED`・`BROKER_START_FAILED`・`BROKER_TOO_OLD`・`BROKER_UNREACHABLE`・`CALL_CANCELLED`・`CHANNEL_UNCONFIRMED`（attach の `channel: true` で、channel の確認の前に `confirm_channel` 以外の道具を呼んだ時。道具の結果だけ）・`CLOSED`・`MCP_ALREADY_CONNECTED`・`NOT_CONNECTED`・`PROTOCOL_LOAD_FAILED`（`CodedError` の `code`。道具の結果では本文の頭に `CODE: `）。他に `LIST_CHANGED_METHOD` |

`@unagents/messenger-nuxt` 0.14.0（Nuxt module。1 つの Nuxt の server = 1 つの peer。設計 6.2・UC3・UC4・形121・形122）:

| 口 | 中身 |
|---|---|
| `nuxt.config` の `messenger` | `name`・`summary`・`brokers`・`protocols`（`[{ protocol, version?, name?, ref? }]`。`repo` は `protocol` の別名）・`autoStartBroker`。connect の前の `set_name`・`set_summary`・`set_protocol` に当たり、module が 1 回だけ `connect()` する。prerender（`nitro-prerender`）では connect しない |
| `useMessenger()` | この Nitro の process の core の `AgentMessenger`（`on`・`off`・`state`・道具と同じ名前の method など）。broker と話す method は module の connect を待つ。`close()` は Nitro の close と同じ後始末（relay を外し、store を空にする）を通す |
| `useMessenger().ready()` | module の `connect()` の結果。繋がれば resolve、失敗すれば code つきの error で reject |
| hook `messenger:message` | `message`・`push`・`ping`・`peer_down` を受ける（listener が無い時は既定の動作に回す） |
| 写しの口（0.14.x だけ。0.15.0 で外す） | `send`・`ping`・`listPeers`・`setName`・`setSummary`・`checkMessages`・`setProtocol`・`unsetProtocol`・`getProtocol`・`getBroker`・`setBroker`（0.13 の引数と返り値） |
| MCP（`@nuxtjs/mcp-toolkit` が在る時） | `/mcp` に core の ToolSet の道具を写す。messenger が無い時は `NOT_CONNECTED`、close の後は `CLOSED` |

## 互換

- core 0.14.0 は 0.13 以降の broker が要る。0.12 の broker（`/events` が無い）では `connect` が `BROKER_TOO_OLD` で失敗する（形6・8.3）。`core-release-check` で公開済みの broker 0.12.4 に対して確かめる。発見では古い broker を飛ばし、新しい broker が在ればそちらへ繋ぐ（[直した事](#直した事)）。
- protocol は出さない。core 0.14 で protocol に足した値（`NAME_PENDING`・`NAME_TAKEN`・`NAME_PENDING_RETRY_MS`）と型は、build で core の dist の js と d.ts に写す（形104 (1)）。core の `dependencies` は空。
- CJS は出さない（形104 (3)）。

## 直した事

- bun の発見（UDP。形101）: bun では、閉じた宛先への send の error（ECONNREFUSED）が次の別の宛先への send で返り、その packet が落ちる。発見の送信（client の発見、broker の announce・probe・responder の返信）は、ECONNREFUSED が続く間は同じ宛先へ送り直す（上限は 1 回の呼び出しの中の宛先の数）。node の動きは変えない。0.13.1 からの不具合。test は `packages/core/test/discovery-refused.test.ts`・`packages/broker/test/discovery-refused.test.ts`、実機の確かめは `scripts/bun-udp-discovery.ts`。
- 発見で古い broker を飛ばす（形120 (3)）: broker を指名していない時の発見で、`/health` の `features` に `events` が無い broker（0.12 以前。例: bantou の server 0.9.x が中で立てる broker 0.10.0）に当たったら、log に 1 行（`discovery: skipped old broker <URL> (<id>; no events in /health features)`）出して次の候補へ進む。全ての候補が古い時だけ、今のまま `BROKER_TOO_OLD`（log に `discovery: every broker found is old ...`）。起動の後の再解決（形98・形100）でも同じ。`/health` が答えない候補は古いと見なさず、今のまま選ぶ。broker を指名した時（下の 3 つの手と、保存した選び）は飛ばさず、古ければ今のまま `BROKER_TOO_OLD`。古い broker しか無い時は手元の broker（fallback）を起こさない（見つかった broker の `/health` が答えるので、形54 の「見つからず手元にも届かない時」に当たらない）。test は `packages/core/test/discovery-skip-old.test.ts`。
  - broker を指名する手: (1) env の `AGENT_MESSENGER_HOST`（と `AGENT_MESSENGER_PORT`）、(2) `options.brokers`（書いた順に試し、`/health` が通った最初の物。全て通らない時は下の「指した broker に届かない」のとおり `BROKER_UNREACHABLE`）、(3) connect の前の `set_broker(url)`。
- 指した broker に届かない（形122 (2)・7 章の外装の一致の表）: `options.brokers` の broker が全て届かない時、発見・手元（`127.0.0.1`）へ進んで別の broker に黙って繋いでいた。今は library（`AgentMessenger`・`createMessengerClient`）の `connect()` が `BROKER_UNREACHABLE` で reject する（発見の宛先に生きた broker が在っても繋がない）。`AGENT_MESSENGER_HOST` と connect の前の `set_broker` は前から発見をせず `BROKER_UNREACHABLE`（test で確かめた）。起動の後の再解決でも、`options.brokers` が全て落ちている間は発見へ移らず試し直す。指名しない時（`options.brokers` が無いか空）は今のまま発見 → 手元。手元の broker を起こす条件（stdio の本体だけ）は変えない。library で `autoStartBroker: true` と `options.brokers` に届かない `127.0.0.1` を渡した時も、手元の broker を起こさず `BROKER_UNREACHABLE` になる。`AGENT_MESSENGER_HOST=127.0.0.1` が届かない時も同じく、library と nuxt は `autoStartBroker: true` でも手元の broker を起こさず `BROKER_UNREACHABLE`（前は起こしていた。形123 (5)。stdio の本体は今のまま起こす。UC5）。test は `packages/core/test/designated-broker.test.ts` と nuxt の e2e `packages/nuxt/test/e2e/dev.test.ts`。引数なしの `set_broker()` も、`options.brokers` が全て届かなければ `BROKER_UNREACHABLE`（文の終わりに `; still connected to <今の broker>`）で失敗し、今の broker のまま。test は `packages/core/test/designated-broker.test.ts`。
- 指した broker の細部（形123）: (2) 取り込む側が code で渡した `options.brokers`（空でない）は、保存した選び（`client.json`）より先に試し、全て届かなければ `client.json` の broker に移らず `BROKER_UNREACHABLE`（host に残った別の session の選びに負けない）。`options.brokers` を渡さない時と stdio の本体の順は変えない。(3) connect の前の `set_broker` で指した broker が起動の後に落ちても、猶予の後に指定を外して発見や `127.0.0.1` へ移らず、同じ broker に試し直す（前は猶予の後に外れて解決し直していた。connect の後の `set_broker(url)` と引数なしの `set_broker()` は変えない）。(6) connect の前の `set_broker("host:port")` を `http://host:port` に正規化する（前は connect が `TypeError: Invalid URL` で失敗した。connect の後は前から正規化）。 (8) connect に失敗して idle に戻った後に connect の前の `set_broker` を呼び直すと、次の connect はその新しい値で指す（前は最初の connect の前に指した値のままだった）。(9) connect の前の `set_broker` で `127.0.0.1` を指した時も、`autoStartBroker: true` でも手元の broker を起こさず `BROKER_UNREACHABLE`（猶予の後の試し直しでも起こさない。前は手元の broker を起こし得た）。test は `packages/client/test/set-broker.test.ts` の「named broker (形123)」と `packages/core/test/designated-broker.test.ts`。
- 道具の登録の前の文（形122 (5)）: broker に登録する前に道具を呼んだ時の error の結果の文を、`Not registered with broker yet` から `NOT_CONNECTED: not registered with the broker yet` に変えた（method の connect の前と同じ code）。文を見て判じている取り込む側は直す。
- stdio の本体（`messenger-client`）の道具も同じ: 登録の前に呼んだ時の文は `NOT_CONNECTED: not registered with the broker yet` になる。core の今の library の口の写し（`send` など）と protocol の口が登録の前に投げる error も、code の無い `Not registered with broker yet` から `NOT_CONNECTED` の `CodedError`（同じ文）に変えた。nuxt の `/mcp` の道具も messenger が無い時はこの文を返す（close の後は `CLOSED: messenger closed`）。
- 1 process で複数の名前（形120 (1)）: 同じ process の 2 つ目の登録が前の登録を外していた。option `instanceId`（1〜400 の整数。名前ごとに呼び手が重ならない様に振る）で、名前ごとに別の登録として broker に残る（上の「公開の口」の `instanceId` の行）。test は `packages/core/test/multi-name.test.ts`・`packages/client/test/multi-name-real.test.ts`・`packages/client/test/attach-http-real.test.ts` の 2 session の場面、実機の確かめは `scripts/core-release-check.mjs` の段。
- streamable HTTP の channel の確認（形120 (2)）: `initialized` の直後の確認が GET の SSE の前で捨てられていた。attach の `confirm: "manual"` と `startChannelConfirm()` を足し、確認の前の道具の呼び出しでは確認をその呼び出しの流れ（`extra.sendNotification`）で送り直す（[protocol-and-library.md](protocol-and-library.md) の streamable HTTP の節）。test は `packages/client/test/attach-http-real.test.ts`。
- 解決の世代（形100）: 古くなった・止めた再解決は、その場で抜けて古い結果で登録しない。形105（起動の失敗で再解決を止める）は feature/core-stage2 の残り（S2-6 まで）の merge の後に入る。

## 既知の事

- `undoStart` の `/unregister` は今の broker へ送る。再解決で行き先が変わった後に起動が失敗すると、古い broker に古い id が残り得る（引き金が unknown peer なら古い broker は既にその id を忘れている）。登録した broker の URL へ送り直す事はしない（形110 (4)）。
- 既定の `confirm: "initialized"` のまま streamable HTTP で使うと、最初の確認が捨てられるので、give up までの猶予が stdio より 1 回少ない（既定から HTTP と stdio を見分けられない。HTTP は `confirm: "manual"` を勧める。形120 (2)）。
- `confirm: "manual"` で、取り消された道具の呼び出しでも give up の数え始めが起き得る。取り消された呼び出しでは SDK の `extra.sendNotification` が何も送らずに正常に返るので、確認が届いていないのに届いた物と見る（`packages/core/src/channel.ts:240`・`packages/core/src/attach.ts:244`）。0.14.x で直す。
- protocol の `Peer.pid` の説明（`packages/protocol/src/http.ts:25`）が「Client process id.」のまま。`instanceId` を渡した時は `process.pid + instanceId × 10,000,000` の値になる（形120 (1)）。この型は core の公開の d.ts にも写る（形104 (1)）。注釈の文は 0.14.0 では変えず、0.14.x で直す。
- 取り消しの signal は道具の処理（`ctx.signal`）まで渡り、broker への post までは渡らない（形112 (3)）。
- 前の peer が close せずに居なくなり、同じ名前で起き直した時、前の peer の heartbeat が切れるまで、その名前宛ての送信が `Failed to send: Name "…" is ambiguous: …` の素の `Error`（`code` が無い）で失敗する（同じ名前の解決を通る `watch_peer` と `await_reply` の watch も同じ様に失敗し得る）。broker 0.13.1 の動き（`packages/broker/src/handlers.ts`）。broker の名前の直しは 0.14.0 の外（形119 (4)）。
- 公開の d.ts に `@internal` と書いた名前（`onBrokerSwitch` など）が見える。使わない事（版の間で変わり得る）。
- `AgentMessenger` の `connect()` の `BROKER_TOO_OLD` の error の文は英語（`BROKER_TOO_OLD: broker at … does not serve /events (upgrade it)`）、定数 `BROKER_TOO_OLD_MESSAGE` は日本語（`broker が古い（/events が無い）。broker を上げよ`）。`createMessengerClient` の道では文に `BROKER_TOO_OLD_MESSAGE` が入る。文でなく `code`（`BROKER_TOO_OLD`）で見分ける。
- library（`AgentMessenger`・`createMessengerClient`）でも、既定の log は `[agent-messenger] …` を stderr（`console.error`）に出す。止める・差し替える時は option の `log` を渡す。
- broker の切替の carryOver の最中の狭い順序（handler が終わって ack の post を待つ間に carryOver が進む）で、同じ message を `check_messages` が 2 度返し得る。前から在る動き。誤った ack（新しい broker の同じ id への ack）は起きない（M7 の判断 1、形120 (6)）。

## 確かめ方

```sh
npm ci --prefer-offline --no-audit --no-fund
npm run build -w packages/protocol && npm run build -w packages/core
node scripts/core-release-check.mjs
node scripts/nuxt-release-check.mjs
```

nuxt module の確かめ（`scripts/nuxt-release-check.mjs`。中身は `docs/nuxt-release.md`）: core と nuxt の tarball を空の Nuxt 4 app に入れ、`nuxi typecheck`・`nuxi build` の出力を node と bun で起こして公開済みの broker 0.13.1 と送受信し、届かない broker では exit 1 と `BROKER_UNREACHABLE` になる事を確かめる。全部 PASS で `NUXT RELEASE CHECK OK`。

core の確かめ: tarball の中身（依存が無い事、`node:*` と自分の file だけを import する事）、node（ESM）と tsc strict での利用、bun の import と `bun build --compile`、公開済みの broker 0.13.1 での connect・登録・送受信、0.12.4 での `BROKER_TOO_OLD`、公開済みの broker 0.10.0 と 0.13.1 を両方立てて発見の宛先（`AGENT_MESSENGER_DISCOVERY_TARGETS`）を 0.10.0 → 0.13.1 の順にした時に 0.10.0 を飛ばして 0.13.1 に繋がる事（node と bun）、指名した 0.10.0 での `BROKER_TOO_OLD` を確かめる（形120 (3)）。port は `CORE_CHECK_PORT`（既定 29911）から +4 まで。全部 PASS で `CORE RELEASE CHECK OK`。Ctrl-C（SIGINT）・SIGTERM で止めても、起こした broker と app を止め、一時物を消す（npm install・tsc などの同期の手順の最中は、その手順が終わってから）。

## 公開の手順（利用者の承認の後）

1. 上の確かめ方（`core-release-check` と `nuxt-release-check`）を流し、全部 PASS。client・broker・core の vitest（client の golden を含む）・typecheck・`node scripts/e2e-mcp.mjs --no-native` も通っている事。
2. 利用者の承認を取る。
3. `cd packages/core && npm publish --access public`、続けて `cd packages/nuxt && npm publish --access public`（core と nuxt。nuxt は core 0.14.0 に依るので core の後。他の package は publish しない）。
4. `npm view @unagents/messenger-core@0.14.0` と、空の project への `npm install @unagents/messenger-core@0.14.0` で確かめる。
