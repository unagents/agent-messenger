#!/bin/bash
# web の Bearer token を入れ替えて web だけ再起動する（旧 token は即失効）。broker・registry・試験 peer はそのまま。
# 旧 token は <作業 dir>/web-token.revoked-<時刻>（0600）に残り、verify.mjs --rotated が 401 を確かめる。token は表示しない。
# usage: RELAY_DIR=<作業 dir> rotate-web-token.sh
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
umask 077
ts=$(date '+%Y%m%d-%H%M%S')
echo "rotate start $ts"
bash "$SCRIPTS/relay.sh" stop-web || exit 1
if [ -n "$(lsof -nP -iTCP:"$WP" -sTCP:LISTEN -t 2> /dev/null)" ]; then echo "port $WP に listener が残っている。token は替えない"; exit 1; fi
[ -s "$D/web-token" ] && mv "$D/web-token" "$D/web-token.revoked-$ts"
gen_token "$D/web-token" 24
echo "token replaced (old kept as web-token.revoked-$ts)"
bash "$SCRIPTS/relay.sh" start-web | tail -5
echo "rotate end $(date '+%Y%m%d-%H%M%S')"
