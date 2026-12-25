#!/bin/sh
# Avvia Proxy TV (vedi server.js) e lo fa ripartire se si chiude. Una sola istanza.
# Per fermarlo: kill $(cat /tmp/tvfast.pid)
DIR=${TVFAST_DIR:-/home/root/tvfast}
NODE=${TVFAST_NODE:-/usr/bin/node}
RUN=${TVFAST_RUN:-/tmp/tvfast}

if [ "$1" = ciclo ]; then
    trap 'kill "$N" 2>/dev/null; exit 0' TERM INT
    while :; do
        if [ "$(wc -c <"$RUN.log")" -gt 500000 ]; then # il registro sta in memoria: non deve crescere
            tail -n 500 "$RUN.log" >"$RUN.log.tmp" && cat "$RUN.log.tmp" >"$RUN.log"; rm -f "$RUN.log.tmp"
        fi
        "$NODE" "$DIR/server.js" >>"$RUN.log" 2>&1 &
        N=$!
        wait "$N"
        sleep 3 &
        N=$!
        wait "$N"
    done
fi

P=$(cat "$RUN.pid" 2>/dev/null)
if [ -n "$P" ] && [ -r "/proc/$P/cmdline" ] && tr '\0' ' ' 2>/dev/null <"/proc/$P/cmdline" | grep -q "$DIR/"; then
    exit 0
fi
mkdir -p "$DIR/data" && chmod 700 "$DIR/data"
[ "$(id -u)" = 0 ] && chown -R 99:99 "$DIR/data"
[ -f "$RUN.log" ] || : >"$RUN.log"
nohup /bin/sh "$DIR/start.sh" ciclo >/dev/null 2>&1 </dev/null &
echo $! >"$RUN.pid"
