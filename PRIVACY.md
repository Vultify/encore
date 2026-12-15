# Encore privacy

Last updated December 15, 2026

Encore plays music from your computer or your own Encore Server. You don't need an account with me. Encore has no ads, analytics or automatic crash reports. I don't receive your music or listening history.

## On your computer

The desktop app keeps your library, song paths, covers, playlists, likes, listening history, stats and settings in your Encore folder. The usual locations are `%APPDATA%\encore` on Windows and `~/.config/encore` on Linux. Uninstalling can leave this folder and its library backups in place.

Encore keeps a small local log of errors and update activity. Check it for personal details like file paths before attaching it to a bug report.

If you connect to AcoustID or Encore Server, the desktop app uses your operating system to encrypt the AcoustID key or server session token in its settings file. On Linux this needs a keyring. Encore remembers the server address and saves the token instead of your password.

## On your Encore Server

When you connect, songs and covers stream from the server to your device. Your local desktop library stays separate. Everyone signed in to the server shares its library, playlists, likes, listening history and AcoustID connection. Only give the password to people you trust. Anyone signed in can manage devices and edit the library. Encore changes music files only when you choose **Save to file** and it has write access.

The server keeps its data in `ENCORE_DATA_DIR` (`/data` in Docker by default).

- **Library backups** include song paths, playlists, likes, matches and listening history. They leave out the music, covers and `server.db`.
- **Sign-ins** use a one-time setup token for the first password. The server stores hashes of the password and session tokens in `server.db`, along with device labels, sign-in times and approximate last activity. It uses IP addresses to limit sign-in attempts. Sessions expire after 30 days without use. You can sign devices out in the web app under **Settings > Encore Server**.
- **The server's AcoustID key is unencrypted in `server.db`.** Anyone who can read that file or a copy can use the key. Keep the data folder and its backups private and separate from your music share. Disconnecting in **Settings > Music** stops Encore using the key. Copies can remain in backups, older databases or journals in use. To invalidate all copies, revoke access at [AcoustID](https://acoustid.org/).

The web app uses a cookie to keep you signed in. It saves preferences, volume, equalizer, queue and playback position in your browser's local storage. On a shared computer, sign out and clear the site's data to remove those local settings.

Use [HTTPS](server/README.md#tailscale-https-and-listening-away-from-home) when connecting from another device. Over plain HTTP, someone who can read the traffic can see your setup token, password, session cookie and music.

## When Encore contacts other services

Song identification runs on the computer or server that holds the music. If you turn on **Identify new songs automatically**, Encore looks up new songs missing an album or cover. On a server this can happen even when every app and browser is closed.

- **By name.** Encore searches Apple's iTunes catalog using the artist and title, then loads cover art from Apple. If a song has missing tags, the search can include text from its filename.
- **By sound.** When you connect to AcoustID, Encore sends your computer's name or the label “Encore Server” for approval. It uses its application key and your AcoustID key to check the connection and look up songs. For a sound match, it sends a fingerprint made from the audio and the song's length. Encore never sends the audio to identification services. It requests covers by release group ID from the Cover Art Archive, which can redirect to the Internet Archive.
- **Desktop updates.** The Windows app and Linux AppImage check GitHub for updates and download them when you choose. You can turn off automatic checks in Settings.

These services can see the IP address of the computer or server making the request. See the privacy policies for [Apple](https://www.apple.com/legal/privacy/), [AcoustID](https://acoustid.org/privacy), [Internet Archive](https://archive.org/about/terms.php), [MetaBrainz](https://metabrainz.org/privacy) and [GitHub](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

## Questions

Open an issue at [github.com/Vultify/encore](https://github.com/Vultify/encore/issues). Issues are public. Leave out passwords, keys and other private details.
