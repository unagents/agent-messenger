#!/bin/bash
# 他の script から source する共通部。単体では実行しない。
# 必須: RELAY_DIR（作業 dir。state・token・log・pid・npm cache・インストール先は全てこの下。既定値は無い）
# 任意: RELAY_BROKER_PORT(17910) RELAY_WEB_PORT(17911) RELAY_REGISTRY_PORT(17921) RELAY_ALLOWED_HOSTS
_die() { echo "$*" >&2; exit 2; }
[ -n "${RELAY_DIR:-}" ] || _die "RELAY_DIR（作業 dir）を指定する。既定値は無い"
umask 077
mkdir -p "$RELAY_DIR" || _die "RELAY_DIR を作れない"
D="$(cd "$RELAY_DIR" && pwd)"
export RELAY_DIR="$D"
SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPTS/../.." && pwd)"
export LC_ALL=C
# node は呼び出し側の PATH から実体を探し、その dir を先頭に。残りは system の dir だけ
# （この Mac の /usr/local/bin/git は終わらず、web が listen 前に止まる）
NODE_REAL="$(node -p 'process.execPath' 2>/dev/null)" || true
[ -x "$NODE_REAL" ] || _die "node が見つからない"
export PATH="$(dirname "$NODE_REAL"):/usr/bin:/bin:/usr/sbin:/sbin"
BP="${RELAY_BROKER_PORT:-17910}"
WP="${RELAY_WEB_PORT:-17911}"
RP="${RELAY_REGISTRY_PORT:-17921}"
for _p in "$BP" "$WP" "$RP"; do
  case "$_p" in
    79[0-9][0-9]) _die "port $_p は常設の環境が使う 79xx。使わない" ;;
    ''|*[!0-9]*) _die "port が数字でない: $_p" ;;
  esac
done
WEB_NAME="${RELAY_WEB_NAME:-relay-web}"
PEER_NAME="${RELAY_PEER_NAME:-relay-test-peer}"
BIN="$D/app/node_modules/.bin/agent-messenger"
mkdir -p "$D"/logs "$D"/run "$D"/npmcache "$D"/home "$D"/tgz "$D"/app

# gen_token <file> <bytes>: 0600 の file に hex の token を作る（既にあれば何もしない）。標準出力には出さない
gen_token() {
  [ -s "$1" ] && return 0
  (umask 077; node -e 'process.stdout.write(require("crypto").randomBytes(Number(process.argv[1])).toString("hex") + "\n")' "$2" > "$1")
  chmod 600 "$1"
}

# 起動用の環境: AGENT_MESSENGER_* / CLAUDE_CODE_MESSAGING_* を全て消し、隔離 broker だけを向ける
setup_env() {
  local k
  for k in $(env | grep -oE '^(AGENT_MESSENGER_|CLAUDE_CODE_MESSAGING_|NPM_CONFIG_|npm_config_)[A-Za-z_0-9]*'); do unset "$k"; done
  # 呼び出し側の proxy・node の追加設定を子へ渡さない（loopback 宛ての通信を外へ回さない）
  unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NODE_OPTIONS NODE_EXTRA_CA_CERTS
  export NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost
  umask 077
  [ -s "$D/versions.env" ] || _die "versions.env が無い。先に pack.sh を実行する"
  . "$D/versions.env"
  gen_token "$D/web-token" 24
  gen_token "$D/broker-token" 16
  export HOME="$D/home" NO_COLOR=1 npm_config_cache="$D/npmcache" npm_config_update_notifier=false npm_config_audit=false npm_config_fund=false
  export npm_config_userconfig="$D/no-npmrc" npm_config_globalconfig="$D/no-npmrc-global"
  export AGENT_MESSENGER_REGISTRY="http://127.0.0.1:$RP/"
  export AGENT_MESSENGER_PKGS_DIR="$D/pkgs"
  export AGENT_MESSENGER_CLIENT_SPEC="$CLIENT_VER" AGENT_MESSENGER_BROKER_SPEC="$BROKER_VER" AGENT_MESSENGER_CLIENT=node
  export AGENT_MESSENGER_HOST=127.0.0.1 AGENT_MESSENGER_PORT="$BP" AGENT_MESSENGER_BIND=127.0.0.1
  export AGENT_MESSENGER_TOKEN="$(cat "$D/broker-token")"
  export AGENT_MESSENGER_STATE="$D/broker.json" AGENT_MESSENGER_DISCOVERY=off
  export AGENT_MESSENGER_CONFIG="$D/no-config.json" AGENT_MESSENGER_CLIENT_STATE="$D/no-client-state.json"
}
