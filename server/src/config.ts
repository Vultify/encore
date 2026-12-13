// Encore Server's settings, all from environment variables so a Docker setup file can set them. The defaults match
// the folders the image expects to be mounted.

function port(value: string | undefined): number {
  const number = Number(value ?? 4533)
  if (!Number.isInteger(number) || number < 1 || number > 65_535) throw new Error(`PORT must be a number from 1 to 65535, not "${value}"`)
  return number
}

// The longest wait a timer can hold, about 24 days. Longer ones fire straight away, which would scan nonstop.
const MOST_SCAN_MINUTES = Math.floor(2 ** 31 / 60_000) - 1

// Minutes between checks of the music folder, or 0 for none. Fractions are allowed so tests can check quickly.
function scanMinutes(value: string | undefined): number {
  const text = (value ?? '60').trim()
  const number = Number(text)
  if (!/^\d+(\.\d+)?$/.test(text) || number > MOST_SCAN_MINUTES) {
    throw new Error(`ENCORE_SCAN_MINUTES must be a number of minutes from 0 to ${MOST_SCAN_MINUTES}, not "${value}"`)
  }
  return number
}

export const config = {
  port: port(process.env.PORT),
  // Where library.db, the saved covers and the sign-in details live.
  dataDir: process.env.ENCORE_DATA_DIR || '/data',
  // The music folder, read but only written to when someone saves identified tags into the files.
  musicDir: process.env.ENCORE_MUSIC_DIR || '/music',
  // How often the music folder is read again for songs the folder watcher can't see, like ones copied onto a network
  // share or into Docker Desktop. Hourly, to wake a NAS's sleeping drives as little as possible.
  scanMinutes: scanMinutes(process.env.ENCORE_SCAN_MINUTES),
  // A free key from acoustid.org turns on identifying songs by their sound.
  acoustidKey: process.env.ENCORE_ACOUSTID_KEY || null,
  // Set to true when a reverse proxy sits in front of the server, so password tries are counted per visitor rather
  // than all together under the proxy's address. Only safe when the server can't be reached except through the proxy.
  trustProxy: process.env.ENCORE_TRUST_PROXY === 'true',
  // Chromaprint's fpcalc, which the image installs.
  fpcalcPath: process.env.ENCORE_FPCALC || 'fpcalc'
}
