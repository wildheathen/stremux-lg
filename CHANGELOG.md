# Changelog

## [Unreleased]

### Added

- The status page and the log say how many requests the link of the film has received: some services disable a link after a
  number of them. When a link is refused, the log says after how many.
- When a source only has the beginning of a film, Stremux plays the whole one from another link. Such a film used to stop after
  a few minutes, and jumping ahead did not work. Without another link it plays what there is, the status page says how much of
  the film is missing, and for 15 minutes the source goes last in the list, marked "Incomplete file". It works with MKV files,
  when the add-on gives the size of the film.

## [1.3.0] - 2026-12-27

### Added

- Install, update and remove with a single command on the TV.
- Status page with charts of the last 10 minutes: buffer, download speed and film bitrate. Touch a chart to read the values
  of that moment.
- Film position in GB, data downloaded, top speed, lowest buffer and connections reopened.
- "Add to Stremio" button, when the page is opened from the PC during the installation.
- Changing the settings from the home network now needs an access code, shown at the end of the installation.

### Changed

- About five times fewer requests to the source: with the buffer full, one request covers up to 32 MB instead of 4. Some links
  stopped working after about 5000 requests, half way through a very large film. The buffer is topped up 32 MB at a time, so
  during a film it moves between about 65 and 100 MB.
- The buffer depends on the memory of the TV: still about 100 MB with 1.6 GB of RAM, from 50 to 200 MB on the others.
- New name: Stremux. It was called Proxy TV.
- The page, the log and the guide are in English. The page is in Italian if the browser is, and the guide has an Italian
  version too.
- Before reporting a problem in the home network or on the line, Stremux tries again: when the TV is very busy an answer can
  get lost.

### Fixed

- A film goes on from another link when its source hangs or sends error pages, a malformed redirect no longer closes
  Stremux, and an interrupted update or a full disk no longer leaves it broken.
- A single block that arrives too slowly no longer holds up the film for long. The buffer now counts only what the player
  can get right away, and the log says when one block made the film wait.
- The log says much more: which server refused a link and with what message, what every resumed block was doing, the start and
  end of each request and a line every 10 seconds while a film plays. It names servers, never links, keys or titles.
- The settings also accept the link of the Stremio page that installs an add-on, not only the address of the add-on itself.

## [1.2.0] - 2026-12-26

### Added

- If the link of a film expires completely, Stremux looks for the same file (same name and size) among the other sources and
  goes on from where it was.
- Sources on servers that failed in the last 15 minutes go last, marked as unstable.
- Status page, from a phone or a PC: speed, buffer and latest problems. If the film slows down it says whether the home
  network, the line or the source is to blame.

### Changed

- When all connections slow down together, Stremux waits instead of reopening them over and over.

### Fixed

- The film no longer stops when the add-on link stops answering halfway: Stremux goes on with the address that works and
  asks for a new one only if needed.
- If the source fails, Stremux keeps trying for a minute before giving up. It used to stop after a few seconds.
- The end of a file can no longer contain data from another request, and a slow block is replaced earlier.
- A malformed request no longer closes Stremux, which in any case restarts by itself after an error.
- The log reports when the buffer runs out and when the film falls back to a single connection.
- With a link that is slow to answer the film still uses 3 connections, and a stalled connection is always reopened.

## [1.1.0] - 2026-12-25

### Changed

- The film is downloaded over 3 connections, with a buffer of up to 100 MB: a short slowdown no longer stops playback.
- Memory use is fixed: about 140 MB during a film, down from 230.

## [1.0.0] - 2026-12-25

### Added

- Stremio add-on that downloads films on the TV itself, in place of the LG player.
- Settings page on the home network.

### Fixed

- "EPROTO" error when saving with some AIOStreams servers.
