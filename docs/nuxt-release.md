# @unagents/messenger-nuxt の公開前の確かめ

`scripts/nuxt-release-check.mjs` は、nuxt module を取り込む側が npm から入れるのと同じ形（tarball を空の Nuxt 4 app に入れる）で確かめる（設計 core-module 形121・形122 (7)、決定 UC3・UC4）。

npm の注記: npm 11.6.0 より前では npm の不具合（https://github.com/npm/cli/issues/8261）で `Cannot read properties of null (reading 'edgesOut')` になり Nuxt が入らない事がある（203 の実測: npm 10.9.4〜10.9.11・11.0〜11.5.2 で nuxt@4.5.2 が入らず、npm 11.6.0 以上で入る）。npm 11.6 以上で入れる（`npx npm@11 install` でも可）。bun でも入る。

## 流し方

```sh
npm ci
npm run build
node scripts/nuxt-release-check.mjs
```

- 結果は `PASS` / `FAIL` の行と、最後の `NUXT RELEASE CHECK OK|FAILED: N passed, M failed`。FAIL が 1 つでもあれば exit 1。
- 一時物は `.nuxt-release-check/`（HOME・TMPDIR・tarball・app・bun・broker）に置き、終わりに消す。残すなら `NUXT_CHECK_KEEP=1`。
- 環境変数: `NUXT_CHECK_PORT`（broker、既定 29931。PORT+1 = Nuxt server、PORT+5 = 届かない broker）、`NUXT_CHECK_BUN`（bun の path。無ければ npm で作業 dir に入れる）、`npm_config_cache`。79xx には触らず、発見は off。

## 段

1. `npm pack` packages/core と packages/nuxt（0.14.0）。
2. 空の Nuxt 4 app に 2 つの tarball を入れる。npm で入らなければ訳を INFO に出し、bun install で入れる。
   - npm 10.9.7 では nuxt@4.5.2 そのものの install が arborist の `Cannot read properties of null (reading 'edgesOut')` で落ちる（tarball の有無に関わらない）。その時は bun install。
   - npm 11.6 以上なら npm でも入る。手元の npm が古い時は `npx npm@11 install` で入れる（11.6.0 より前の npm の不具合。上の注記）。
   - nuxt の tarball の dist の bare import が全て dependencies / peerDependencies に宣言されている事も確かめる（作業 dir が monorepo の中にあり、親の node_modules が宣言漏れを隠すため）。nitropack・@nuxt/schema は host の nuxt が持つ物として INFO に出す。
   - bun は nuxt module の依存 `@unagents/messenger-core@0.14.0` を registry に取りに行き 404 になるので、`overrides` で core の tarball を指す。core 0.14.0 を npm に公開した後は取り込む側に overrides は要らない。
3. app は利用者の形: nuxt.config の `messenger: { name, brokers: [<broker>], protocols: [{ protocol: './protocol' }] }`、server plugin の `useMessenger().on('message', (e, next) => …)`、route の `await useMessenger().send_message({ to, message })`。
4. `nuxi typecheck`（strict）が通る事。わざと誤った 3 行（useMessenger の引数、nuxt.config の `messenger.brokers`、on の handler）で、それぞれの行・桁に error TS2322 が出る事。
5. `nuxi build`（preset node-server）の出力を node と bun で起こし、npm の broker 0.13.1 に対して: core の tarball の AgentMessenger が route から送った物を受ける、server の m.on が peer から送った物を受ける、`list_peers({ protocol })` に server が出る、SIGTERM の後 broker から server が消える。
6. `NUXT_MESSENGER_BROKERS` で届かない URL だけを指すと、server が exit 1 で止まり log に `BROKER_UNREACHABLE`（node・bun）。
