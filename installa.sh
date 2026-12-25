#!/bin/sh
# Installa o aggiorna Proxy TV sulla TV via SSH. Uso: ./installa.sh root@<indirizzo della TV>
# Opzioni ssh aggiuntive nella variabile SSH_OPTS. La configurazione (data/) non viene toccata.
# Se i file sono già uguali non riavvia nulla. Se un film è in corso si ferma senza installare:
# per interromperlo comunque, FORZA=1 ./installa.sh ...
set -e
[ -n "$1" ] || { echo "Uso: $0 root@<indirizzo della TV>"; exit 1; }
cd "$(dirname "$0")/tv"
tar cf - server.js pagina.html start.sh 91-tvfast | ssh $SSH_OPTS "$1" "FORZA=${FORZA:-0}"'
set -e
D=/home/root/tvfast; I=/var/lib/webosbrew/init.d; N=/tmp/tvfast-nuovo
rm -rf $N; mkdir -p $N $D; tar xf - -C $N 2>/dev/null
if cmp -s $N/server.js $D/server.js && cmp -s $N/pagina.html $D/pagina.html && cmp -s $N/start.sh $D/start.sh && cmp -s $N/91-tvfast $I/91-tvfast; then
    UGUALI=1
elif [ "$FORZA" != 1 ] && curl -s -m 5 http://127.0.0.1:7010/stats | grep -q "\"open\":[1-9]"; then
    rm -rf $N; echo "Un film è in corso: installazione annullata, nessun riavvio."; exit 2
else
    UGUALI=0
    cp $N/server.js $N/pagina.html $N/start.sh $D/; cp $N/91-tvfast $I/
    chmod 644 $D/server.js $D/pagina.html; chown root:root $D/server.js $D/pagina.html $D/start.sh $I/91-tvfast; chmod 755 $D/start.sh $I/91-tvfast
    if [ -f /tmp/tvfast.pid ]; then kill "$(cat /tmp/tvfast.pid)" 2>/dev/null || true; sleep 1; fi
fi
rm -rf $N
$D/start.sh; [ $UGUALI = 1 ] && echo "File già aggiornati: nessun riavvio." || sleep 4
curl -s -m 5 http://127.0.0.1:7010/stats && echo && echo "Proxy TV attivo."'
