# リリース 0.14.0（@unagents/messenger-core だけを出す）

0.14.0 は `@unagents/messenger-core` だけを npm に出す。設計の正本は core-module の 20-open-and-settled の形102（範囲）・形104（公開の形）。確かめ方と公開の細部は [core-release.md](core-release.md)。公開（`npm publish`）は利用者の承認の後。

## 範囲（形102）

出す物: `@unagents/messenger-core` 0.14.0。中身は

1. core の名前の処理の直し
2. core の口（`AgentMessenger`・`connect`・`on`・道具と同じ名前の method）
3. MCP の server に載せる口（`attach`・ToolSet）と channel の部品の公開
4. core の公開（bun で取り込める事、型の宣言が出さない package を参照しない事）

出さない物:

- 本体（`@unagents/messenger-client`）・broker・protocol・nuxt・cli（`@unagents/messenger`）・native（`client-*`）の公開。これらの版は 0.13.1 のまま。client だけは core と版を揃える為に 0.14.0 にする（形104 (2)。出さない）
- 本体・nuxt・cli の core の上での作り直し（stdio の本体の分を含む）
- 道具の定義の上書き（`defineMessengerTool`）、1 回だけの口、core 3 段目（規約）と `.protocol` の索引
- broker の名前の直し（`feature/name-fixes`。broker を出す版まで branch に置く）

## 版

- `packages/core`・`packages/client` の `version` を 0.14.0、`packages/core/src/version.ts`・`packages/client/src/version.ts` の `VERSION` を 0.14.0。client の devDependencies の `@unagents/messenger-core` も 0.14.0（`packages/client/test/version.test.ts` が core と client の版の一致を確かめる）。
- nuxt の dependencies の `@unagents/messenger-client` も 0.14.0 に揃えた（nuxt の版は 0.13.1 のまま。揃えないと nuxt が workspace の client でなく npm の 0.13.1 を入れる為）。
- 他の package（broker・protocol・nuxt・cli・native）の版は上げない。

## 公開の口（今の時点。2026-12-02、feature/core-release）

`@unagents/messenger-core`（ESM だけ。node 20 以上・bun）:

| 入口 | 物 |
|---|---|
| `.` 値 | `AgentMessenger`、`createMessengerClient`、`createBrokerClient`、`loadConfig`・`isLocalHost`、`resolveBroker`・`discoverBrokers`・`readConfigBrokers`・`normalizeBrokerUrl`・`rankBrokers`、`readSavedBroker`・`writeSavedBroker`、`VERSION`、`CodedError`、error の code（`ABORTED`・`BROKER_START_FAILED`・`BROKER_TOO_OLD`・`BROKER_UNREACHABLE`・`CLOSED`・`PROTOCOL_LOAD_FAILED`）と `BROKER_TOO_OLD_MESSAGE`、`constants.ts` の定数（port・環境変数の名前・`PUSH_BODY_MAX_CHARS`・`pushBodyError` など） |
| `.` 型 | `AgentMessengerOptions`・`MessengerClient`・`MessengerClientOptions`・`SendResult`・`LinkState`・`LinkStateEvent`・`BrokerClient`・`BrokerInfo`・`ClientConfig`・`Env`・`ResolvedBroker`・`DiscoveredBroker`・`BrokerKind`・`Logger`・`InboundMessage`・`MessageHandler`・`PeerState`・`ProtocolInfo` など、protocol から写した `Peer`・`MessageMeta`・`StreamEvent` など |
| `./tools` | `TOOL_DEFS`・`INSTRUCTIONS`・`TOOLS`・`createToolRegistry`・`toolDescriptors`・`formatPeer`・`formatMessage`・`formatBrokerInfo`、型 `ToolDef`・`ToolRegistry`・`ToolResult` など |

後で埋める欄（並行の作業の merge の後）:

- `AgentMessenger` の method（道具と同じ名前）: （feature/core-stage2 の S2-6（8a3fda8）の merge の後に書く）
- 出来事（`on` の message・push・ping・peer_down、`next()`）: （同上）
- `attach`・ToolSet・channel の部品: （feature/core-attach の merge の後に書く）

## 互換

- core 0.14.0 は 0.13 以降の broker が要る。0.12 の broker（`/events` が無い）では `connect` が `BROKER_TOO_OLD` で失敗する（形6・8.3）。`core-release-check` で公開済みの broker 0.12.4 に対して確かめる。
- protocol は出さない。core 0.14 で protocol に足した値（`NAME_PENDING`・`NAME_TAKEN`・`NAME_PENDING_RETRY_MS`）と型は、build で core の dist の js と d.ts に写す（形104 (1)）。core の `dependencies` は空。
- CJS は出さない（形104 (3)）。

## 直した事

- bun の発見（UDP。形101）: bun では、閉じた宛先への send の error（ECONNREFUSED）が次の別の宛先への send で返り、その packet が落ちる。発見の送信（client の発見、broker の announce・probe・responder の返信）は、ECONNREFUSED が続く間は同じ宛先へ送り直す（上限は 1 回の呼び出しの中の宛先の数）。node の動きは変えない。0.13.1 からの不具合。test は `packages/core/test/discovery-refused.test.ts`・`packages/broker/test/discovery-refused.test.ts`、実機の確かめは `scripts/bun-udp-discovery.ts`。
- 解決の世代（形100）: 古くなった・止めた再解決は、その場で抜けて古い結果で登録しない。形105（起動の失敗で再解決を止める）は feature/core-stage2 の残り（S2-6 まで）の merge の後に入る。

## 確かめ方

```sh
npm ci --prefer-offline --no-audit --no-fund
npm run build -w packages/protocol && npm run build -w packages/core
node scripts/core-release-check.mjs
```

tarball の中身（依存が無い事、`node:*` と自分の file だけを import する事）、node（ESM）と tsc strict での利用、bun の import と `bun build --compile`、公開済みの broker 0.13.1 での connect・登録・送受信、0.12.4 での `BROKER_TOO_OLD` を確かめる。全部 PASS で `CORE RELEASE CHECK OK`。Ctrl-C（SIGINT）・SIGTERM で止めても、起こした broker と app を止め、一時物を消す（npm install・tsc などの同期の手順の最中は、その手順が終わってから）。

## 公開の手順（利用者の承認の後）

1. 上の確かめ方を流し、全部 PASS。client・broker・core の vitest（client の golden を含む）・typecheck・`node scripts/e2e-mcp.mjs --no-native` も通っている事。
2. 利用者の承認を取る。
3. `cd packages/core && npm publish --access public`（core だけ。他の package は publish しない）。
4. `npm view @unagents/messenger-core@0.14.0` と、空の project への `npm install @unagents/messenger-core@0.14.0` で確かめる。
