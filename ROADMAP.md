# Encore Roadmap

Phase 8D is underway. Physical NAS testing is open to community testers and does not block the beta. Version numbers below are targets.

## How we ship each phase

1. Start each phase or subphase on its own branch from the latest `origin/main`. For a large phase, give each independently testable part its own subphase.
2. Add regression tests, run the relevant checks locally and open a draft pull request against `main`. List the scope, test results and any manual checks still needed.
3. Run `/code-review` with Opus 5.5 on the draft. Explicitly include drafts so the review runs. Verify findings, fix confirmed issues on the same branch and rerun the relevant tests.
4. Resolve outstanding feedback and wait for Windows tests, server tests and the Docker image build to pass on the latest commit before marking the PR ready and merging.
5. After merging, branch from the updated `origin/main` for the next milestone.

## Release planning

- [ ] Ship the new AcoustID connection before [user keys become required on January 1, 2027](https://acoustid.org/webservice). If 1.2.0 needs more time, backport the desktop change and its tests to the 1.1.0 line for 1.1.1. Verify the update and explain how to reconnect.
- [ ] Aim for 1.2.0 after the library, security and NAS checks below. Follow with large-library performance in 1.3.0, maintenance and distribution in 1.4.0, and playback features from 1.5.0 onward. Revisit advanced server features for 2.0 based on demand.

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
- [x] In-app updates: Encore checks GitHub Releases for new versions and offers to update itself. Tested against a local stand-in for GitHub; checks reach the real Releases once the repo is public
- [x] AcoustID key in Settings, so anyone can turn on identify by sound with their own free key
- [x] Open source: MIT license, a README written for everyone, a project audit, then make the repo public
- [x] About section in Settings and a privacy note (`PRIVACY.md`)
- [x] Release 1.0.0 on GitHub Releases

## Desktop releases through 1.1.0
- [x] Linux version: an AppImage that runs with only FUSE 3, adds itself to the app launcher, and updates itself. Identify by sound with the Linux fpcalc, the AcoustID key in the keyring, start at sign-in, and a `--toggle-mini-player` command for the shortcut on Wayland
- [x] Every test runs on a GitHub Windows machine (with a 1920 x 1080 screen) for each push to a branch, so changes made on Linux get checked on Windows
- [x] Release builds without the Windows PC: GitHub builds the Windows installer from the version tag, and `npm run release:linux` adds the AppImage to the same draft
- [x] Release the Linux version as 1.1.0

## Phase 8: Encore Server
Self-host Encore on a NAS or homelab, like Immich for photos or Jellyfin for movies, and listen from a browser, the desktop app, or a phone. Using Encore on your own computer stays exactly as it is. Each step ships something usable on its own.
- [x] Split the library, database, scanning, identify, and playlist code into an Electron-free core (`src/core`), with no visible changes
- [x] Encore Server as a Docker image for Intel/AMD and ARM: HTTP API, password sign-in, streaming with seeking, and first-run setup with scan progress. The setup screens come with the web app
- [x] Web app: the same interface in any browser, with desktop-only parts (tray, mini player, global shortcut, folder picker, window buttons) hidden, and the first-run setup, sign-in and scan progress screens
- [x] A phone layout for the web app, with taps in place of double-clicks and right-clicks
- [x] Try it as a home server, with the second PC or laptop standing in for a NAS: build the image from this repo there, run it, listen from another computer and a phone over home Wi-Fi, then over mobile data with Tailscale
- [x] New music shows up without a restart wherever it's stored. Songs on the server's own drives show up within seconds through the folder watcher, which now starts over after an error and before every check. A network share or Docker Desktop doesn't tell the server about new files, so it also checks the music folder every hour (`ENCORE_SCAN_MINUTES`, or 0 for off), and Settings in the web app has a Scan now button. Hourly rather than every few minutes, to wake NAS drives as little as possible
- [x] Encore Server identifies new songs itself, even with no browser open, when "Identify new songs automatically" is on in the web app's Settings. It's one setting kept on the server, and the matches are saved on the server until they're reviewed in any browser
- [x] "Connect to server" in the desktop app's Settings, to use a server's library instead of a local one. The local library stays untouched, and the sign-in is locked away like the AcoustID connection
- [x] Switch between this computer's library and Encore Server's by reloading the window instead of restarting Encore, so it's quicker and works the same under `npm run dev`. Disconnect checks this computer's library opens first, and stays connected if it can't
- [x] Near the end of each song, Encore reads the start of the next one, so a sleeping NAS drive wakes and the next song starts without a pause. True gapless playback (no silence at all between tracks of a live album) is a separate, bigger job left for later
- [x] Docs in `server/README.md`: Docker setup, Tailscale for listening away from home, and sleeping NAS drives (the first song after a long quiet spell can take 5 to 10 seconds)
- [x] HTTPS with a padlock through `tailscale serve`, documented in `server/README.md`. Tried on the home server test: a real Let's Encrypt certificate, the `127.0.0.1` port blocks the plain address, and with `ENCORE_TRUST_PROXY=true` wrong passwords lock out only the phone that typed them
- [x] Encore Server starts whoever made its data folder, as root through Docker or as Unraid's nobody:users, and `PUID` and `PGID` pick the user it runs as. Checked on every push by `server/test-image.sh`

## Phase 8A — Library and file safety

Use the same protections for local drives and network shares.

- **8A.1 — Scan and tag safety.** Protect metadata, handle empty streams, isolate tag writes and reduce the cost of rescans.
- **8A.2 — Migration safety.** Back up the library before schema changes and test recovery.
- **8A.3 — Track IDs and indexes.** Keep IDs stable and speed up removals.
- **8A.4 — Storage errors and file tests.** Explain inaccessible folders and verify interrupted reads, external edits and read-only mounts across formats.
- **8A.5 — Manual backup and restore.** Add controls and document desktop and server recovery.

### Scans and library integrity

- [x] Skip files whose size or modification time cannot be checked. Retry failures on later scans.
- [x] Keep a known song's tags, cover and last good file details when reading fails. Keep filename guesses for new, readable songs with missing tags.
- [x] Test that an empty or missing folder preserves songs, playlists, likes, listening history and identified matches through a restart and reconnection.
- [x] Prevent an in-progress scan from adding a removed song back.
- [x] Stop reusing track IDs after removal. Test stale queues and requests from another device against a newly added song.
- [x] Handle zero-byte streams without throwing.
- [x] Test empty and corrupt replacements and recovery on the next successful scan.
- [x] Exercise downloads that change during a read and a share that drops between directory listing and file checks.
- [x] Distinguish an empty folder from an unavailable share or permission failure. Show the reason and a useful next step, including checking PUID and PGID.

### Save tags to file

- [x] Use unique temporary copies and clean up only files Encore created. Ignore them in scans and folder watches.
- [x] Reject overlapping saves to the same path and check for file changes before replacement.
- [x] Simulate an external edit during a save and verify the edited original survives.
- [x] Keep identified matches if writing or rereading fails. Distinguish a failed save from a successful write followed by a failed library refresh.
- [x] Check the read-only mount error message on a real `:ro` volume.
- [x] Verify audio length, tags, cover and failure cleanup for MP3, FLAC, WAV and M4A.

### Database protection and quick improvements

- [x] Read only file size and modification time when checking for changed tracks.
- [x] Back up existing libraries before migrations and test interrupted upgrades and recovery.
- [x] Index `plays.track_id` and `playlist_entries.track_id` in a new migration. Verify existing libraries keep their data.
- [x] Offer manual backup and restore. Document recovery for desktop and server.
- [x] Review Phase 8A. Verify interrupted restores, private backup files and stable IDs, and measure large library updates.

## Phase 8B — Server security

- [x] Report failed sign-outs and let the user retry. Resolve the high and critical build dependency advisories and review production advisories. Test packaged apps after upgrades.
- [x] Require a single-use setup token for a new server. Document setup and password recovery for Docker and Unraid.
- [x] Add password changes, a device list, individual session revocation and Sign out all devices. Reduce the idle timeout from 180 to 30 days and limit simultaneous password checks.
- [x] Recommend HTTPS, warn before sending credentials over plain HTTP and make the Docker example mount music read-only by default.
- [x] Explicitly allowlist server operations. Enforce music folder boundaries for scans, watchers, streams, artwork and tag writes.
- [x] Set timeouts for external lookups, check artwork redirects and enforce download limits while streaming. Limit concurrent expensive server requests.
- [x] Review server AcoustID key storage. Update [privacy information](PRIVACY.md) for Linux and server use. Give Settings a working Privacy link until the public page is live.
- [x] Enable automated dependency updates and audit both lockfiles in CI.

## Phase 8C — NAS and network storage

- [x] Test a disappearing music folder locally. Verify a failed scan preserves the library, then check the original song ID, seeking and new song detection after reconnecting without a server restart.
- [x] Test playback, seeking and recovery with a Windows SMB share mounted read-only on a Linux laptop running Encore Server in Docker. Interrupt the connection before a scan, during a scan and during playback. Check folder watches after reconnecting.
  - Tested with 40 songs in eight folders and Chromium on a separate desktop. After an interrupted import, Scan now picked up the four remaining songs. Later disconnects preserved all 40 song IDs and returned the same audio bytes when seeking. Buffered playback continued through a short outage and another song played after reconnecting. The container never restarted.
  - All eight folders had active watches after recovery. This checks watcher registration. Changes made directly on the Windows machine may still need a scheduled or manual scan.
- [x] Test several shares under `/music`, incorrect PUID and PGID, read-only music and a share mounted late.
  - The [image checks](server/test-image.sh) use separate read-only mounts. A wrong user or group must report a permission problem while the other songs still stream. The startup scan must pick up a late mount after a restart.
  - On Linux, three folders from one Windows SMB share were mounted separately. The server's private mounts showed 18 songs before restart and 40 afterward. All 18 existing songs kept their IDs, and seeking worked on all three mounts.
- [x] Document SMB and NFS in [the server guide](server/README.md). Mount shares on the host before starting Encore, restart after a late mount, keep container paths stable to preserve song identity and put multiple shares in separate subfolders.
- [x] Cache missing-file status on the server and share checks between clients. Avoid checking every file whenever a client regains focus.
- [x] Expose the scan interval in web and connected desktop Settings, including off and a return to the server default.
- [x] Prepare an [Unraid Community Apps template](templates/encore-server.xml) and repository profile. Check the XML defaults and test read-only music with Unraid’s user and group IDs.

**Deferred to community testing.** The SMB checks passed. Physical NAS standby remains unverified. See the [test instructions](server/README.md#sleeping-nas-drives). Keep the hourly default until we have drive measurements.

## Phase 8D — Release Encore Server and desktop 1.2.0

- [x] Upgrade an existing 1.1.0 desktop library. On Linux, a library created by the v1.1.0 build kept its song IDs, likes, playlist order and listening history. Playback worked after the upgrade. The desktop regression test checks the backup, removed songs and new imports after restart.
- [ ] Verify Start with Windows in an installed copy.
  - Checked on Windows 11 with an installed copy. The switch saves the right startup command, it survives an update, and running that command opens Encore hidden in the tray. [The upgrade test](tests/upgrade.spec.ts) repeats this on GitHub and checks that turning it off or uninstalling removes the entry. Left to check: an actual restart and sign-in.
- [x] Verify real Windows updates, including 1.0.0 to 1.1.0. On Windows 11, an installed 1.0.0 updated itself to the published 1.1.0 and kept every song, match and listen. Every branch now installs the last release on a clean Windows machine and lets it update itself to the new build.
- [x] Verify a real Linux AppImage update. Every branch now does the same with the last released AppImage on Ubuntu.
- [x] Check AMD64 and ARM64 images and persistence across container upgrades. Every branch now starts the image on a real Intel/AMD machine and a real ARM one, and [replaces an older server](server/test-image-upgrade.sh) with it. The password, signed-in devices, songs, likes, playlists and listening history stay.
- [ ] Repeat the home server test with the published beta image on desktop, phone and Tailscale.
- [x] Refresh the README, server guide and changelog. If physical NAS testing is pending, disclose it and invite beta testers after the SMB checks pass.
- [ ] Match the package version to the tag and publish `v1.2.0-beta.1`. A version tag also creates a desktop draft. A beta leaves the image's `latest` tag alone.
- [ ] Collect feedback, fix release blockers and verify upgrades. Publish desktop 1.2.0 and `ghcr.io/vultify/encore-server` with the stable tag, then validate, scan and submit the Unraid template through the [Community Apps portal](https://ca.unraid.net/submit/help).

## Phase 9 — Performance and large libraries (1.3.0)

- [ ] Establish repeatable benchmarks at 1,000, 10,000, 50,000 and 100,000 tracks. Measure import, unchanged scans, startup, search, memory, playlist edits and multiple connected clients before and after changes.
- [ ] Virtualize long song lists, then album and artist grids. Preserve scrolling, keyboard navigation, touch controls and playlist dragging.
- [ ] Isolate playback progress updates. Reduce redraws, cache normalized search text and avoid unnecessary album and artist regrouping.
- [ ] Speed up playlist reordering and identification reviews. Return only affected playlists after edits.
- [ ] Reuse prepared statements, reduce queries per import and evaluate moving expensive database work off the main thread.
- [ ] Batch large imports and reduce retained track objects. Measure memory and adjust the existing limit of 64 concurrent file checks if needed. Evaluate workers for CPU-heavy metadata parsing.
- [ ] Bound artwork and accent caches. Clean up unused originals and thumbnails safely.
- [ ] Synchronize changes to songs, likes, playlists and matches across clients. Fetch only missed changes on reconnect when possible.
- [ ] Cache authenticated artwork appropriately, reduce duplicate filesystem work and test slow mobile connections.

## Phase 10 — Maintenance and tests (1.4.0)

Refactor one area at a time as related features change.

- [ ] Split Settings into appearance, music, shortcuts, server and updates components.
- [ ] Extract queue management from the player. Share the decision about which track comes next between playback and prefetching.
- [ ] Separate migrations, connections and track queries. Group shared API contracts by feature.
- [ ] Separate desktop server authentication, HTTP calls and event stream handling. Reduce duplication between web and desktop adapters.
- [ ] Centralize common validation and error handling. Review silently ignored failures.
- [ ] Add ESLint, Prettier and CI checks. Separate fast unit tests from integration tests.
- [ ] Investigate native Wayland mini-player failures and add Linux desktop CI alongside Windows.
- [ ] Automate migration and performance regression checks. Write a contributor guide and architecture overview.

## Phase 11 — Distribution and polish

These can progress independently of the server work.

- [ ] Sign Windows releases, submit `Vultify.Encore` to winget and publish `encore-bin` on the AUR when registration permits.
- [ ] Publish the privacy page at vultify.dev/encore/privacy and verify the Settings link.
- [ ] Improve installation, troubleshooting, first-run guidance, accessibility, keyboard controls and recovery messages.
- [ ] Add diagnostics and an option to export sanitized logs.

## Phase 12 — Playback and music features (1.5.0 onward)

- [ ] True gapless playback, then ReplayGain and optional adjustable crossfade.
- [ ] Local synchronized lyrics, smart playlists and duplicate detection.
- [ ] Manual metadata editing, advanced filtering and sorting, and listening history.
- [ ] M3U and M3U8 import and export, better queue restoration and additional supported audio formats.

## Phase 13 — Longer-term options (2.0 and beyond)

- [ ] Native Expo phone app and offline downloads if the web app proves insufficient.
- [ ] Multiple accounts with private playlists, likes and listening history.
- [ ] Optional FFmpeg transcoding and selectable streaming quality.
- [ ] Remote playback controls and handoff between desktop and mobile.
- [ ] Reconsider uploads only if demand justifies the additional risk and maintenance.
- [ ] Evaluate Apple Music as a second source if demand warrants the developer account and integration work.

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
