#!/bin/bash
# 隔離 relay: 疑似 registry → broker → web（HTTP MCP）→ 試験 peer。既存の broker・relay には触れない。
# usage: RELAY_DIR=<作業 dir> relay.sh start|stop|status|start-web|stop-web
#   start-web / stop-web: web だけ起こす・止める（token の入れ替え、環境変数つきの再起動に使う）
# 環境変数（全て任意）: RELAY_BROKER_PORT RELAY_WEB_PORT RELAY_REGISTRY_PORT RELAY_ALLOWED_HOSTS
#   RELAY_ALLOW_PRIVATE_CALLBACKS=1（loopback の webhook fixture 専用。web に AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS=1 を渡す）
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
ALL="registry broker web testpeer"

lcurl() { curl --noproxy '*' "$@"; }
# pid file の値が数字で 2 以上のときだけ返す
pid_of() {
  local p
  p=$(cat "$D/run/$1.pid" 2> /dev/null)
  case "$p" in '' | *[!0-9]* | 0 | 1) return 1 ;; esac
  echo "$p"
}
# process の起動時刻。pid が別の process に再利用されたことを見分けるために pid と一緒に記録する
stamp() { ps -o lstart= -p "$1" 2> /dev/null | tr -s ' '; }
detach() { # detach <name> <cmd...>: 独立した session（= 独立した process group）、pid file、起動時刻、log file
  local n=$1; shift
  perl -MPOSIX -e 'setsid(); exec @ARGV or die "exec: $!"' "$@" > "$D/logs/$n.log" 2>&1 < /dev/null &
  echo $! > "$D/run/$n.pid"
  stamp $! > "$D/run/$n.start"
}
# pid が生きていて、起動時刻が記録と同じときだけ「自分が起こした process」とみなす
alive() {
  local p s
  p=$(pid_of "$1") || return 1
  kill -0 "$p" 2> /dev/null || return 1
  s=$(stamp "$p")
  [ -n "$s" ] && [ "$s" = "$(cat "$D/run/$1.start" 2> /dev/null)" ]
}
gkill() { local p; p=$(pid_of "$2") || return 0; kill -"$1" -- -"$p" 2> /dev/null || kill -"$1" "$p" 2> /dev/null; }
wait_http() { local i; for i in $(seq 1 "$2"); do lcurl -fsS -m 2 "$1" > /dev/null 2>&1 && return 0; alive "$3" || return 1; sleep 1; done; return 1; }
listeners() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2> /dev/null | wc -l | tr -d ' '; }
stop_one() { # 起動時刻が合わない pid には signal を送らず、pid file を捨てるだけ
  local n=$1 i
  alive "$n" && gkill TERM "$n"
  for i in $(seq 1 15); do alive "$n" || break; sleep 1; done
  alive "$n" && { gkill KILL "$n"; sleep 1; echo "$n needed KILL"; }
  rm -f "$D/run/$n.pid" "$D/run/$n.start"
}
stop_all() { local n; for n in testpeer web broker registry; do stop_one "$n"; done; }
# start の途中で失敗したら、起こしたものを全て止めてから終わる
fail() { echo "$*"; stop_all; bash "$SCRIPTS/relay.sh" status; exit 1; }
start_web() {
  alive web && return 0
  (
    export AGENT_MESSENGER_NAME="$WEB_NAME" AGENT_MESSENGER_WEB_STATE="$D/web-events.json"
    export AGENT_MESSENGER_WEB_TOKEN="$(cat "$D/web-token")"
    [ -n "${RELAY_ALLOWED_HOSTS:-}" ] && export AGENT_MESSENGER_WEB_ALLOWED_HOSTS="$RELAY_ALLOWED_HOSTS"
    [ "${RELAY_ALLOW_PRIVATE_CALLBACKS:-}" = 1 ] && export AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS=1
    detach web "$BIN" web --host 127.0.0.1 --port "$WP"
  )
  wait_http "http://127.0.0.1:$WP/health" 240 web || { echo WEB_NOT_UP; bash "$SCRIPTS/relay.sh" status; return 1; }
}

case "${1:-status}" in
  start)
    setup_env
    cd "$D/run" || exit 1
    alive registry || detach registry node "$SCRIPTS/registry.mjs" "$RP" "$D/tgz"
    wait_http "http://127.0.0.1:$RP/-/ping" 20 registry || fail REGISTRY_NOT_UP
    if [ ! -x "$BIN" ]; then
      printf '{"name":"relay-app","private":true}\n' > "$D/app/package.json"
      (cd "$D/app" && npm install --registry "http://127.0.0.1:$RP/" "@unagents/messenger@$CLI_VER" > "$D/logs/npm-install.log" 2>&1) || fail INSTALL_FAILED "(see logs/npm-install.log)"
    fi
    alive broker || detach broker "$BIN" broker
    wait_http "http://127.0.0.1:$BP/health" 240 broker || fail BROKER_NOT_UP
    start_web || fail WEB_START_FAILED
    alive testpeer || BIN="$BIN" RELAY_PEER_NAME="$PEER_NAME" RELAY_REPLY_TO="${RELAY_REPLY_TO:-$WEB_NAME}" detach testpeer node "$SCRIPTS/testpeer.mjs"
    for i in $(seq 1 60); do grep -q 'channel confirmed, ready' "$D/logs/testpeer.log" 2> /dev/null && break; alive testpeer || break; sleep 1; done
    grep -q 'channel confirmed, ready' "$D/logs/testpeer.log" 2> /dev/null || fail TESTPEER_NOT_READY
    bash "$SCRIPTS/relay.sh" status
    ;;
  start-web)
    setup_env
    cd "$D/run" || exit 1
    start_web && bash "$SCRIPTS/relay.sh" status
    ;;
  stop-web)
    stop_one web
    ;;
  stop)
    stop_all
    bash "$SCRIPTS/relay.sh" status
    ;;
  status)
    for n in $ALL; do alive "$n" && echo "$n=up pid=$(cat "$D/run/$n.pid")" || echo "$n=down"; done
    echo "broker_health=$(lcurl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:$BP/health") web_health=$(lcurl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:$WP/health")"
    echo "listeners broker=$(listeners "$BP") web=$(listeners "$WP") registry=$(listeners "$RP")"
    ;;
  *) echo "usage: RELAY_DIR=<dir> $0 start|stop|status|start-web|stop-web"; exit 2 ;;
esac
