# Changelog

All notable changes to Encore are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.0] - Pending release

Play your own music from a home server on Windows, Linux, or a phone browser. [Set up Encore Server](server/README.md) with Docker, then connect from Settings. Your local library stays separate. If you only play music on this computer, you can keep using Encore without a server.

- **Upgrading from 1.1.0 or earlier?** To keep identifying songs by sound, open **Settings → Music → Connect to AcoustID** and approve Encore. Artist and title searches still work without an account.
- **Backups** are available in Music settings. Encore also saves a copy before upgrading your library. Server owners can use the [backup and restore commands](server/README.md#back-up-and-restore-the-library).
- **Upgrading from the beta?** Keep your server data volume and music paths. Change the image to `ghcr.io/vultify/encore-server:1.2.0` and run `docker compose up -d`.
- **NAS owners** can adjust or disable hourly scans. Playback and recovery were tested on a Windows network share. [Drive standby on physical NAS hardware](server/README.md#sleeping-nas-drives) remains unverified.

Since the beta, Encore has updated Electron, music metadata parsing, server dependencies and build tools.

## [1.2.0-beta.1] - 2026-12-15

The first beta of Encore Server, which plays your library from a NAS or home server. It also has the AcoustID connection that identify by sound needs from 1 January 2027. If you use identify by sound, open Settings after updating and click Connect to AcoustID.

Encore Server hasn't been tested on a physical NAS yet. [Reports are welcome](https://github.com/Vultify/encore/blob/main/server/README.md#help-test-the-beta).

### Added
- The Encore Server image is now tested on real Intel/AMD and ARM machines, including replacing an older server without losing the password, signed-in devices or library.
- Every change is now tested by letting the last released Encore update itself to the new build on Windows and Linux. The check covers the library, likes, playlists and starting at sign-in.
- [A standby test for NAS owners](server/README.md#sleeping-nas-drives) to compare hourly scans with scheduled scans turned off.
- An [Unraid template](server/README.md#unraid) for testing the Encore Server beta. It mounts music read-only and stores the library in a separate appdata folder.
- In Settings under Music, choose how often Encore Server scans for new songs or turn scheduled scans off. The schedule is shared across devices and takes effect without a restart.
- The [server guide](server/README.md#smb-and-nfs-shares) explains how to mount SMB and NFS shares, add a second share without changing song IDs and recover if a share mounts late.
- Docker image tests now check that readable music still plays when another folder denies access, and that restarting Encore picks up a late mount.
- A server test now checks that seeking and folder watching recover after the music folder goes offline and comes back. Playback and recovery were also verified with a read-only Windows SMB share and Encore Server running in Docker on Linux.
- Dependabot checks npm packages, GitHub Actions and Docker images weekly. CI audits both npm lockfiles and fails on high or critical vulnerabilities.
- Encore Server restricts its sign-in database and AcoustID key to the server user on Linux. Startup and restore now require a [data volume that supports Unix permissions](server/README.md#running-it) on Linux. Settings links to the updated [privacy note](PRIVACY.md) for desktop and server use.
- Song lookups time out and stop oversized downloads. Encore checks each cover redirect, and Encore Server limits simultaneous library and artwork requests so playback stays available.
- Encore Server limits remote commands to supported operations. It skips linked music and covers and treats songs outside the configured music folder as missing.
- Encore warns before sending a server password or setup token over plain HTTP. The Docker example now mounts music read-only by default.
- In the web app, open Settings under Encore Server to change your password, see signed-in devices or sign out one or all of them. Changing the password signs everyone out.
- New Encore servers require a single-use token from the data folder to set the first password. Existing passwords still work. See the [Docker and Unraid setup and recovery guide](server/README.md#set-the-first-password).
- Back up and restore your local library in Settings under Music. Encore Server has matching commands for the server owner. Restore checks the backup and saves the previous library so you can undo it.
- Desktop and Encore Server now save a verified copy of the library before upgrading its database. If the backup fails, the upgrade stops. Interrupted upgrades roll back on restart.
- Encore Server, the first piece of self-hosting Encore on a NAS or homelab: a Docker image for Intel/AMD and ARM with a password, music streaming with seeking, and a scan of your music folder on first run. See the [server guide](server/README.md).
- The web app for Encore Server: the same interface as the desktop app, in any browser at the server's address. A new server asks you to choose a password on first visit, then shows the first scan's progress. Each browser keeps its own look, volume, equalizer and queue, and Settings has a Sign out button. Desktop-only parts like the mini player, music folders and updates are left out.
- A phone layout for the web app. The view fills the screen, the player bar keeps the song, play and next, and Now Playing has the rest of the controls plus volume (where the phone allows it). Tap a song to play it, and tap ⋯ for its menu. Adding the page to your home screen uses Encore's logo.
- Encore Server checks its music folder every hour for new songs, so music copied onto a network share or into Docker Desktop shows up without a restart. Set `ENCORE_SCAN_MINUTES` to change how often, or `0` to turn it off. The web app's Settings also has a Scan now button for music you've just added.
- Encore Server identifies new songs by itself, even with no browser open, when "Identify new songs automatically" is on in the web app's Settings. The switch is kept on the server, so it's the same in every browser. Matches wait in Local files until you pick or skip them, from any device, and they're kept across restarts.
- The desktop app can play the library on your Encore Server instead of the music on your computer. Connect from Settings under Encore Server with the server's address and password, and the window switches to the server's library in a moment, without restarting Encore, with its songs, covers, playlists, likes and stats. The tray, mini player, equalizer and look stay as they are. If the server stops answering or signs you out, Encore says so, and Disconnect takes you back to your own library just as you left it.
- Encore Server's guide (`server/README.md`) covers reaching the server securely with Tailscale, at home and away, on an `https://` address with a padlock from `tailscale serve`, and why the first song after a long quiet spell on a NAS can be slow to start and how to keep Encore from waking its drives.

### Changed
- Encore Server shares missing-file checks across devices for up to a minute, reducing reads from network drives when switching between apps. Scan now refreshes the result immediately.
- Server sign-ins now expire after 30 days without use, down from 180. The server checks at most two passwords at once to leave resources for playback.
- Refreshing a large library and liking many songs at once take less time. Scans also spend less time checking which songs have changed.
- Migration backups now use the same owner-only file permissions as manual backups on Linux, even in an existing shared backup folder.
- Identify by sound now connects to your AcoustID account with a Connect to AcoustID button in Settings, instead of a key you paste in. Open acoustid.org from Settings and approve Encore there, and Encore connects by itself. If acoustid.org has you sign in first, open it again afterward. AcoustID requires this from 1 January 2027, so a pasted key is dropped and sound matching stays off until you connect. Encore Server connects the same way from the web app's Settings, replacing `ENCORE_ACOUSTID_KEY`.
- Near the end of each song, Encore reads the start of the next one, so music on a NAS whose drives have gone to sleep moves on to the next song without a 5 to 10 second pause.

### Fixed
- Beta releases are marked as pre-releases, so they aren't offered to people on a regular version.
- Encore now warns you if it can't confirm sign-out and lets you retry. On desktop, you can still return to local music while the server is offline.
- Updated packaging and audio tag dependencies to address security advisories.
- Music scans now explain when a drive or network share is unavailable, access is denied or a download is still changing. Encore keeps the songs it can read and suggests what to check before scanning again.
- Removing a song no longer lets a newly added song take its ID. Saved queues and requests from other devices skip the removed song. Encore also uses indexes to find playlist entries and listening history during removal.
- A failed reread keeps the song's existing tags and cover for the next scan. Songs removed during a scan stay out of the library, and an empty song file no longer causes a streaming error.
- Saving tags uses a separate temporary copy for each save and checks whether the original changed before replacing it. If the file was written but the library could not refresh, Encore keeps the match and explains what happened.
- Encore Server starts when its data folder was made by Docker or belongs to another user, as on Unraid, instead of stopping because it can't save its library. It makes the folder its own when it starts, and `PUID` and `PGID` choose the user it runs as (`99` and `100` on Unraid).
- A music folder that stops being watched, because it was deleted and made again or its drive dropped out, is watched again: the desktop app tries every minute, and Encore Server also starts over before each check of the folder.
- Identify finds songs credited to several artists, like "Rarin & Lil Story", by checking each artist's own songs when Apple has no songs under the whole credit.

## [1.1.0] - 2026-12-05

### Added
- Linux version, as an AppImage. It runs on current distros without any extra packages, adds itself to the app launcher the first time it opens, and updates itself like the Windows version.
- Identify by sound on Linux, with Chromaprint's own Linux `fpcalc`.
- Start when you sign in, on Linux too.
- `--toggle-mini-player`, which shows or hides the mini player in the Encore that's already open. On Wayland, where apps can't own a global shortcut, Settings shows this command to give a key in your desktop's shortcut settings.

### Changed
- On Linux, Encore saves your AcoustID key in your keyring, including on desktops like Hyprland where Electron wouldn't use the keyring by itself. Without a keyring the key isn't saved, rather than being left readable.
- Settings uses your system's names on Linux: Match system, Start when you sign in, and the Super key.
- Copies installed by a Linux package manager leave updates to it.

### Fixed
- On Linux, songs whose names differ only in capital letters, like `Song.mp3` and `song.mp3`, are two songs instead of one.

## [1.0.0] - 2026-11-19

### Added
- First public release: a free, open-source music player for the music on your own Windows computer.
- Frameless window with a custom title bar. Closing it sends Encore to the system tray.
- Tray icon with Show Encore and Quit Encore.
- Stage layout: nav pill, now playing stage, glass library panel, and the floating player dock.
- Home, Library, and Search views with empty states.
- Encore logo, app icon, and tray icon.
- Drag and drop songs or whole folders anywhere in the window. Encore finds every MP3, FLAC, WAV, and M4A inside and lists them under Local files.
- Song tags and cover art: title, artist, album, track number, year, and length, with progress while a big folder is read.
- Untagged songs get their artist and title from "Artist - Title" file names, and their cover from a cover or folder image beside them.
- The library is saved in a local SQLite database and loads when Encore opens.
- Adding a folder again skips songs that haven't changed and re-reads ones that have.
- Playback: play a song from the list by double-clicking it or with the play button on its cover. The rest of the list plays after it, including songs added while it plays.
- Player dock controls: play and pause, previous (restarts the song after the first 3 seconds), next, a seekable progress line, elapsed and total time, and a volume slider with mute.
- The Now playing stage shows the current song's cover, title, and artist.
- Space plays and pauses.
- A notice when a song's file has moved or been deleted, then playback skips to the next song.
- Albums tab: a grid of album covers. Each album opens to its songs in track order, with a Play button. Compilations stay together as one album.
- Artists tab: a grid of artists. Each artist opens to their albums and all their songs.
- Playlists: create, name, rename, delete (with a confirm step), and drag into any order. Songs inside a playlist can be dragged into a new order too.
- Liked Songs: like a song from the heart in the player dock or from a song's menu. Liked songs show a small heart in every list.
- Song menu on right-click or the ⋯ button: Like, Add to playlist (including a new one, named up front), and Remove from this playlist.
- Text selection uses the accent color.
- Search across songs, artists, albums, and playlists. Matches the start of any word, ignores case and accents, and ranks exact titles first. Results open their page in the library or play right away.
- Ctrl + F opens search from anywhere.
- Remove from library in every song's menu, with a confirm step. The song leaves Encore, its playlists, and Liked Songs. The file stays on disk.
- Songs whose file has moved or been deleted show greyed out with a "File not found" badge. Files are checked when Encore opens and when its window comes back into focus.
- Identify songs: looks up songs missing an album or cover on Apple's free music search, by artist and title. A review page shows the top matches with covers, best one first, to pick or skip. Picks are saved inside Encore only, and Restore original tags undoes them.
- Matching skips live versions, remixes, karaoke, tribute, and instrumental versions, prefers the original album over compilations, and uses song length to tell recordings apart. When the search misses an album, the artist's own song list is checked too.
- Shuffle and repeat (off, all, one).
- Play next and Add to queue in every song's menu.
- Now Playing view: a large cover, where the song is playing from, a wide progress bar, and an Up next panel with the queue and what comes next.
- The accent color follows the playing album's cover and fades between songs. Covers without real color, or nothing playing, stay teal.
- Save tags to file: writes an identified song's title, artist, album, track number, year, and cover into the file itself, from the song menu or for a whole review at once. It works on a copy, checks the copy, and only then replaces the original.
- Identify by sound: when a song's name gives nothing to search for, Encore fingerprints it with Chromaprint and looks it up on AcoustID and MusicBrainz, with covers from the Cover Art Archive. These matches are marked as possibly wrong.
- Music keeps playing while Encore is hidden in the tray, and moves on to the next song on time.
- Tray menu with the song playing, Play or Pause, Next, Previous, Show Encore, and Quit Encore. Hovering the tray icon names the song.
- Media keys, headphone buttons, and the Windows media controls (Win + A) show the song and its cover and control playback.
- Encore reopens at the same size and spot, with the same volume, on the same song paused where it was left. The queue and the rest of the list are still lined up.
- Mini player: a floating glass pill at the bottom center of the screen with the song, previous, play or pause, next, and a progress line in the album's accent color. It stays on top without taking focus from other apps, and clicks pass through the clear space around it.
- Ctrl + Alt + Space shows or hides the mini player from anywhere. The tray menu has a Mini player item, and the dock's pop-out button swaps the full window for it. Clicking the song in the mini player brings Encore back.
- Settings page, opened from the gear in the title bar.
- Change the mini player shortcut by pressing the new keys. Keys show up as they're held, a combination Windows or another app already uses is turned down, and Reset goes back to Ctrl + Alt + Space.
- Accent color: follow the playing album's cover, or stay Teal, Coral, Violet, Pink, or Blue. The mini player follows it too.
- Music folders: songs already in a folder are added, then new songs saved there show up on their own, including whole album folders moved in at once. Songs saved while Encore was closed are caught up when it opens.
- Identify new songs automatically: new songs missing an album or cover are looked up quietly, with matches waiting in Local files for review.
- Start with Windows setting, which opens Encore quietly in the tray. It takes effect in the installed app.
- Home shows listening stats for the last week, month, year, or all time: total listening time with a bar per day or month, top songs by plays, and top artists by listening time.
- Listening is tracked by the real time spent playing, leaving out pauses and skipped parts. A song counts as played after 30 seconds, or halfway through if it's shorter than a minute.
- Your Top 25: a live mix of the top songs on Home that plays or shuffles as a queue and changes as you listen. Its size is set in Settings, rounded to the nearest five.
- Covers fade in as they load, views ease in when switching, and a quiet spinner shows while the library loads instead of an empty message.
- Motion is turned off for anyone who has asked Windows for less of it.
- An equalizer, opened from its button in the player dock: ten bands from deep bass to air, presets (Flat, Bass boost, Treble boost, Vocal, Rock, Pop, Hip-hop, Electronic, Acoustic), and Custom, which keeps your own levels while you try a preset. A curve behind the sliders shows the shape.
- Boosting with the equalizer lowers the volume just enough that loud songs don't crackle. The equalizer, its preset, and Custom are remembered after a restart.
- The mini player has a volume slider and a mute button to the right of its controls, and the mouse wheel works over them. A title or artist too long to fit scrolls slowly, so all of it can be read.
- Motion setting under Look: Match Windows, On, or Off. Matching Windows follows its Animation effects setting, which some performance tools turn off. With motion off, a long name in the mini player ends in an ellipsis and scrolls while the pointer is on the pill, and hovering shows the whole name.
- A Windows installer, `Encore-Setup.exe`. It installs for the current user without an admin prompt, can install silently with `/S`, and installs new versions over old ones in place. Uninstalling also turns off Start with Windows.
- About section at the bottom of Settings, with the version and links to the privacy note, the license, and the source code.
- A privacy note, `PRIVACY.md`, saying what Encore keeps on your computer and exactly when it goes online.
- In-app updates. The installed Encore looks for a new version on GitHub Releases when it opens and every few hours. A new version shows a dot on the Settings gear, one short notice, an update card at the top of Settings, and an item in the tray menu. Nothing downloads until you click Download, and Restart to update installs it and reopens Encore. A downloaded update also installs the next time Encore quits.
- Updates in Settings, under About: Check now, whether Encore is on the newest version, and a switch to turn the automatic checks off.
- Identify by sound in Settings, under Music: paste your own free AcoustID key to turn it on. The key is encrypted by Windows for your account, never shown again after saving, and can be removed anytime.
- A small error log kept on your computer, with an Error log link in Settings under About to attach it to a bug report. The updater writes to it too.

[Unreleased]: https://github.com/Vultify/encore/compare/v1.2.0-beta.1...HEAD
[1.2.0-beta.1]: https://github.com/Vultify/encore/compare/v1.1.0...v1.2.0-beta.1
[1.1.0]: https://github.com/Vultify/encore/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Vultify/encore/releases/tag/v1.0.0
