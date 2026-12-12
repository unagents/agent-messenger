# 開発・公開

## 開発

### ビルドとテスト

```bash
npm ci
npm run build        # protocol を先に build してから全 workspace（unbuild → packages/*/dist）
npm run typecheck    # tsgo（@typescript/native-preview）
npm test             # vitest（全 workspace）
```

テストは loopback で broker・疑似 npm registry を立てる。外部ネットワークには接続しない。

統合確認（疑似 registry から 6 パッケージを取得し、`cli discover / mcp（native・node）/ peers / status / send / broker`、channel の確認の往復（kind=confirm → `confirm_channel`）、channel の出来事（kind=unread / message / ping / peer_down の content と meta）、未確認の道具の呼び出し（`CHANNEL_UNCONFIRMED` 2 回、3 回目で終了 code 3）、node フォールバックを通す）:

```bash
node scripts/e2e-mcp.mjs [--broker direct|cli] [--no-native] [--no-node]
```

版の混在・bun・native の組（0.14.0 の通しの確かめ。同じ場面を組ごとに `e2e-mcp.mjs` で流し、組ごとの passed / failed / skipped を出す）:

```bash
npm ci && npm run build                     # 新しい側（この tree）
node scripts/build-native.mjs               # native の組を流す時だけ（PERRY_HOME が要る）
node scripts/e2e-matrix.mjs --list          # 組の一覧
node scripts/e2e-matrix.mjs [--rows base,bun,...]
node scripts/e2e-bun-compile.mjs            # core を bun build --compile で取り込んだ binary を broker に当てる
rm -rf .e2e-matrix                          # 後片付け（旧版・bun・一時 dir・npm cache）
```

| 組 | 中身 |
|---|---|
| `base` | 新 cli・新 client（node と、build 済みなら native）・新 broker（基準） |
| `new-client-old-broker@<v>` | 新 client（node）↔ 公開済みの broker `<v>`（直の broker、mesh の broker 全て、`agent-messenger broker` が入れる broker） |
| `old-client-new-broker@<v>` | 公開済みの client package 0.13.1（node）↔ 新 broker。新 cli で起こす |
| `old-cli-new-client@<v>`（0.12 は無し） | 公開済みの cli 0.13.1 が新 client package を起こす ↔ 新 broker |
| `fallback-old-new@<v>` | fallback の場面で、fallback F2 だけ `<v>`（F1 と常設の mesh broker は新）。`<v>` の fallback が mesh に入らない FAIL は 8.3 どおり（spec）と数える |
| `mesh-old-new@<v>` | mesh の broker A が新、B・C が 0.13.1。他は新 |
| `bun` | cli・client（node の形）・broker を bun で起こす |
| `native-<platform>-<arch>` | Perry の build（`packages/client-<target>/bin`）だけで流す。darwin-arm64 は darwin の host でこの script を流す |

- 置き場は全て `<repo>/.e2e-matrix/`（`old-<v>/` に `npm install @unagents/*@<v>`（`<v>` は `E2E_OLD_VERSION` の各版。既定 `0.13.1,0.12`）、`bun-compile/`、`bun/` に bun（PATH に無い時だけ）、`tmp/` を各回の `TMPDIR`、`npmcache/`）。host の共有の一時領域は使わない。旧版は `E2E_OLD_VERSION`、bun は `E2E_BUN` で替えられる。
- port は組 i ごとに `27901 + 100*i`（発見は +1、mesh は +20〜+25、fallback は +40〜+45）。常設の broker（79xx）とぶつけない。`E2E_MATRIX_PORT_BASE` で替えられる。
- 足りない物（旧版が入らない・bun が無い・native が build されていない）の組は失敗でなく「ROW SKIPPED」と出す。
- `e2e-mcp.mjs` 側の口（matrix が設定する env）: `E2E_RUNTIME_BIN`・`E2E_BROKER_MAIN`・`E2E_MESH_BROKER_MAIN_B`・`E2E_FALLBACK_BROKER_MAIN_B`・`E2E_CLIENT_PKG_DIR`・`E2E_PROTOCOL_PKG_DIR`・`E2E_BROKER_PKG_DIR`。

