# Encore Server

Encore's library, streaming and song identifying, run on a NAS or homelab instead of your own computer. It shares its core with the desktop app (`src/core`).

It's a work in progress. It has the HTTP API and the web app. Phone app support and the desktop app's "Connect to server" are coming next (see [ROADMAP.md](../ROADMAP.md)).

## Running it

```yaml
services:
  encore:
    image: ghcr.io/vultify/encore-server
    ports:
      - "4533:4533"
    volumes:
      - /path/to/music:/music
      - ./encore-data:/data
    restart: unless-stopped
```

The image runs as user 1000, so the `encore-data` folder has to be writable by that user. Mount the music folder read-only (`/path/to/music:/music:ro`) unless you want "Save to file" to write identified tags into your songs.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `4533` | The port it listens on. |
| `ENCORE_MUSIC_DIR` | `/music` | The music folder it reads. |
| `ENCORE_DATA_DIR` | `/data` | Where the library, covers and sign-in details are kept. |
| `ENCORE_SCAN_MINUTES` | `60` | How often it checks the music folder for new songs, in minutes, or `0` for never. Songs on the server's own drives show up within seconds anyway, but a network share or Docker Desktop doesn't tell the server about new files. Each check can wake sleeping NAS drives, which is why it's hourly. |
| `ENCORE_TRUST_PROXY` | `false` | Set to `true` behind a reverse proxy (Caddy, Traefik, Nginx), so wrong passwords are counted per visitor instead of locking everyone out together. Only when the server can't be reached except through the proxy. |

Open `http://<server-address>:4533` in a browser. The first person to open a new server picks its password, so set it up straight away. After that the server reads the music folder, showing its progress, and the library opens.

## The web app

The same interface as the desktop app, in any browser. A few things only the desktop app can do are left out: the tray, the mini player and its shortcut, window buttons, picking music folders, dropping files in, starting at sign-in, and updates (the server updates when a new image is pulled). New songs in the music folder show up by themselves, and Settings has a Scan now button for when you've just added some and they aren't there yet.

Each browser keeps its own look, volume, equalizer and queue. The library, playlists, listening history and identified songs live on the server and are shared by every device.

With "Identify new songs automatically" on in Settings, the server looks up new songs that are missing an album or cover by itself, even with no browser open. That switch is kept on the server, so it's the same in every browser. Matches are never applied on their own: they wait in Local files until you pick or skip each one, from any device.

To identify songs by their sound too, click Connect to AcoustID under Music in Settings and approve the code at acoustid.org with your free AcoustID account. The connection is kept in `server.db`, so deleting it to reset the password also disconnects AcoustID.

On a phone it switches to a phone layout: tap a song to play it, and tap ⋯ for its menu. Adding the page to your home screen uses Encore's logo.

Forgot the password? Stop the server, delete `server.db` from the data folder, and start it again. Your library stays, and the next visit picks a new password. "Identify new songs automatically" is also kept in `server.db`, so it goes back to off, and any new songs still waiting to be looked up are dropped.

## The API

Everything except the web app's page and files, `GET /api/status`, `POST /api/setup` and `POST /api/sign-in` needs the sign-in cookie.

| Request | What it does |
|---|---|
| `GET /api/status` | Version, whether a password still needs setting, whether you're signed in, and scan progress. |
| `POST /api/setup` `{ "password": "..." }` | Sets the first password, at least 8 characters, and signs you in. |
| `POST /api/sign-in` `{ "password": "..." }` | Signs in. After ten tries in 15 minutes without the right password, that address has to wait. |
| `POST /api/sign-out` | Signs this device out. |
| `POST /api/call/<channel>` `{ "args": [...] }` | The same library, playlist and identify messages the desktop app sends, from `Channels` in `src/shared/api.ts`. Answers `{ "result": ... }`. |
| `GET /api/events` | Server-sent events for scan progress, new songs and identify results, named by channel. |
| `GET /media/track/<id>` | Streams a song, with seeking. |
| `GET /art/local/<id>`, `/art/thumb/<id>`, `/art/preview/<id>` | A cover, its small copy, or a match's cover while reviewing. |

## Building and testing

```
npm run build:server            # builds server/dist/index.mjs and the web app into server/dist/web
npm run server                  # runs it (set ENCORE_MUSIC_DIR and ENCORE_DATA_DIR)
npx playwright test server web  # tests the built server, and the web app in Chromium
docker build -t encore-server .
```

The web app tests need Playwright's Chromium (`npx playwright install chromium`), or set `CHROMIUM_PATH` to a Chromium that's already installed.

The image builds for both Intel/AMD and ARM with `docker buildx build --platform linux/amd64,linux/arm64 .`. GitHub Actions builds and checks both on every branch, and publishes to `ghcr.io/vultify/encore-server` when a version tag is pushed.
