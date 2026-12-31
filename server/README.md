# Encore Server

Encore's library, streaming and song identifying, run on a NAS or homelab instead of your own computer. It shares its core with the desktop app (`src/core`).

Use it from any browser, on a phone too, or connect the desktop app (see [The desktop app](#the-desktop-app)). What's next is in [ROADMAP.md](../ROADMAP.md).

I've tested it with local folders and a Windows network share, but not on a physical NAS. [Back up your library](#back-up-and-restore-the-library) before updating, and see [how to help test](#testing-on-a-nas).

## Running it

**Keep `/data` private.** On Linux, use a local volume that supports owner-only permissions. Encore checks the database and its SQLite files before startup and restore. If it cannot restrict access, check the volume and the configured PUID. This applies even if you never connect to AcoustID.

**Use [HTTPS](#tailscale-https-and-listening-away-from-home) when connecting from another device**, even at home. The Compose example exposes plain HTTP on port 4533. Anyone who can read that traffic can see your setup token, password or session cookie.

```yaml
services:
  encore:
    image: ghcr.io/vultify/encore-server:1.2.0
    ports:
      - "4533:4533"
    volumes:
      - /path/to/music:/music:ro
      - ./encore-data:/data
    restart: unless-stopped
```

Save that as `compose.yaml`, change the music path, run `docker compose up -d`, then [set the first password](#set-the-first-password). To update later, change the version and run `docker compose up -d` again. Your library, password and signed-in devices stay in the data folder. Use `latest` to follow stable releases or keep the version number to choose when to upgrade.

Encore runs as user 1000 unless you set `PUID` and `PGID`, and makes the `encore-data` folder that user's when it starts, whoever made it. Set them to the user that owns your music, so Encore can read it: `99` and `100` on Unraid, or the numbers `id` prints for your user on a Synology or other Linux system. Encore never changes who owns your music. If you drop the container's capabilities (`cap_drop: [ALL]`), run it with `user:` instead, on a data folder that user owns already.

Keep the music and data folders separate. Mount additional music folders directly under `/music` instead of linking to them. Keep song paths inside the container stable. Restoring the original mapping makes missing songs available again. For music on another machine, see [SMB and NFS shares](#smb-and-nfs-shares).

The example mounts your music read-only. Playback and library edits still work. To let **Save to file** write tags into your songs, remove `:ro` from the music mount, give the container user write access to those files and run `docker compose up -d` again. Keep `/data` writable in either case. Saving tags needs space for one temporary copy of the song in `/data` and one beside the original.

| Variable | Default | What it does |
|---|---|---|
| `PUID` | `1000` | The user Encore runs as. |
| `PGID` | `1000` | The group Encore runs as. |
| `PORT` | `4533` | The port it listens on. |
| `ENCORE_MUSIC_DIR` | `/music` | The music folder it reads. Use a real directory or mount point. Encore skips symbolic links and junctions. |
| `ENCORE_DATA_DIR` | `/data` | Where the library, covers and sign-in details are kept. |
| `ENCORE_SCAN_MINUTES` | `60` | Default minutes between scheduled scans, or `0` for off. A saved schedule in Settings overrides this until you choose **Server default**. |
| `ENCORE_TRUST_PROXY` | `false` | Set to `true` behind a reverse proxy (Caddy, Traefik, Nginx) or `tailscale serve`, so wrong passwords are counted per visitor instead of locking everyone out together. Only when the server can't be reached except through the proxy. |

## Unraid

The [Encore Server template](../templates/encore-server.xml) is ready for testing. You can add it by hand before it appears in Community Apps.

1. Copy the template XML to `/boot/config/plugins/dockerMan/templates-user/my-encore-server.xml` on Unraid. Keep any existing user template and appdata intact.
2. Open **Docker → Add Container**, select **encore-server** from the user templates and change **Repository** to `ghcr.io/vultify/encore-server:1.2.0`.
3. Set **Music** to your music share. It mounts read-only at `/music`. Leave **Appdata** at `/mnt/user/appdata/encore-server` or choose a dedicated private local folder. Encore changes ownership of files under this folder. Never point it at the whole appdata share or your music.
4. If port 4533 is taken, change the host port. Under advanced settings, the user and group IDs default to 99 and 100. They need read access to your songs. The default scan interval is 60 minutes. You can turn scheduled scans off in Encore Settings.
5. Apply the template and [set the first password](#set-the-first-password). The **WebUI** shortcut uses plain HTTP. Use an [HTTPS address](#tailscale-https-and-listening-away-from-home) from other devices. Leave proxy trust off while the HTTP port is reachable directly.

For an upgrade, keep the same appdata folder and music mappings. To follow stable releases, switch **Repository** back to `ghcr.io/vultify/encore-server:latest`.

<a id="help-test-the-beta"></a>

## Testing on a NAS

I don't have a physical NAS, so reports from people who do help most. Back up your library first, and keep the music mount read-only.

- **Setup:** does it start, find your songs and play them? Include your NAS model and whether the music is local, SMB or NFS.
- **Sleeping drives:** does the hourly scan wake them? There's a [short test](#sleeping-nas-drives).
- **Listening:** try a phone, the desktop app, and away from home over Tailscale.

[Open an issue](https://github.com/Vultify/encore/issues) with the Encore version, what you did and what happened. Leave out passwords, setup tokens, private paths and addresses.

## SMB and NFS shares

When you return to Encore, the server reuses missing-file checks across devices for up to a minute. Songs can stay greyed out after a share reconnects until Encore checks again. To refresh them immediately, go to **Settings** and click **Scan now**.

Mount each SMB (Windows) or NFS share on the Docker host **before starting Encore**. Check that you can see the songs in each host folder. If Encore starts automatically at boot, make sure the shares mount first.

**Already have a library?** Keep your existing music and data mappings. Moving a share from `/music` to `/music/albums` leaves the old songs marked missing and imports them under new IDs. Your playlists, likes and history stay with the original IDs.

### Add a share to an existing library

If `/mnt/albums` already maps to `/music`, add just the line for the second share. In this example, `/mnt/albums/live` must already exist as an empty folder on the first share. Docker can't create it on a read-only mount. Mount both shares on the host before starting Encore.

```yaml
    volumes:
      - /mnt/albums:/music:ro
      - /mnt/live:/music/live:ro
      - ./encore-data:/data
```

### Start a new library

For one share, replace `/path/to/music` in the Compose example with the host mount point. For multiple shares, give each one its own folder under `/music`. Here's an example with an SMB share at `/mnt/albums` and an NFS export at `/mnt/live`.

```yaml
    volumes:
      - /mnt/albums:/music/albums:ro
      - /mnt/live:/music/live:ro
      - ./encore-data:/data
```

### Apply changes and recover missing songs

Run `docker compose up -d` after editing the Compose file. Keep `/data` on local, writable storage. If Encore reports a permission problem, check that its `PUID` and `PGID` can open the folders and read the songs through the host mounts.

- **The host mounted or remounted a share after Encore started.** Docker may still show Encore an empty folder or the old mount. Once the songs are visible on the host, run `docker compose restart encore` to pick up the mount and start a scan.
- **The connection recovered without a remount, or you added songs on the NAS.** Network shares can miss file change notifications. Click **Scan now** in **Settings** or wait for the next scheduled scan (hourly by default, configurable in Settings). If songs are still missing, check the host folders and restart Encore as described above.

## Set the first password

Only someone with the setup token can choose the first password. Keep the data folder private and separate from your music share. Existing servers with a password skip this step.

1. Start the server and copy the token from its private setup file.
   - With **Docker Compose**, in the folder with your Compose file, run `docker compose up -d`, then `docker compose exec encore cat /data/setup-token`.
   - On **Unraid**, open the Docker tab and start the Encore container. Click its icon, choose **Console** and run `cat /data/setup-token`.
2. Open Encore in a browser using [HTTPS](#tailscale-https-and-listening-away-from-home) or `http://localhost:4533` on the server itself. Encore warns for all HTTP addresses, including localhost. On localhost the request stays on this machine. Over a network, plain HTTP exposes both the token and the password.
3. Paste the token into the setup form and choose a password of at least 8 characters. Once setup succeeds, Encore removes the token file. Use just the password to sign in on other devices.

If the server restarts before you finish, read the file again. Each restart replaces the unused token. If you changed `ENCORE_DATA_DIR`, look for `setup-token` in that folder instead of `/data`.

## Manage devices and change the password

In the web app, open **Settings** and find **Encore Server**. Everyone who signs in shares the same library and can manage its devices.

- **Manage devices** lists each browser or desktop sign-in separately. Check the sign-in time and approximate last activity, then use **Sign out** beside another device to revoke its access. **Sign out all devices** includes this browser.
- **Change password** requires the current password and signs out every device. Use this if someone else knows the old password. Signing out alone still lets them sign back in.
- If you don't know the password, [reset it on the server](#reset-a-forgotten-password).

Encore keeps a short device label and timestamps with each session. Labels come from the app or browser and can be inaccurate. Older sessions appear as **Unknown device**. The list doesn't store IP addresses or full browser headers. Activity timestamps update about once an hour. Sessions expire after 30 days without use, including existing sessions. Leaving an event stream open doesn't extend that time.

## Reset a forgotten password

This signs out every device, disconnects AcoustID, turns off automatic identification and clears the queue of songs waiting for lookup. Your music, playlists, likes, history and matches already waiting for review stay in place.

1. Stop Encore. For Docker Compose, run `docker compose stop encore`. On Unraid, choose **Stop** for the container on the Docker tab.
2. On the host, locate the folder mapped to `/data`. That's `./encore-data` in the Compose example. On Unraid, check the host path for `/data` in the container settings.
3. Move `server.db` and any `server.db-wal`, `server.db-shm` and `server.db-journal` files together to a new private folder outside the data and music folders. Keep them secure because they contain sign-in and connection details. Leave `library.db` and its files in place.
4. Run `docker compose start encore` or choose **Start** on Unraid. [Set the first password](#set-the-first-password) with the new token, then sign in again on each device.

## Back up and restore the library

Run these commands on the server host from the folder with your Compose file. They use the same data volume and user as the server. Browsers and connected desktop apps cannot run them.

You can take a snapshot while the server is running.

```sh
docker compose run --rm encore encore-start backup
```

The command prints the snapshot's path inside the container. With the example mounts above, `/data/backups` is `./encore-data/backups` on the host. Keep a private copy on another drive. The snapshot contains song paths, playlists, likes, matches and listening history. Back up your music, covers and `server.db` separately. That last file holds sign-in details, the AcoustID connection and server settings.

**Restoring replaces the whole library for every device.** Close connected apps and browser tabs. Use only a trusted snapshot from this server with the same music mount. Put it in the backups folder if needed. Stop the server, then replace `example.db` below with the actual filename.

```sh
docker compose stop encore
docker compose run --rm encore encore-start restore /data/backups/example.db --confirm
```

On success, the command prints the path to a safety copy of the previous library. Run `docker compose start encore`, reconnect and check your playlists. To undo the restore, stop the server again and restore that safety copy. The server scans the mounted music folder on startup, so files added since the snapshot can reappear.

Without Docker, use the server account and the same `ENCORE_DATA_DIR` as usual. Run `npm run server -- backup` or, with the server stopped, `npm run server -- restore /path/to/example.db --confirm`.

If the current library is missing, damaged or unable to upgrade, leave the server stopped. Preserve the entire data folder first. Move `library.db` and any `library.db-wal`, `library.db-shm` and `library.db-journal` files together to a separate folder. Copy a known good standalone snapshot into the data folder as `library.db`. Check that the server user can read and write it and start a compatible server version. Keep the original files until you verify recovery.

## Library upgrades

Before a schema upgrade, the server saves a verified copy of `library.db` under `ENCORE_DATA_DIR/backups` (normally `/data/backups` inside Docker). Encore creates the backup folder with owner-only access on Linux. For recovery, use the container user (the configured `PUID`) or a host administrator account. Allow space for a copy of the library and keep separate backups of your music, covers and server sign-in data. If the backup fails, check free space and the container user's write permissions, then restart the container. Stop the container before any [manual recovery](#back-up-and-restore-the-library).

## Tailscale: HTTPS and listening away from home

Encore doesn't open itself to the internet. Use [Tailscale](https://tailscale.com), a free private network between your own devices, to reach it securely at home and away. You don't need to forward a port on your router. To prevent direct HTTP access from your home network, also change the port mapping as shown below.

1. Install Tailscale on the server's machine (not inside the Encore container) and sign in. On a NAS, use its Tailscale app or package. On Arch Linux, for example:
   ```
   sudo pacman -S tailscale
   sudo systemctl enable --now tailscaled
   sudo tailscale up
   ```
   `tailscale up` prints a link to sign in with.
2. Get the server's Tailscale address, which starts with `100.`: `tailscale ip -4`.
3. Install the Tailscale app on your phone or laptop, sign in to the same account, and turn it on.
4. Give the server an HTTPS address. In the Tailscale admin console, open DNS and turn on HTTPS Certificates (MagicDNS has to be on too, which it is by default). Then, on the server's machine:
   ```
   sudo tailscale serve --bg 4533
   ```
   It prints the address, like `https://<machine-name>.<tailnet-name>.ts.net`, and keeps serving it after restarts. `sudo tailscale serve reset` turns it off.
5. Open that `https://` address on every device, at home and away. Tailscale connects devices on the same network directly, so it's just as fast at home.

The certificate is a real one, so the browser shows a padlock with no warnings. Certificates are listed publicly, so the machine and tailnet names in the address can be seen by anyone; pick names you don't mind being public.

Replace the Compose `ports` section with the following settings to keep plain HTTP on the server itself and let Encore trust the Tailscale proxy. Run `docker compose up -d` to apply the change.
```yaml
    ports:
      - "127.0.0.1:4533:4533"
    environment:
      - ENCORE_TRUST_PROXY=true
```
Tailscale tells Encore which device each request came from, and `ENCORE_TRUST_PROXY` makes Encore use it, so wrong passwords lock out only the device that typed them. Without it, every device shares one count. Only turn it on together with the `127.0.0.1` port, or a device on home Wi-Fi could pretend to be another one.

If you'd rather use your own domain name with a reverse proxy (Caddy, Traefik, Nginx), use HTTPS. Set `ENCORE_TRUST_PROXY=true` only when all connections to Encore go through that proxy.

Away from home, how fast songs start depends on the home internet's upload speed. A 320 kbps MP3 needs about 0.3 Mbps and CD-quality FLAC about 1 Mbps, so even a slow upload handles a few at once.

## Sleeping NAS drives

Many NAS boxes spin their drives down after a quiet spell to save power and noise. Waking them takes a few seconds, so the first song after a long break can take 5 to 10 seconds to start. That's the drive, not Encore.

Once music is playing, Encore keeps it moving: near the end of each song it reads the start of the next one, so the drive is awake in time and the next song starts without a wait.

Encore tries not to wake the drives on its own:

- Songs on the server's own drives are noticed the moment they're added, with no polling.
- In the browser or connected desktop app, open **Settings → Music → Scheduled scans**. Choose **Hourly**, **Every 6 hours**, **Daily** or **Off**. The change applies immediately to the whole server and survives restarts. **Server default** follows `ENCORE_SCAN_MINUTES` (normally hourly).
- **Off** stops the timer. A scan already running can finish. Startup scans, folder watching and **Scan now** still work. Network shares can miss folder changes, so scan manually after adding music if needed.
- The library, covers and sign-in details live in the data folder. Putting `/data` on an SSD or the system drive, rather than the music drives, keeps browsing from waking them.

I haven't verified whether hourly scans wake physical NAS drives. If your NAS reports drive standby without waking the disks, you can help test it.

1. Keep the data folder on another drive. Let the startup scan finish, pause playback and avoid other activity on the music share.
2. Select **Off**, then **Hourly** to start a fresh timer. Note the time. Check that the music disks are asleep just before the hour is up. Check again just after the scheduled scan.
3. Select **Off** and repeat for the same length of time. If the disks never enter standby, the result is inconclusive. Restore your usual schedule afterward.

Please report the NAS model, share type (SMB, NFS or local), standby timeout and drive state before and after each check. Leave out private paths and addresses.

## The web app

The same interface as the desktop app, in any browser. A few things only the desktop app can do are left out: the tray, the mini player and its shortcut, window buttons, picking music folders, dropping files in, starting at sign-in, and updates (the server updates when a new image is pulled). New songs in the music folder show up by themselves, and Settings has a Scan now button for when you've just added some and they aren't there yet.

Each browser keeps its own look, volume, equalizer and queue. The library, playlists, listening history and identified songs live on the server and are shared by every device.

With "Identify new songs automatically" on in Settings, the server looks up new songs that are missing an album or cover by itself, even with no browser open. That switch is kept on the server, so it's the same in every browser. Matches are never applied on their own: they wait in Local files until you pick or skip each one, from any device.

Each external lookup has 15 seconds to finish, including any artwork redirects. Encore stops downloading at 4 MiB for lookup results or 10 MiB for a cover. A missing cover doesn't prevent you from applying a match.

Across all devices, Encore allows four expensive library or lookup requests at once. Separate limits allow four bulk reads (songs, playlists, saved matches or listening stats), eight remote cover previews and 128 local thumbnail requests. If a group is full, extra requests get HTTP 429 with a one-second retry hint. Playback, server status and stopping a lookup stay available.

To identify songs by their sound too, click Connect to AcoustID under Music in Settings, then Open acoustid.org and approve Encore with your free AcoustID account. The server needs the original key for automatic lookups. It stores the key unencrypted in `server.db`. Keep the data folder and backups private, outside the music share. See [Encore privacy](../PRIVACY.md) for how to revoke a key.

On a phone it switches to a phone layout: tap a song to play it, and tap ⋯ for its menu. Adding the page to your home screen uses Encore's logo.

Forgot the password? [Reset it on the server](#reset-a-forgotten-password).

## The desktop app

The desktop app can play the server's library instead of the music on its own computer. Use [Encore 1.2.0 or later](https://github.com/Vultify/encore/releases/latest). If the server is new, [set the first password](#set-the-first-password) in a browser. Then open **Settings**, find **Encore Server** and click **Connect**. Enter the full `https://` address and the server password. Leaving off `https://` makes Encore use plain HTTP.

Songs and covers stream from the server, and the library, playlists, likes, listening history and identified songs are the server's, the same as in the web app. The tray, mini player, shortcut, equalizer, volume and look stay on the computer. Dropping files in and music folders are left out, since the music lives on the server; Settings has a Scan now button instead.

If the server stops answering, Encore says so and picks back up once it's reachable again. If the server signs the computer out, as after a password reset, Settings asks for the password again. Disconnect in Settings goes back to the computer's own library, which is left exactly as it was. If Encore can't confirm sign-out, retry when the server is reachable. The computer has already switched to local music. If you choose **Continue** or quit before sign-out finishes, the session may remain active on the server. The sign-in is locked away like the AcoustID connection, so on Linux it needs a keyring.

## The API

Everything except the web app's page and files, `GET /api/status`, `POST /api/setup` and `POST /api/sign-in` needs the sign-in cookie.

| Request | What it does |
|---|---|
| `GET /api/status` | Version, whether a password still needs setting, whether you're signed in, and scan progress. |
| `POST /api/setup` `{ "setupToken": "...", "password": "..." }` | Uses the single-use [setup token](#set-the-first-password) to set the first password (at least 8 characters) and sign you in. |
| `POST /api/sign-in` `{ "password": "..." }` | Signs in. After ten tries in 15 minutes without the right password, that address has to wait. |
| `POST /api/sign-out` | Signs this device out. |
| `GET /api/devices` | Lists active sign-ins, with a device ID, label, current device flag and timestamps in milliseconds. |
| `POST /api/revoke-device` `{ "id": "..." }` | Signs out one other device by its device ID. |
| `POST /api/sign-out-all` `{}` | Signs out all devices, including this one. |
| `POST /api/change-password` `{ "currentPassword": "...", "newPassword": "..." }` | Changes the password and signs out all devices. Password attempts share the sign-in limit. Across all addresses, two password checks can run at once and eight more can wait. |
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

From the repository root, run `docker build -t encore-server:test .` and `server/test-image.sh encore-server:test` to check the image locally. To test an upgrade from the beta, run `server/test-image-upgrade.sh ghcr.io/vultify/encore-server:1.2.0-beta.1 encore-server:test` with port 4533 free. To publish a tested release for Intel/AMD and ARM, sign in to GHCR and run `docker buildx build --platform linux/amd64,linux/arm64 -t ghcr.io/vultify/encore-server:VERSION --push .`. Replace `VERSION` with the release number without the leading `v`. Add `-t ghcr.io/vultify/encore-server:latest` only for stable releases.
