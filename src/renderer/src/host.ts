import {
  artworkUrl as desktopArtworkUrl,
  mediaUrl as desktopMediaUrl,
  previewUrl as desktopPreviewUrl,
  thumbnailUrl as desktopThumbnailUrl
} from '@shared/api'

// True in Encore Server's web app, where the interface runs in a browser instead of the desktop app's window. There
// is no window to manage, no tray or mini player, and no files on this device to read, so those parts are hidden.
export const inBrowser = window.encore.platform === 'web'

// True when the library is on Encore Server: always in the web app, and in the desktop app once it's connected to a
// server in Settings. Then there are no files on this computer to add, and the server looks after its music folder
// and identifying new songs by itself. The mini player shares these helpers but has no server controls of its own;
// it shows covers through the same private scheme either way, so it can treat its library as local.
export const onServer = inBrowser || (window.encore.server?.address ?? null) !== null

// The desktop app reads songs and covers through its own private schemes. Encore Server serves the same things as
// ordinary addresses on itself, behind the sign-in cookie.
export const artworkUrl = (id: string): string => (inBrowser ? `/art/local/${id}` : desktopArtworkUrl(id))
export const thumbnailUrl = (id: string): string => (inBrowser ? `/art/thumb/${id}` : desktopThumbnailUrl(id))
export const previewUrl = (candidateId: string): string => (inBrowser ? `/art/preview/${candidateId}` : desktopPreviewUrl(candidateId))
export const mediaUrl = (trackId: number): string => (inBrowser ? `/media/track/${trackId}` : desktopMediaUrl(trackId))
