#!/bin/bash
# 隔離 broker 1 個を向いた環境でコマンドを 1 つ起動する（env.sh の setup_env をそのまま使う）。
# usage: RELAY_DIR=<作業 dir> [RELAY_BROKER_PORT RELAY_WEB_PORT RELAY_REGISTRY_PORT] [RELAY_SIDE_NAME=<peer 名>] side.sh <cmd...>
#   <cmd> からは $BIN（その作業 dir の agent-messenger）が使える。先に pack.sh と relay.sh start を済ませておく。
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
[ $# -gt 0 ] || _die "usage: RELAY_DIR=<dir> side.sh <cmd...>"
setup_env
[ -x "$BIN" ] || _die "$BIN が無い。先に relay.sh start を実行する"
[ -n "${RELAY_SIDE_NAME:-}" ] && export AGENT_MESSENGER_NAME="$RELAY_SIDE_NAME"
export BIN
cd "$D/run" || exit 1
exec "$@"
