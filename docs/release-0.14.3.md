# リリース 0.14.3（protocol・broker・core・nuxt）

0.14.2 の後の直し（知らせの重複・名前の繋ぎ直し・test の片付け）。出す物: protocol・broker・core・nuxt の 0.14.3。client（stdio）・native 2 種・cli は出さない（0.13 以降の stdio の client は公開しない決定）。master への取り込み・tag・publish はまだしていない。

## 公開の承認

- 2026-12-12 利用者の承諾。返事「B」（native 版を作ってから出す）。

## 出す物と版

- 土台: release/0.14.3（48b0a97）+ version を上げる commit。
- protocol 0.14.3（`Message.from_hostname?` の追加）、broker 0.14.3（sendMessage で送り手の host を残す、名前の繋ぎ直し・lastReq/streamOpen の掃除）、core 0.14.3（inbox の retryWait、通知の重複、README）、nuxt 0.14.3（core 0.14.3 に依る）。
- 依存: broker・core の protocol、nuxt の core・broker（dev）、cli の protocol（workspace を指す）を `"0.14.3"`。lock file を合わせた。
- client は test（core の VERSION と一致を見る）のため package.json・`version.ts` を 0.14.3 にしたが、出さない。native 2 種と cli の version は変えない。

## tarball（`npm pack`、shasum は sha1）

- protocol: unagents-messenger-protocol-0.14.3.tgz、7d08ab4408e802708a42794e4fc8ed4f5ea72381（file 4）
- broker: unagents-messenger-broker-0.14.3.tgz、2166a533aaba322707bd443978c4ffd7b54e34a2（file 8）
- core: unagents-messenger-core-0.14.3.tgz、45e06aa84d0caf7b3a37cc0a19de82ed04fabeaa（file 19）
- nuxt: unagents-messenger-nuxt-0.14.3.tgz、55be15ec77339c74b2341dcf3285bc515112357a（file 21）
- 置き場: w-c13a5506e2/pack143/

## 直した事

- A: 送り手が登録を外した後の知らせに送り手の host が無い件（broker が `from_hostname` を残す）。(a) 同じ #id の知らせの重複と (c) 自分宛て 1 通は、0.14 の線では再現しない（`exclusive()` で直列）。原因は 0.12.4 client の poll が直列でない事（0.12.5 で直す）。
- C: (a) 0.13 以降の client が /events を張り直している間に名前を取られる件、(b) `movePeer`・mesh で lastReq・streamOpen が消えない件、(d) core の inbox.ts の retryWait が broker の切り替え中に失敗した id を足し、受け取りが最大 30 秒止まる件。
- D: 2 台の mesh で残した message の渡し方の test（mesh-held.test.ts）。broker の src は変えていない。転送で id・送った時刻・本文・送り手の id が保たれる事を確認。
- E: test が /tmp に残す物の後始末、揺れる test の port の直し、toCoded の comment、feature/e2e-matrix の取り込み、openspec の 2.4・2.6・4.1・5.4（core の README の知らせの節）。

## 直さなかった事と既知の事

- 古い client（0.12.x・0.13.x）の「Registered as peer undefined」は今回も直さない（案 1 は次に protocol を変える時の候補）。
- vitest・vite の ssr cache が /tmp に出る。
- mesh3 の「takeover on B」が揺れる（土台由来）。
- e2e の fallback の scene が 127.0.0.1:8009 を使う。
- native は作っていない。
- 0.14.1 R1 の「情報 5 つ」の元の記録は見つからなかった（閉じた）。
- 0.14.2 の既知の事 (a)〜(h) のうち、(f)・(g) は C で直した。他は変わらない。

## 確かめ（release/0.14.3、linux-x64）

- `npm run build`・`npm run typecheck`: 通った（エラー 0）。
- test: protocol 44、core 113、client 431、broker 225、nuxt 78、cli 36。全て通った。
- `node scripts/e2e-mcp.mjs --no-native`: 103 passed, 0 failed。
- 203（host proA1706、bun 1.4.2）での実測。数は release/0.14.3 の 48b0a97 で取った物（fefe0c1 との差は version と記録だけ）。
  - e2e(bun): 103 passed, 0 failed（`E2E_RUNTIME_BIN=<bun> node scripts/e2e-mcp.mjs --no-native`）。
  - nuxt の e2e: 14 passed（`E2E_BUN=<bun> E2E_RUNTIME_BIN=<bun> npx vitest run -c vitest.e2e.config.ts`。E2E_BUN が無いと 11 passed・3 skipped）。
  - core-release-check: 39 / 0。
  - nuxt-release-check: 30 / 0（`NUXT_CHECK_BUN=<bun>`）。
- 版をまたいだ確かめ（broker は 48b0a97、client は 0.12.5 の 52acc6c の JS 版）: pull の 3 通で知らせが毎回 1 回だけ出た。送り手が登録を外した後の知らせにも host が付いた。受け手を止めて 2 秒後に同じ名前で起こし直すと、残した未読が届いた。
- 独立 review: R1（202）と R2（203）とも要修正 0。R2 は別の host で npm pack し、tarball の sha1 6 つが記録と一致した。

## 出し方（承認は未。承認後に行う）

- 出す順は docs/development.md の順に合わせ、protocol → core → broker → nuxt。
  - `npm publish <tarball>` を 1 つずつ行う（tarball は上の 4 つ）。
- tag は付けない。`latest` が 0.14.2 から 0.14.3 に進む。
- 出した後の確かめ（4 つとも）:
  - `npm view <名> dist-tags`（latest が 0.14.3）
  - `npm view <名>@0.14.3 dist.shasum`（上の shasum と一致）
  - 名は @unagents/messenger-protocol、-core、-broker、-nuxt。

## 戻し方

- dist-tag を前の版に付け直す: `npm dist-tag add <名>@0.14.2 latest`（4 つとも）。
- `npm unpublish` は registry の決まり（72 時間の制限など）に従う。原則は使わず、`npm deprecate <名>@0.14.3 "<訳>"` で知らせる。
- 202 の常設 broker を戻す時: systemd の user unit の `AGENT_MESSENGER_BROKER_SPEC` を前の版（0.14.2）にして、`systemctl --user daemon-reload` と `systemctl --user restart agent-messenger-broker.service` を行う。

## 公開の結果

- 2026-12-12 23:44Z に利用者の Mac から user tamamushi で publish した。23:49Z に registry に現れた。Mac の npm は 8.11.0。OTP は求められなかった。
- protocol・core・broker・nuxt（@unagents/messenger-）の 4 つとも exit 0。registry の dist.shasum が記録の sha1 と一致した。
- tag なしで出したので、4 つとも latest が 0.14.3 になった。protocol と broker の release-0.12 は 0.12.4 のまま。
