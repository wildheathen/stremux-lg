#!/bin/sh
# Installer on a fake TV: temporary folders, a local server in place of GitHub and a shell in place of ssh.
# Linux only, as root:   sudo env "PATH=$PATH" sh test/install.sh   (uses ports 7010, 7198 and 7199)
set -u
[ "$(id -u)" = 0 ] || { echo "Run it as root."; exit 1; }
HERE=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d) || exit 1
chmod 755 "$T"; cd "$T" || exit 1
mkdir -p bin web src stremux-lg-main brew/init.d
cp -r "$HERE/tv" "$HERE/install.sh" src/; cp -r src/* stremux-lg-main/; tar czf web/main.tgz stremux-lg-main
printf '#!/bin/sh\nshift\nexec sh -c "$*"\n' >bin/ssh; printf '#!/bin/sh\necho 6\n' >bin/node6; chmod 755 bin/ssh bin/node6
# a disk that fills up while server.js is being copied, with FULL=1
printf '#!/bin/sh\ncase "$FULL$1" in 1*/server.js) head -c 1000 "$1" >"$2"; echo "cp: No space left on device" >&2; exit 1;; esac\nexec /bin/cp "$@"\n' >bin/cp; chmod 755 bin/cp
export PATH="$T/bin:$PATH" SOURCE=http://127.0.0.1:7199/main.tgz
export STREMUX_DIR="$T/stremux" STREMUX_RUN="$T/run" STREMUX_BREW="$T/brew" STREMUX_NODE="$(command -v node)"

cat >web.js <<'JS'
require('http').createServer((q, r) => { try { r.end(require('fs').readFileSync('web' + q.url)); } catch (e) { r.writeHead(404); r.end(); } }).listen(7199, '127.0.0.1');
JS
# a film that never ends, opened through Stremux
cat >film.js <<'JS'
const http = require('http'), c = require('crypto'), key = JSON.parse(require('fs').readFileSync('stremux/data/config.json')).key;
http.createServer((q, r) => {
  const m = /=(\d+)-(\d*)/.exec(q.headers.range), a = +m[1], b = m[2] ? +m[2] : 1e9 - 1;
  r.writeHead(206, { 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/1000000000` }); r.write(Buffer.alloc(1e5));
}).listen(7198, '127.0.0.1');
const t = Buffer.from(JSON.stringify({ u: 'http://127.0.0.1:7198/f', h: {} })).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
http.get({ host: '127.0.0.1', port: 7010, path: '/p/' + c.createHmac('sha256', key).update(t).digest('hex').slice(0, 32) + '/' + t + '/f.mkv' }, r => r.resume());
JS
node web.js & WEB=$!
FILM=
finish() {
    kill $WEB $FILM 2>/dev/null; [ ! -f run.pid ] || kill "$(cat run.pid)" 2>/dev/null
    cd /; rm -rf "${T:?}"
}
trap finish EXIT
sleep 1

bad=0
check() { # name, exit code, expected exit code, expected text
    if [ "$2" = "$3" ] && grep -q "$4" out; then echo "ok      $1"; else echo "ERROR   $1 (exit $2)"; cat out; bad=$((bad + 1)); fi
}
yes() { if eval "$2"; then echo "ok      $1"; else echo "ERROR   $1"; bad=$((bad + 1)); fi; }
page() { curl -s -m 5 http://127.0.0.1:7010/; }

head -c 3500 src/install.sh | sh >out 2>&1; yes "download of the script cut off: nothing runs" '[ ! -e stremux ]'
STREMUX_NODE=$T/bin/node6 sh src/install.sh >out 2>&1; check "Node too old" $? 1 "Node 8 or later"
STREMUX_BREW=$T/none sh src/install.sh >out 2>&1; check "no Homebrew Channel" $? 1 "Homebrew Channel not found"
su nobody -s /bin/sh -c "sh $T/src/install.sh" >out 2>&1; check "not root" $? 1 "as root"
SOURCE=http://127.0.0.1:7199/none.tgz sh src/install.sh >out 2>&1; check "download failed" $? 1 "Download failed"
yes "so far nothing is installed" '[ ! -e stremux ] && [ ! -e brew/init.d/91-stremux ]'

sh <src/install.sh >out 2>&1; check "first installation" $? 0 "Access code:  *[0-9]\{8\}$"
yes "it runs and starts with the TV" 'page | grep -q "<title>Stremux" && [ -x brew/init.d/91-stremux ]'
P=$(cat run.pid); C=$(cat stremux/data/config.json)
sh <src/install.sh >out 2>&1; check "again: up to date" $? 0 "Already up to date"
yes "again: not restarted" '[ "$P" = "$(cat run.pid)" ]'
chmod 644 stremux/start.sh # an installation interrupted before the end
sh <src/install.sh >out 2>&1; check "after an interrupted installation: repaired" $? 0 "is running"
yes "after an interrupted installation: starts with the TV" '[ -x stremux/start.sh ]'
echo '<!-- new -->' >>src/tv/page.html
sh src/install.sh root@tv >out 2>&1; check "update from a PC" $? 0 "is running"
yes "update: new page, same settings" 'page | grep -q "<!-- new -->" && [ "$C" = "$(cat stremux/data/config.json)" ]'

cat stremux/server.js >before.js; echo '// new' >>src/tv/server.js
FULL=1 sh src/install.sh root@tv >out 2>&1; check "disk full: no update" $? 1 "No space left"
yes "disk full: the version in use is intact" 'cmp -s before.js stremux/server.js && page | grep -q "<title>Stremux" && [ -z "$(find stremux brew -name "*.new")" ]'

node film.js & FILM=$!
sleep 2; P=$(cat run.pid); echo '<!-- newer -->' >>src/tv/page.html
sh src/install.sh root@tv >out 2>&1; check "film playing: no update" $? 2 "A film is playing"
sh src/install.sh remove >out 2>&1; check "film playing: no removal" $? 2 "A film is playing"
yes "film playing: not interrupted" '[ "$P" = "$(cat run.pid)" ] && curl -s http://127.0.0.1:7010/stats | grep -q "\"open\":1"'
FORCE=1 sh src/install.sh root@tv >out 2>&1; check "film playing, forced" $? 0 "is running"
kill $FILM; FILM=

sh src/install.sh remove >out 2>&1; check "removal" $? 0 "Stremux removed"
sleep 1; yes "removal: nothing left" '[ ! -e stremux ] && [ ! -e brew/init.d/91-stremux ] && [ ! -e run.pid ] && ! page >/dev/null'
[ $bad = 0 ] && echo "ALL OK" || echo "FAILED $bad"
exit $bad
