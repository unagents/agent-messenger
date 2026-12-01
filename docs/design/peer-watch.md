# 待ちの帳簿（peer watch）

## 1. 仕様（broker / protocol）

broker は「誰が誰からの返答を待っているか」を帳簿に持ち、待たれている相手が一覧から消えた時点で、待っている側に知らせを 1 件入れる。

### 1.1 route

既存の POST route と同じ作法（同じ認証、同じ error の形）。route 名は `WATCH_ROUTES`（`packages/protocol/src/constants.ts`）、型は `WatchRouteMap`（`packages/protocol/src/http.ts`）。

| route | request | response |
|---|---|---|
| `POST /watch` | `{ id: 待つ側の peer id, target: 相手の peer id か名前 }` | `{ ok: true, target_id, target_name }` |
| `POST /unwatch` | `{ id, target }` | `{ ok: true, removed: 件数 }` |

- `/watch` の `target` は `/send-message` の `to` と同じ解決をする。相手が居ない時・名前が複数に当たる時は `/send-message` と同じ error（`{ ok: false, error }`）。`id` が自 broker に登録した peer でない時は `{ ok: false, error: "unknown peer" }`。`target` が `id` 自身に当たる時は `{ ok: false, error: "cannot watch yourself" }`（自分は待てない。自分宛ての message は他の組に影響しない）。
- `/unwatch` の `target` は id、または今の一覧に居る peer の名前。該当が無くても `{ ok: true, removed: 0 }`。

### 1.2 帳簿

- `(待つ側 id, 相手 id)` の組の集合。同じ組の登録は 1 件にまとめる。
- `broker.json` の `watches` に、message と同じ仕組み（debounce 付きの snapshot）で保存する。空の時は項目ごと省く。
- 保存 file を読む時、待つ側か相手が peers に居ない組は捨てる。

### 1.3 帳簿から消える時

- a. 相手から待つ側への通常の message（`mode` が `"ping"` 以外）が broker に届いた時（返答が来た）。`/send-message` と、mesh で転送されて来た message の両方。知らせは出さない。
- b. `/unwatch` された時。知らせは出さない。
- c. 待つ側が一覧から消えた時。知らせは出さない。
- d. 相手が一覧から消えた時。待つ側に知らせを 1 件入れてから消す。待つ側も同時に消える時は入れない。

### 1.4 d の知らせ

待つ側の message の列に、ping と同じ作りの message を 1 件入れる。

- `mode`: `"peer_down"`（`PEER_DOWN_MODE`）
- `from_id` / `from_name`: 消えた相手の id と名前（`Message` に host の項目は無い）
- `text`: JSON 文字列 `PeerDownNotice` = `{ "reason": "timeout" | "unregistered" | "disconnected", "target_id", "target_name", "last_seen" }`
- `reason`:
  - `"disconnected"`: 相手の `/events` の接続が切れた時（次の版、[channel-push.md](channel-push.md) 3.2・3.3）。即時に知らせる。`/events` を張らない 0.12 系の client は今までどおり `"timeout"`（60〜90 秒）で知らせる。
  - `"timeout"`: heartbeat の途絶で掃除された時（`cleanStalePeers`）。mesh の複製が、元の broker の同期の一覧から外れた時・同期が途絶えた時もこれ。
  - `"unregistered"`: 相手が `/unregister` した時。同じ pid・hostname の `/register` で古い登録が置き換えられた時もこれ。

相手が同じ名前・同じ id で登録し直しても、消えた時点で知らせ済みなので帳簿は戻さない。

### 1.5 mesh

相手が別の broker に居る（自 broker に複製として居る）場合も `/watch` できる。同期でその相手が一覧から外れた時、または元の broker の同期が途絶えて複製が掃除された時に d を行う。待つ側は自 broker に登録した peer に限る。

### 1.6 今の版の限り

- 待つ側の client が登録し直して id が変わると、古い id の待受は c で消える。張り直しは client がする事で、今の版の client は自動で張り直さない。
- 相手の session が別の broker に移った時、待つ側の broker が気付く経路によって `reason` は `"timeout"`（複製が同期から外れた・同期が途絶えた）にも `"unregistered"`（同じ pid・hostname の登録で置き換えられた）にもなり得る。
- fallback broker から relay された message（`/relay-messages`）は、a の返答の判定に使わない（帳簿から消さない）。
