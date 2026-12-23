#!/bin/bash
# usage: RELAY_DIR=<作業 dir> pack.sh   （または pack.sh <作業 dir>）
# relay に要る 4 パッケージ（protocol・broker・client・cli）を npm pack して <作業 dir>/tgz/ に置き、版を versions.env に書く。
# core・nuxt は client / cli に取り込まれ、relay では使わないので pack しない。事前に repo で npm ci && npm run build を済ませる。
[ -n "${1:-}" ] && export RELAY_DIR="$1"
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
export HOME="$D/home" npm_config_cache="$D/npmcache" npm_config_userconfig="$D/no-npmrc" npm_config_globalconfig="$D/no-npmrc-global" npm_config_update_notifier=false
cd "$ROOT" || exit 1
for p in protocol broker client cli; do
  [ -f "packages/$p/dist/main.mjs" ] || [ -d "packages/$p/dist" ] || _die "packages/$p/dist が無い。npm run build を先に実行する"
  npm pack --ignore-scripts --silent --pack-destination "$D/tgz" "./packages/$p" > /dev/null || _die "npm pack $p が失敗"
done
v() { node -p "require('./packages/$1/package.json').version"; }
printf 'PROTOCOL_VER=%s\nBROKER_VER=%s\nCLIENT_VER=%s\nCLI_VER=%s\n' "$(v protocol)" "$(v broker)" "$(v client)" "$(v cli)" > "$D/versions.env"
ls -1 "$D/tgz"
cat "$D/versions.env"
