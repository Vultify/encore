# Encore Roadmap

Build order for Encore. Each phase ends with a working, tested checkpoint that gets committed and pushed.

## Phase 0: Plan
- [x] Name, goals, and must-have features
- [x] Design mockup (Stage layout, floating player dock, mini player, adaptive album color)
- [x] Project folder, roadmap, README, license, changelog

## Phase 1: Foundation
- [x] Scaffold the app with Electron, React, TypeScript, and Vite
- [x] Frameless window with a custom title bar (minimize, maximize, close to tray)
- [x] Design tokens: colors, spacing, radii, and the Manrope font bundled locally
- [x] Stage layout shell: top nav pill, now playing stage, library panel, player dock
- [x] Private GitHub repo and first push

## Phase 2: Local music
- [x] Drag and drop files and folders anywhere in the window
- [x] Read song tags and album art (MP3, FLAC, WAV, M4A)
- [x] Fallbacks for untagged songs: artist and title from "Artist - Title" file names, cover from a cover.jpg or folder.jpg beside the song
- [x] Save the library in a local SQLite database
- [x] Play, pause, seek, volume, previous, and next
- [x] Progress and time in the player dock

## Phase 3: Library and playlists
- [x] Library tabs: Playlists, Albums, Artists, Local files
- [x] Create, rename, reorder, and delete playlists
- [x] Add songs to playlists, plus Liked Songs
- [x] Search across songs, artists, albums, and playlists
- [x] Remove from library (right-click a song). Only removes it from Encore, never deletes the file
- [x] Songs whose file is missing show greyed out with "File not found"

## Phase 4: Song recognition
- [x] "Identify songs" button that looks up songs missing an album or cover, in the background with progress
- [x] Search by artist and title (from tags or the file name) on the free iTunes search, no account needed
- [x] Review screen showing the top few matches side by side with covers, to pick one or skip
- [x] Save the picked album, track number, year, and cover in Encore's library
- [x] Optional "Save to file" that writes the tags into the song file itself
- [x] Backup for songs with meaningless names: identify by sound with AcoustID (needs a free AcoustID key in `.env`), marked as "may be wrong"

## Phase 5: Playback experience
- [x] Shuffle and repeat (off, all, one)
- [x] Queue and Up next panel
- [x] Now playing view
- [x] Adaptive accent color pulled from the playing album art, teal at rest

## Phase 6: Desktop integration
- [x] Close to the system tray and keep playing
- [x] Tray menu: show Encore, mini player, play/pause, next, quit
- [x] Mini player window: glass pill at the bottom center of the screen
- [x] Global keybind Ctrl + Alt + Space to show or hide the mini player
- [x] Media keys and the Windows media controls
- [x] Remember window size, volume, and last song

## Phase 7: Polish and 1.0.0
- [x] Home: listening stats and a live mix of top songs
- [x] Animations, empty states, and loading states
- [x] Settings: keybind, accent color, music folders, identify new songs automatically
- [x] Equalizer: ten bands, presets, and Custom, opened from the player dock
- [x] App icon and Windows installer: installs per user with no admin prompt, installs silently with `/S`, and upgrades cleanly over older versions, so it works with winget
- [ ] Start with Windows option, tested in the installed app
- [x] In-app updates: Encore checks GitHub Releases for new versions and offers to update itself. Tested against a local stand-in for GitHub; checks reach the real Releases once the repo is public
- [x] AcoustID key in Settings, so anyone can turn on identify by sound with their own free key
- [x] Open source: MIT license, a README written for everyone, a project audit, then make the repo public
- [x] About section in Settings and a privacy note (`PRIVACY.md`)
- [x] Release 1.0.0 on GitHub Releases
- [ ] Put the privacy page live at vultify.dev/encore/privacy. The domain doesn't resolve yet, so the Privacy link in Settings goes nowhere
- [ ] winget: submit `Vultify.Encore` to Microsoft's winget catalog

