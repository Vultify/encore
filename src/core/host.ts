// Encore's core (the library, scanning, identifying and playlists) runs in the desktop app today and in Encore Server
// later, so it never imports Electron. What differs between the two is handed in here once at startup.

// A cover image opened for resizing or sampling its colors. Promises throughout, since the server's image library
// only works that way.
export interface CoverImage {
  width: number
  // A smaller copy at this width, keeping the shape, as PNG or JPEG bytes.
  resized: (width: number, encoding: 'png' | 'jpeg') => Promise<Uint8Array>
  // The image squashed to size x size, four bytes a pixel, in the byte order given.
  pixels: (size: number) => Promise<{ data: Uint8Array; order: 'bgra' | 'rgba' }>
}

export interface CoreHost {
  // The folder holding library.db and the saved covers.
  dataDir: string
  // Only the server confines the library to one configured music folder.
  musicDir?: string
  // Every request to Apple, AcoustID and the Cover Art Archive. The desktop app uses Electron's, which follows the
  // system's proxy settings.
  fetch: typeof fetch
  // Opens a cover from disk, or null when it can't be read.
  openImage: (path: string) => Promise<CoverImage | null>
  // The person's own AcoustID key, from connecting Encore to their account, or null to skip identify by sound.
  soundKey: () => string | null
  // Whether the key came from connecting, which AcoustID can be asked about, rather than one handed in for testing.
  soundKeyFromConnecting: () => boolean
  // Whether a key could be kept safely right now, checked before connecting so nobody approves a key for nothing.
  canKeepSoundKey: () => boolean
  // Keeps the key, or forgets it with null. False when it can't be kept safely.
  saveSoundKey: (key: string | null) => boolean
  // What AcoustID shows the person when they approve connecting, like the computer's name.
  deviceName: string
  // Chromaprint's fpcalc program, which fingerprints a song for identify by sound.
  fpcalcPath: string
}

let current: CoreHost | null = null

export function setCoreHost(next: CoreHost): void {
  current = next
}

export const serverMusicDir = (): string | undefined => current?.musicDir

export function coreHost(): CoreHost {
  if (!current) throw new Error('Encore core was used before setCoreHost was called')
  return current
}
