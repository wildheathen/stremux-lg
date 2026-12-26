#!/bin/sh
# Installs, updates or removes Stremux on a rooted LG TV with Homebrew Channel.
#   On the TV:   curl -fsSL https://raw.githubusercontent.com/wildheathen/stremux-lg/main/install.sh | sh
#   Remove it:   curl -fsSL https://raw.githubusercontent.com/wildheathen/stremux-lg/main/install.sh | sh -s remove
#   From a PC, with the files of this folder:   ./install.sh root@<TV address>   (more ssh options in SSH_OPTS)
# The settings (data/) are kept when updating. If nothing has changed nothing is restarted. If a film is playing it
# stops without installing; FORCE=1 installs anyway and interrupts the film.
set -e
SOURCE=${SOURCE:-https://codeload.github.com/wildheathen/stremux-lg/tar.gz/main}
DIR=${STREMUX_DIR:-/home/root/stremux}
BREW=${STREMUX_BREW:-/var/lib/webosbrew}
NODE=${STREMUX_NODE:-/usr/bin/node}
RUN=${STREMUX_RUN:-/tmp/stremux}
HOOK=$BREW/init.d/91-stremux
NEW=$RUN-new
LOCAL=http://127.0.0.1:7010

fail() { rm -rf "$NEW"; echo "$1" >&2; exit "${2:-1}"; }
idle() { # stops here if a film is playing
    [ "$FORCE" = 1 ] || ! curl -s -m 5 "$LOCAL/stats" | grep -q '"open":[1-9]' ||
        fail "A film is playing: nothing has been changed. Close it and try again." 2
}
stop() {
    if [ -f "$RUN.pid" ]; then kill "$(cat "$RUN.pid")" 2>/dev/null || true; rm -f "$RUN.pid"; sleep 1; fi
}
same() {
    for f in server.js page.html start.sh; do cmp -s "$NEW/tv/$f" "$DIR/$f" || return 1; done
    cmp -s "$NEW/tv/91-stremux" "$HOOK" && [ -x "$HOOK" ] && [ -x "$DIR/start.sh" ]
}
copy() { # file, destination, mode: a complete copy next to the destination, not in use yet
    cp "$1" "$2.new" && chown 0:0 "$2.new" && chmod "$3" "$2.new"
}

main() { # all in functions: if the download of this script is cut off, nothing runs
    case "$1" in
    *@*)
        cd "$(dirname "$0")"
        tar cf - install.sh tv | ssh $SSH_OPTS "$1" \
            "rm -rf $NEW && mkdir -p $NEW && tar xf - -C $NEW 2>/dev/null; FORCE=${FORCE:-0} sh $NEW/install.sh files"
        exit
        ;;
    esac
    [ "$(id -u)" = 0 ] || fail "This must run on the TV as root (SSH access from Homebrew Channel)."
    [ -d "$BREW" ] || fail "Homebrew Channel not found: the TV must be rooted, see https://www.webosbrew.org"

    if [ "$1" = remove ]; then
        idle; stop
        rm -f "$HOOK" "$RUN.log"; rm -rf "$DIR"
        echo "Stremux removed. Uninstall its add-on from Stremio too."
        exit
    fi

    V=$("$NODE" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
    [ "$V" -ge 8 ] || fail "Node 8 or later is needed, this TV has version $V: its webOS is too old."
    if [ "$1" != files ]; then
        rm -rf "$NEW"; mkdir -p "$NEW"
        curl -fsSL "$SOURCE" -o "$NEW/all.tgz" && tar xzf "$NEW/all.tgz" -C "$NEW" 2>/dev/null || true
        mv "$NEW"/*/tv "$NEW/tv" 2>/dev/null || true
    fi
    [ -s "$NEW/tv/server.js" ] && [ -s "$NEW/tv/page.html" ] && [ -s "$NEW/tv/start.sh" ] && [ -s "$NEW/tv/91-stremux" ] ||
        fail "Download failed: check the Internet connection of the TV and try again."

    if same; then
        echo "Already up to date."
    else
        idle
        mkdir -p "$DIR" "$BREW/init.d"
        # the files in use are replaced only when all the copies are complete: a full disk leaves the old version working
        copy "$NEW/tv/server.js" "$DIR/server.js" 644 && copy "$NEW/tv/page.html" "$DIR/page.html" 644 &&
            copy "$NEW/tv/start.sh" "$DIR/start.sh" 755 && copy "$NEW/tv/91-stremux" "$BREW/91-stremux" 755 || {
            rm -f "$DIR"/*.new "$BREW/91-stremux.new"
            fail "The files cannot be written, the disk may be full: nothing has been changed."
        }
        sync
        stop
        for f in server.js page.html start.sh; do mv -f "$DIR/$f.new" "$DIR/$f"; done
        mv -f "$BREW/91-stremux.new" "$HOOK"
    fi
    rm -rf "$NEW"
    "$DIR/start.sh"
    n=0
    until S=$(curl -s -m 2 "$LOCAL/status"); do
        n=$((n + 1)); [ $n -lt 15 ] || fail "Installed, but it does not start: see $RUN.log"
        sleep 1
    done
    IP=$(ip route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')
    echo
    echo "Stremux $(echo "$S" | sed 's/.*"version":"\([^"]*\)".*/\1/') is running."
    echo "  Status and settings:  http://${IP:-<TV address>}:7010"
    echo "  Access code:          $(sed 's/.*"code":"\([0-9]*\)".*/\1/' "$DIR/data/config.json")"
}

main "$@"
