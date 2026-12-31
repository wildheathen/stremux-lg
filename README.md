# Stremux for LG

**English** | [Italiano](README.it.md)

A proxy that runs **on your LG TV** and plays heavy 4K remuxes in Stremio without buffering.

If big files stutter on the TV while the same link is fine on a PC, this add-on is for you. No PC, NAS or box has to stay on.

![Status page with the film position, the buffer and the speed](docs/status.png)

**You need**

- an LG TV with webOS, **rooted**, with [Homebrew Channel](https://www.webosbrew.org). In its settings turn on **SSH Server**,
  then restart the TV;
- Node 8 or later on the TV (the installer checks it);
- the official Stremio app and an add-on that gives direct `https` links, for example through a debrid service. Torrents and
  `.m3u8` playlists do not go through Stremux.

> Tested so far on **one TV only**: see [Tested TVs](#tested-tvs).

## Why it is needed

Stremio hands the `https` link to the TV player, which downloads and decrypts everything on a single core. Measured on the
OLED55BX with a film of about 90 Mbps:

| | Result |
|---|---|
| TV player, direct `https` | 52-60 Mbps while playing: it keeps stopping |
| Stremux | 96 Mbps on average over 7 minutes: no stops |

It does not make your line or your debrid service faster. If their total speed stays below the bitrate of the film for
longer than the buffer lasts, the film stops all the same.

## Tested TVs

| Model | webOS | Node | Connection | Test | Stremux |
|---|---|---|---|---|---|
| OLED55BX | 5.6 | 8.12.0 | Cable | No stops: a 59 GB film, over 2 hours at about 58 Mbps | 1.3.0 |

Does it work on your TV? Add it with the
[It works on my TV](https://github.com/wildheathen/stremux-lg/issues/new?template=works.yml) form.

## Install

Everything is done from a PC on the same home network as the TV, in one terminal window (**Terminal** on macOS and Linux,
**PowerShell** on Windows). It takes about five minutes.

1. Connect to the TV. The `-L` part makes the settings of Stremux reachable from your PC, so keep this window open until
   the last step:

   ```sh
   ssh -L 7010:127.0.0.1:7010 root@<TV address>
   ```

   Replace `<TV address>` with the IP address shown in the network settings of the TV. The first time, answer `yes` to the
   question about authenticity. The password is `alpine`, unless you have changed it: nothing appears while you type it.

2. In that window, install Stremux:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/wildheathen/stremux-lg/main/install.sh | sh
   ```

   At the end it shows the address of the status page and an **access code**, which you only need to change the settings
   later from a phone or another PC.

3. On the PC open <http://127.0.0.1:7010>, paste the address of the add-on you already use (it ends with `manifest.json`)
   and save. If you have more than one, write one per line.

4. On the same page press **Add to Stremio**. Stremio Web opens: sign in with the account you use on the TV and confirm.
   If the browser asks to access devices on your local network, allow it.

5. Close the terminal. On the TV open Stremio, go to the add-ons and synchronise them if Stremux is not there yet.

From now on choose the sources marked **Stremux**. They only work on the TV: on other devices keep using your normal ones.

Your original add-on stays installed, so every source appears twice. You can remove the original from Stremio, but then your
other devices lose it too.

### Update

Connect to the TV as in step 1 and run the command of step 2 again. The settings are kept, and nothing changes if a film is
playing.

### Remove

Connect to the TV as in step 1 and run:

```sh
curl -fsSL https://raw.githubusercontent.com/wildheathen/stremux-lg/main/install.sh | sh -s remove
```

Then uninstall the add-on from Stremio.

## Status page

Open `http://<TV address>:7010` from a phone or a PC at home. It shows how far the film is, the buffer and the speed over the
last 10 minutes, and the latest problems. If the film slows down it says whether the home network, the line or the source is
to blame. It is in English, or in Italian if your browser is.

## How it works

1. Stremux asks your add-ons for their sources and offers them again, with links that point to the TV itself
   (`http://127.0.0.1:7010`).
2. When a film starts it downloads it in blocks over 3 connections, up to 32 MB per request, decrypts it with
   OpenSSL and hands it to the player in the right order.
3. It keeps a buffer ready, sized on the memory of the TV: about 100 MB with 1.6 GB of RAM, or 8 seconds at 90 Mbps, and
   between 50 and 200 MB on other TVs. It also reopens the connections that stall.

If a source breaks:

- it goes on with the address that works, even if the add-on link has expired in the meantime;
- if nothing works any more, it asks your add-ons again and goes on with **the same file** (same name and size) from another
  link. Without an identical copy the film stops;
- if the source only has the beginning of the film, it looks for the whole one in the same way. If there is none it plays what
  there is, and the source goes last in the list, marked "Incomplete file" (MKV files only);
- sources on servers that failed in the last 15 minutes go last, marked "Unstable server".

## Security

- The address of your add-on can contain the key of your debrid service. It stays on the TV, readable only by Stremux, and it
  never appears on the page or in the log.
- The add-on and the films only answer the TV itself. From the home network you can open the status page, without a password:
  it shows whether a film is playing and how big the file is, never its title. Changing the settings needs the access code.
- After starting, the program gives up root privileges.
- When a film slows down it tries to connect to your router and to `1.1.1.1`, to find out where the problem is. It sends no
  data, and there is no telemetry.

## Troubleshooting

- **Saving the add-on fails**: check that the address opens in a browser and ends with `manifest.json`.
- **Stremio Web cannot add it**: the terminal window of step 1 must be open. Use Chrome, Edge or Firefox.
- **The sources do not appear on the TV**: check that `http://<TV address>:7010` opens. If it does not, install again.
- **The film still stops**: look at the latest events on the status page while it happens.
- The log is `/tmp/stremux.log` on the TV. It contains no titles, links or keys, so you can attach it to an issue. It does name the servers that answered, which shows what services you use.

## Development

No dependencies, and the code must stay compatible with **Node 8**, the one on 2020 TVs. The tests use a fake add-on and a fake
server:

```sh
node test/test.js
node test/faults.js
node test/recovery.js
node test/requests.js
sudo env "PATH=$PATH" sh test/install.sh   # the installer, on Linux only
```

On GitHub they run by themselves on every change to `main` and on every pull request.

To try your changes on the TV: `./install.sh root@<TV address>` copies the files of this folder.

## Notes

Stremux provides no content, sources or accounts: it only downloads the links your own add-ons already give you. It is not
affiliated with Stremio or LG. Rooting and changing your TV is at your own risk.

[MIT licence](LICENSE)
