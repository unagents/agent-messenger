# @unagents/messenger-core の公開の手順と確かめ方

0.14.0 は `@unagents/messenger-core` と `@unagents/messenger-nuxt` 0.14.0 を一緒に npm に出す（設計 core-module 20-open-and-settled の形102・形121・形122 (6)。
nuxt は core 0.14.0 に普通の依存として頼る）。本体（client）・broker・protocol・cli は出さない。公開（`npm publish`）は利用者の承認の後。

## 公開の形

- `packages/core/package.json`: ESM だけ（`exports` の `.` と `./tools` と `./channel`、各 `types` と `import`）。`files` は `dist`。
  `dependencies` は空。`@unagents/messenger-protocol` は devDependency（build の時だけ）。
- build（unbuild。`packages/core/build.config.ts`）は protocol を workspace の source（`packages/protocol/src`）から
  alias で取り込み、js と d.ts の中に写す（`inlineDependencies`）。出来た `dist` は `node:*` と自分の file しか import しない。
- 依存の一覧（2026-12-02 実測。b8e11c9）: core の src が protocol から使う物のうち、型は全て d.ts に写され、値は
  `NAME_PENDING`・`NAME_TAKEN`・`NAME_PENDING_RETRY_MS`。この 3 つは公開済みの protocol 0.13.1 に無い（0.14 で足した物）が、
  build で js に写すので、出す tarball は protocol に依存しない。protocol を出す必要は無い。
- CJS は出さない（`require()` は `ERR_PACKAGE_PATH_NOT_EXPORTED`）。node 20 以上・bun で ESM として使う。
- 0.13 以降の broker が要る。0.12 の broker では `connect` が `BROKER_TOO_OLD` で失敗する（設計 8.3）。

## 確かめ方（公開の前に毎回）

```sh
npm ci --prefer-offline --no-audit --no-fund
npm run build -w packages/protocol && npm run build -w packages/core
node scripts/core-release-check.mjs
```

`scripts/core-release-check.mjs` が行う事（全部 PASS で `CORE RELEASE CHECK OK`）:

1. `npm pack` した tarball の package.json に dependencies・peerDependencies が無く、js と d.ts が `node:*` と自分の
   file しか import せず、d.ts が workspace の path・protocol の package を参照しない。
2. 空の project に tarball を入れ、node（ESM）で import でき、tsc（strict・NodeNext・skipLibCheck false）で利用者の
   file が通る。
3. bun（作業 dir に npm で入れる。`CORE_CHECK_BUN` で指定も可）で import でき、`bun build --compile` で取り込める。
4. npm の公開済みの broker 0.13.1 を起こし、node と bun の binary の両方で、tarball の `AgentMessenger` 2 つが
   connect・名前で登録・`listPeers` で互いを見る・名前で送って受け取る。
5. 公開済みの broker 0.12.4 で `connect` が `BROKER_TOO_OLD` で失敗する。

一時物は全て `.core-release-check/`（HOME・TMPDIR・tarball・空の project・bun・broker）に置き、終わりに消す
（`CORE_CHECK_KEEP=1` で残す）。npm の cache は `npm_config_cache` が在ればそれ、無ければ `.core-release-check/npmcache`。
port は `CORE_CHECK_PORT`（既定 29911。常設の 79xx を避ける）。起こした broker は終わりに SIGTERM で止める。

nuxt module（`@unagents/messenger-nuxt` 0.14.0。core と一緒に出す）の公開前の確かめは `node scripts/nuxt-release-check.mjs`
（全部 PASS で `NUXT RELEASE CHECK OK`）。中身と流し方は `docs/nuxt-release.md`。

## 版を上げる時に変える所（0.14.0）

- `packages/core/package.json` の `version`。
- `packages/core/src/version.ts` の `VERSION`（`packages/core/test/version.test.ts` が package.json と一致を確かめる。`INSTRUCTIONS` の
  `agent-messenger v…` もここから出る）。
- `packages/client/package.json` の devDependencies `@unagents/messenger-core`（workspace の core を指す為、core の版と揃える）。
- `packages/client/test/version.test.ts` は core の `VERSION` と client の `VERSION` の一致を確かめる。client も同じ版に
  揃える（形104 (2)。publish はしない）。`packages/client/src/version.ts` の `VERSION` も揃える。
- `packages/nuxt/package.json` の `version` 0.14.0 と dependencies `@unagents/messenger-core` 0.14.0（core と一緒に出す。形122 (6)）。
- `package-lock.json`（上の 3 つの package.json を変えた後に `npm install` で作り直す）。
- `docs/release-0.14.0.md`（新規）。

## 公開（利用者の承認の後）

```sh
cd packages/core && npm publish --access public
cd ../nuxt && npm publish --access public   # core の後（nuxt は core 0.14.0 に依る）
```

公開の後、`npm view @unagents/messenger-core@<版>` と、空の project への `npm install @unagents/messenger-core@<版>` で
確かめる。
