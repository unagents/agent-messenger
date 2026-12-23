#!/bin/bash
# 隔離 relay: 疑似 registry → broker → web（HTTP MCP）→ 試験 peer。既存の broker・relay には触れない。
# usage: RELAY_DIR=<作業 dir> relay.sh start|stop|status|start-web|stop-web
#   start-web / stop-web: web だけ起こす・止める（token の入れ替え、環境変数つきの再起動に使う）
# 環境変数（全て任意）: RELAY_BROKER_PORT RELAY_WEB_PORT RELAY_REGISTRY_PORT RELAY_ALLOWED_HOSTS
#   RELAY_ALLOW_PRIVATE_CALLBACKS=1（loopback の webhook fixture 専用。web に AGENT_MESSENGER_WEB_ALLOW_PRIVATE_CALLBACKS=1 を渡す）
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
ALL="registry broker web testpeer"

detach() { # detach <name> <cmd...>: 独立した session（= 独立した process group）、pid file、log file
  local n=$1; shift
  perl -MPOSIX -e 'setsid(); exec @ARGV or die "exec: $!"' "$@" > "$D/logs/$n.log" 2>&1 < /dev/null &
  echo $! > "$D/run/$n.pid"
}
alive() { [ -s "$D/run/$1.pid" ] && kill -0 "$(cat "$D/run/$1.pid")" 2>/dev/null; }
gkill() { local p; p=$(cat "$D/run/$2.pid" 2>/dev/null); [ -n "$p" ] || return 0; kill -$1 -- -"$p" 2>/dev/null || kill -$1 "$p" 2>/dev/null; }
wait_http() { local i; for i in $(seq 1 "$2"); do curl -fsS -m 2 "$1" > /dev/null 2>&1 && return 0; alive "$3" || return 1; sleep 1; done; return 1; }
listeners() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2> /dev/null | wc -l | tr -d ' '; }
stop_one() {
  local n=$1 i
  alive "$n" && gkill TERM "$n"
  for i in $(seq 1 15); do alive "$n" || break; sleep 1; done
  alive "$n" && { gkill KILL "$n"; sleep 1; echo "$n needed KILL"; }
  rm -f "$D/run/$n.pid"
}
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
    wait_http "http://127.0.0.1:$RP/-/ping" 20 registry || { echo REGISTRY_NOT_UP; bash "$SCRIPTS/relay.sh" status; exit 1; }
    if [ ! -x "$BIN" ]; then
      printf '{"name":"relay-app","private":true}\n' > "$D/app/package.json"
      (cd "$D/app" && npm install --registry "http://127.0.0.1:$RP/" "@unagents/messenger@$CLI_VER" > "$D/logs/npm-install.log" 2>&1) || { echo INSTALL_FAILED "(see logs/npm-install.log)"; exit 1; }
    fi
    alive broker || detach broker "$BIN" broker
    wait_http "http://127.0.0.1:$BP/health" 240 broker || { echo BROKER_NOT_UP; bash "$SCRIPTS/relay.sh" status; exit 1; }
    start_web || exit 1
    alive testpeer || BIN="$BIN" RELAY_PEER_NAME="$PEER_NAME" RELAY_REPLY_TO="${RELAY_REPLY_TO:-$WEB_NAME}" detach testpeer node "$SCRIPTS/testpeer.mjs"
    for i in $(seq 1 60); do grep -q 'channel confirmed, ready' "$D/logs/testpeer.log" 2> /dev/null && break; alive testpeer || break; sleep 1; done
    grep -q 'channel confirmed, ready' "$D/logs/testpeer.log" 2> /dev/null || echo "TESTPEER_NOT_READY"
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
    for n in testpeer web broker registry; do stop_one "$n"; done
    bash "$SCRIPTS/relay.sh" status
    ;;
  status)
    for n in $ALL; do alive "$n" && echo "$n=up pid=$(cat "$D/run/$n.pid")" || echo "$n=down"; done
    echo "broker_health=$(curl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:$BP/health") web_health=$(curl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:$WP/health")"
    echo "listeners broker=$(listeners "$BP") web=$(listeners "$WP") registry=$(listeners "$RP")"
    ;;
  *) echo "usage: RELAY_DIR=<dir> $0 start|stop|status|start-web|stop-web"; exit 2 ;;
esac