## Phase 8: Encore Server
Self-host Encore on a NAS or homelab, like Immich for photos or Jellyfin for movies, and listen from a browser, the desktop app, or a phone. Using Encore on your own computer stays exactly as it is. Each step ships something usable on its own.
- [x] Split the library, database, scanning, identify, and playlist code into an Electron-free core (`src/core`), with no visible changes
- [x] Encore Server as a Docker image for Intel/AMD and ARM: HTTP API, password sign-in, streaming with seeking, and first-run setup with scan progress. The setup screens come with the web app
- [x] Web app: the same interface in any browser, with desktop-only parts (tray, mini player, global shortcut, folder picker, window buttons) hidden, and the first-run setup, sign-in and scan progress screens
- [x] A phone layout for the web app, with taps in place of double-clicks and right-clicks
- [x] Try it as a home server, with the second PC or laptop standing in for a NAS: build the image from this repo there, run it, listen from another computer and a phone over home Wi-Fi, then over mobile data with Tailscale
- [x] New music shows up without a restart wherever it's stored. Songs on the server's own drives show up within seconds through the folder watcher, which now starts over after an error and before every check. A network share or Docker Desktop doesn't tell the server about new files, so it also checks the music folder every hour (`ENCORE_SCAN_MINUTES`, or 0 for off), and Settings in the web app has a Scan now button. Hourly rather than every few minutes, to wake NAS drives as little as possible
- [ ] Find out whether the hourly check wakes a NAS's sleeping drives, from a NAS owner or a NAS of our own, and change the default if it does. No NAS to test on yet
- [x] Encore Server identifies new songs itself, even with no browser open, when "Identify new songs automatically" is on in the web app's Settings. It's one setting kept on the server, and the matches are saved on the server until they're reviewed in any browser
- [x] "Connect to server" in the desktop app's Settings, to use a server's library instead of a local one. The local library stays untouched, and the sign-in is locked away like the AcoustID connection
- [x] Switch between this computer's library and Encore Server's by reloading the window instead of restarting Encore, so it's quicker and works the same under `npm run dev`. Disconnect checks this computer's library opens first, and stays connected if it can't
- [x] Near the end of each song, Encore reads the start of the next one, so a sleeping NAS drive wakes and the next song starts without a pause. True gapless playback (no silence at all between tracks of a live album) is a separate, bigger job left for later
- [x] Docs in `server/README.md`: Docker setup, Tailscale for listening away from home, and sleeping NAS drives (the first song after a long quiet spell can take 5 to 10 seconds)
- [x] HTTPS with a padlock through `tailscale serve`, documented in `server/README.md`. Tried on the home server test: a real Let's Encrypt certificate, the `127.0.0.1` port blocks the plain address, and with `ENCORE_TRUST_PROXY=true` wrong passwords lock out only the phone that typed them
- [x] Encore Server starts whoever made its data folder, as root through Docker or as Unraid's nobody:users, and `PUID` and `PGID` pick the user it runs as. Checked on every push by `server/test-image.sh`
- [ ] Unraid Community Apps template, so Unraid users can install it from their app store
- [ ] A network share that drops out partway through a scan can't swap songs' tags and covers for guesses from their file names. Songs whose files can't be checked are skipped, and a known song whose file can't be read keeps what the library already has. Applies to a desktop drive unplugged mid-scan too
- [ ] A test that a music folder that's emptied or gone (a share that isn't mounted) keeps every song, playlist, like and identified match, so a scan can never be made to clear the library
- [ ] Say why when the music folder can't be read, like "permission denied" from the wrong `PUID` and `PGID`, instead of quietly finding 0 songs
- [ ] Save to file on a read-only music folder (`:ro`) says the folder is read-only, instead of "Couldn't save the tags"
- [ ] "Music on a network share" in `server/README.md`: mount the share on the host before Encore starts, restart Encore if the share was mounted after it, keep the container path `/music` the same (changing it makes every song new), and mount several shares as folders inside `/music`
- [ ] Try a network share with no NAS: share a copy of some music over SMB from the second PC, mount it on the laptop running the server, then play, seek, and turn the share off and on again before a scan, during a scan, and while playing
- [ ] Once everything above works on the home server test: publish the server image to `ghcr.io/vultify/encore-server`. Only a version tag publishes it, and the same tag builds a desktop release draft too, so `package.json` gets that version first. A beta tag like `v1.2.0-beta.1` doesn't move the server's `latest`
- [ ] Later, if there's demand: our own phone app (Expo), gapless playback, multiple users, transcoding with ffmpeg to save mobile data, and dropping songs into the web app to send them to the server

