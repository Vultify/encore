# Encore

A free, open-source music player for Windows and Linux, for the music on your own computer.

I built Encore because I wanted a music app laid out the way I like, instead of the way streaming apps are. It plays the songs you already have, keeps your library tidy, and stays out of the way in the tray.

## Download

Get the newest version from [Releases](https://github.com/Vultify/encore/releases/latest), or download it directly:

- **Windows:** [Encore-Setup.exe](https://github.com/Vultify/encore/releases/latest/download/Encore-Setup.exe)
- **Linux:** [Encore-x86_64.AppImage](https://github.com/Vultify/encore/releases/latest/download/Encore-x86_64.AppImage)

Both update themselves when a new version comes out.

To play your music from a NAS or home server in any browser, on your phone or in the desktop app, there's also [Encore Server](#encore-server).

### Windows

It installs for your account only, with no admin prompt.

Encore isn't code signed yet, so Windows may show "Windows protected your PC" the first time. Click **More info**, then **Run anyway**.

### Linux

Put the AppImage wherever you like to keep apps (`~/Applications` works), make it runnable, and open it:

```
chmod +x Encore-x86_64.AppImage
./Encore-x86_64.AppImage
```

The first time it opens, Encore adds itself to your app launcher, so after that you can start it like any other app. If you move the AppImage, open it once from its new spot and the launcher follows. To uninstall, delete the AppImage, `~/.local/share/applications/encore.desktop`, `~/.local/share/icons/hicolor/256x256/apps/encore.png`, and `~/.config/autostart/encore.desktop` if you turned on starting at sign-in. Delete `~/.config/encore` too if you want your library gone.

It needs FUSE 3, which almost every current distro already has. An AUR package is coming once the AUR opens sign-ups again.

## What it does

- Plays the music on your PC: MP3, FLAC, WAV, and M4A. Drag in files or whole folders, or pick music folders and new songs saved there show up on their own.
- Playlists, Liked Songs, shuffle, repeat, a queue, and search across everything.
- A ten-band equalizer with presets and your own Custom setting.
- A Home page of listening stats: how long you've listened, your top songs and artists, and a mix of your top songs that changes as you listen.
- Fixes songs with missing info. It looks them up by artist and title, or by listening to them when the name is no help, and you review every match before it's used. Fixes can be saved into the files too.
- The accent color follows the album that's playing, or stays one color you pick.
- Closing the window keeps music playing from the system tray.
- Ctrl + Alt + Space shows a mini player at the bottom of the screen. The shortcut can be changed in Settings.
- Media keys, headphone buttons, and your system's media controls all work.
- Can play the library on your own [Encore Server](server/README.md) instead of the music on this computer. Connect from Settings, and come back to this computer's library any time.

### Encore Server

Encore Server runs your library on a NAS or homelab with Docker, on Intel/AMD or ARM. Open it in a browser on your computer or phone, or connect the desktop app from Settings. Connecting requires Encore 1.2.0 or later. It has one password, and everyone who signs in shares the same songs, playlists and likes. The [server guide](server/README.md) covers setup, HTTPS with Tailscale, backups and Unraid.

I've tested it with local folders and a Windows network share, but not yet on a physical NAS, so I don't know whether its hourly scan wakes sleeping drives. If you have a NAS, [try it and tell me how it goes](server/README.md#testing-on-a-nas).

### Identifying songs by their sound

Upgrading from 1.1.0 or earlier? Reconnect in **Settings → Music → Connect to AcoustID** to keep identifying songs by sound.

This is optional, and needs a free [AcoustID](https://acoustid.org) account. Click Connect to AcoustID under Music in Settings, then Open acoustid.org and approve Encore there. Encore connects as soon as you do. If acoustid.org has you sign in first, open it again from Settings afterward, since signing in doesn't take you on to the approval page. Without it, everything else still works.

On Linux, Encore locks the connection away in your keyring (GNOME Keyring, KWallet, or anything else that speaks the Secret Service), so it needs one running to keep it. Omarchy has GNOME Keyring already.

### The mini player shortcut on Linux

Wayland (what Hyprland, GNOME, and KDE run on now) doesn't let apps listen for keys pressed in other apps, so Encore can't own Ctrl + Alt + Space there. Instead, Settings shows a command that shows or hides the mini player. Copy it and give it a key in your desktop's shortcut settings. On Omarchy, add a line like this to `~/.config/hypr/bindings.lua`, with your command in place of the path:

```lua
o.bind("CTRL + ALT + SPACE", "Encore mini player", "/home/you/Applications/Encore-x86_64.AppImage --toggle-mini-player")
```

Hyprland also picks where windows go, so the mini player floats in the middle of the screen instead of at the bottom.

## Back up and restore your library

For the library on this computer, open **Settings > Music > Back up library**. Copy the saved `.db` file to a private location on another drive. The snapshot includes song paths, matches, playlists, likes and listening history. Keep separate copies of your music, artwork and settings. For an Encore Server library, use the [server recovery commands](server/README.md#back-up-and-restore-the-library) on the host.

To go back, choose **Restore backup**, pick a trusted snapshot from this library and confirm. Encore stops playback, checks the file and saves your current library before replacing it. The window reloads and the previous playback queue clears. Check your playlists and likes. If you picked the wrong snapshot, restore the safety copy shown after recovery. Keep your music at the same paths. Songs in watched folders can show up again after a scan.

The backups folder sits beside `library.db`, normally under `%APPDATA%\Encore` on Windows or `~/.config/encore` on Linux. Allow space for both the safety copy and a working copy of the backup. If Encore cannot open, follow the offline steps below.

## Library upgrades

When an update needs to change the database schema, Encore first saves a verified copy of `library.db` in the `backups` folder beside it. A file like `library-v5-before-v7.db` contains your library, playlists, likes and listening history before the upgrade. Keep separate backups of music files, artwork and settings. Retrying the same upgrade replaces its snapshot after verification. Copies for other version pairs stay on disk.

If Encore reports damage or a failed verification, preserve the original database and its journal files before attempting recovery. If the backup folder is inaccessible, check free space and write permissions in Encore's data folder, then restart. SQLite rolls back unfinished changes automatically.

For offline recovery, quit Encore completely, including the tray, or stop the server first. Move `library.db` and any `library.db-wal`, `library.db-shm` and `library.db-journal` files together to a separate folder for safekeeping. Copy the snapshot into the data folder as `library.db`, then start a compatible version of Encore. Changes made since the snapshot will be missing from the restored library.

## Privacy

Encore has no ads or analytics. Your library stays on your computer or on your own Encore Server, where everyone signed in shares it. Read the [privacy note](PRIVACY.md) for what Encore stores and what it sends when identifying songs or checking for updates.

## Building it yourself

Needs Windows or Linux, and Node 24.

```
npm install
npm run dev
```

- `npm test` checks the types, builds the app and Encore Server, and runs the app tests. The web app tests need Playwright's Chromium once: `npx playwright install chromium`.
- `npm run dist` builds the Windows installer into `dist`, and `npm run dist:linux` builds the AppImage. Each one needs to be built on its own system.
- To try identifying by sound while developing, connect in Settings, or copy `.env.example` to `.env` and add your own AcoustID key (from acoustid.org/api-key) there.

### Releasing a new version

Build and test locally on each platform. Pushing a tag doesn't run tests or publish files.

1. Bump the version, update `CHANGELOG.md`, commit, and push to main. Tag that commit and push the tag, for example `git tag v1.2.0` and `git push origin v1.2.0`.
2. On Windows, check out the tag and run `npm ci`, `npx playwright install chromium`, `npm test`, then `npm run test:packaged`. Run `npm audit --include=dev --audit-level=high` in both the repository root and `server`.
3. On Linux, run `npm run release:linux` from the same tagged commit. It builds and tests the AppImage, creates a draft if needed, and uploads the AppImage and `latest-linux.yml`.
4. Attach `dist/Encore-Setup.exe`, `dist/Encore-Setup.exe.blockmap` and `dist/latest.yml` from Windows to that draft. Verify all five files, add release notes, and mark beta versions as pre-releases before publishing.
5. [Test and publish the server image](server/README.md) separately from the same commit.

The upgrade test replaces the installed app and uses its real data folder. Only on a disposable machine, set `ENCORE_DISPOSABLE_MACHINE=1` and `ENCORE_UPGRADE_FROM` to the previous installer or AppImage, then run `npm run test:upgrade` after building the newer package.

[`ROADMAP.md`](ROADMAP.md) shows what's done and what's next, and [`CHANGELOG.md`](CHANGELOG.md) lists every change.

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/Vultify/encore/issues).

## Credits

- Song fingerprints come from Chromaprint's `fpcalc` (LGPL 2.1, with FFmpeg), bundled in `resources/bin` with its license. Source: https://github.com/acoustid/chromaprint
- Tags are read with music-metadata (MIT) and written with node-taglib-sharp (LGPL 2.1).
- Song lookups use Apple's iTunes Search, AcoustID, MusicBrainz, and the Cover Art Archive.
- Built with Electron, React, and TypeScript.

## License

MIT. See [`LICENSE`](LICENSE).
