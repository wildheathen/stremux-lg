#!/bin/sh
# Avvia l'add-on "Proxy TV" per Stremio (vedi server.js). Una sola istanza.
DIR=/home/root/tvfast
PIDFILE=/tmp/tvfast.pid
if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    exit 0
fi
mkdir -p "$DIR/data" && chown 99:99 "$DIR/data" && chmod 700 "$DIR/data"
nohup /usr/bin/node "$DIR/server.js" >/tmp/tvfast.log 2>&1 </dev/null &
echo $! > "$PIDFILE"