## Later
- [ ] Code signing (Azure Trusted Signing, about $10 a month), so Windows stops warning about an unknown publisher
- [ ] Apple Music source (needs the $99/year Apple developer account)
- [ ] Lyrics
- [x] Linux version: an AppImage that runs with only FUSE 3, adds itself to the app launcher, and updates itself. Identify by sound with the Linux fpcalc, the AcoustID key in the keyring, start at sign-in, and a `--toggle-mini-player` command for the shortcut on Wayland
- [x] Every test runs on a GitHub Windows machine (with a 1920 x 1080 screen) for each push to a branch, so changes made on Linux get checked on Windows
- [x] Release builds without the Windows PC: GitHub builds the Windows installer from the version tag, and `npm run release:linux` adds the AppImage to the same draft
- [x] Release the Linux version as 1.1.0
- [ ] Try a real update from one version to the next: 1.0.0 to 1.1.0 on Windows now, and the AppImage once the next version is out
- [ ] AUR: publish an `encore-bin` package (or whatever name is free) once AUR sign-ups reopen. Copies from a package already leave updates to the package manager

## Notes
- **Encore Server is Docker only.** Nearly every NAS runs Docker (Synology, QNAP, Unraid, TrueNAS Scale, and more). One user with a password to start. Remote access is left to Tailscale or a reverse proxy and documented, not built in, so nothing is exposed to the internet by default.
- **Phones use the web app until Encore has its own phone app.** The web app has a phone layout and can be added to the home screen. Supporting other apps through the OpenSubsonic API (Symfonium, Amperfy) was dropped in December 2026: it would need a second sign-in system to support forever, and the browser already covers phones. If our own app happens, it's Expo: it can be built and tested from Linux or Windows on a real phone, and EAS Build makes iPhone builds without a Mac. Publishing on the App Store needs the $99 a year Apple developer account.
- **New music gets to the server through the music folder, not through Encore.** People with a NAS already copy music onto it with a network drive, Syncthing or download tools, so Encore's job is noticing it. Sending songs from the web app (like Immich's photo uploads) was left out on purpose: it's the most work, has the most risk, and music, unlike photos, rarely starts out on a phone.
- **Server updates come from pulling the new image**, by hand, automatically on Unraid, or with Watchtower. The desktop app keeps updating itself.
- **Streaming speeds.** A 320 kbps MP3 or M4A needs about 0.3 Mbps (about 150 MB an hour), CD-quality FLAC about 1 Mbps (300 to 500 MB an hour), and hi-res FLAC 3 to 5 Mbps. At home songs start in under a second. Away from home the limit is the home internet's upload speed, and even 10 Mbps up handles several FLAC streams.
- **Releases never need the Windows PC.** Pushing a version tag has GitHub test everything on Windows and build the installer into a draft release, and `npm run release:linux` adds the AppImage to the same draft. The draft is published by hand once both are there. Installers are never committed, and their file names have no version, so the latest download links never change.
- **Local files are the only music source for now.** The library already records where each song comes from, so a second source like Apple Music has a place to go. Its shared source interface gets designed when that work starts, with the second source in hand, since playing protected streams likely needs a different path than local files.
- **Spotify was left out on purpose.** A test in November 2026 showed Spotify can play inside Encore using the castlabs build of Electron, signed through castlabs. But it needs a Premium subscription, re-signing after every Electron update, and Spotify's API keeps shrinking, so Encore stays local music only.
- **Song recognition never overwrites files on its own.** Matches are reviewed first and saved inside Encore. Writing tags into the file is a separate choice per song.
- **Recognition searches by name first, sound second.** Picard's sound matching got 4 out of 4 of my songs wrong (a mashup, a tribute cover, two compilations), likely because lyric-video downloads are slightly altered. Searching the iTunes catalog by artist and title is far more accurate when the name is known.
- **Apple's song search skips some albums, often explicit ones.** When the best result is a compilation or not a near-perfect fit, Encore also checks the artist's own song list, where those albums still show up. That's how *Welcome Home* finds *Good Apollo I'm Burning Star IV*.