peer watch の確認（確認の往復の後、watch した相手の通常の終了で `peer_down`（reason `unregistered`）、SIGKILL・接続の切断では即時の `peer_down` が出ず、heartbeat の途絶で `peer_down`（reason `timeout`）。長い待ちは `--skip-timeout` で飛ばせる）:

```bash
node scripts/e2e-peer-watch.mjs <repo root> <作業 dir> [--native]
```

### ネイティブ client（PerryTS）

```bash
PERRY_HOME=<perry の rel/ と clang がある dir> node scripts/build-native.mjs [--clean]
```

Perry は **0.5.1665** を使う（0.12.3 から固定）。0.5.1520 で build した 0.12.2 は長時間稼働で CPU・memory が増え net handle が枯渇したが、1665 で build し直した物では再現しなかった（原因箇所は未特定）。

`packages/client/native/messenger-client-<platform>-<arch>` と `packages/client-<platform>-<arch>/`（`package.json` + `bin/messenger-client`）を生成する。生成されるのは実行したホストの platform のみなので、darwin-arm64 と linux-x64 はそれぞれのホストで実行し、`bin/messenger-client` を集める。

前提: Perry の archive（LLVM 23.1 製の bitcode を含む）を読める `llvm-nm` / `llvm-objcopy` を PATH の先頭に置く。Perry は link 前の `[strip-dedup]` で stdlib と net 拡張の重複シンボルを取り除くが、読めないと `(non-fatal)` で飛ばし、重複を残したまま link する（darwin では新しい ld が stub 側を選び、broker に接続できない native client になる）。`build-native.mjs` は Perry の出力の `[strip-dedup]` 行を検査し、未完了ならバイナリを消し、platform package に何も書かず、非 0 で終了する。

道具は rust `nightly-2026-09-21` の `llvm-tools`（LLVM 23.1.1）。rustup は不要で、tarball を取得し、sha256 が manifest（`https://static.rust-lang.org/dist/2026-09-21/channel-rust-nightly.toml` の `[pkg.llvm-tools-preview.target.<target>]` の `xz_url` / `xz_hash`）と一致するのを確かめてから展開する。

| target | `xz_url`（`https://static.rust-lang.org/dist/2026-09-21/` 配下） | `xz_hash`（sha256） |
|---|---|---|
| aarch64-apple-darwin | `llvm-tools-nightly-aarch64-apple-darwin.tar.xz` | `957afe6f5eef8d959ba7d0b4bd65b607a03fc2044441f97a3d1e459ad829b619` |
| x86_64-unknown-linux-gnu | `llvm-tools-nightly-x86_64-unknown-linux-gnu.tar.xz` | `f4a7240bfbf9073d4d2b5f1bff63eb0641deaaa81db9d49f64b1602dbb3d6032` |

```bash
curl -fO https://static.rust-lang.org/dist/2026-09-21/llvm-tools-nightly-<target>.tar.xz
sha256sum llvm-tools-nightly-<target>.tar.xz     # macOS は shasum -a 256。上の表の値と一致を確認
mkdir llvm-tools && tar -xJf llvm-tools-nightly-<target>.tar.xz -C llvm-tools
# 展開物の llvm-nm / llvm-objcopy がある dir（linux では llvm-tools/llvm-tools-nightly-<target>/llvm-tools-preview/lib/rustlib/<target>/bin）
PATH=<その dir>:$PATH PERRY_HOME=<perry の rel/ と clang がある dir> node scripts/build-native.mjs
```

linux-x64 では GNU binutils 2.42 の `nm` / `objcopy` だけでも `[strip-dedup]` が完了することを確認している。release の build は上の `llvm-tools` を PATH に入れて行う。

0.12.3 の linux-x64 は 202 で build した。clang が無い host では、LLVM 公式の `LLVM-23.1.1-Linux-X64` を作業 dir に展開して使った。

### 公開手順

publish の順序は protocol → core → broker → client → native 2 種（platform）→ nuxt → cli。core（`@unagents/messenger-core`）は client と同じ版を持ち、版上げでは `packages/core/package.json` と `packages/core/src/version.ts` も変える。基本手順と broker 切替・ロールバックは [`release-0.5.0.md`](release-0.5.0.md)、各版の変更点と互換性は `release-<version>.md` を参照。

## 既知の課題

[`issues.md`](issues.md) を参照。
