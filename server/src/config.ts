// Encore Server's settings, all from environment variables so a Docker setup file can set them. The defaults match
// the folders the image expects to be mounted.

function port(value: string | undefined): number {
  const number = Number(value ?? 4533)
  if (!Number.isInteger(number) || number < 1 || number > 65_535) throw new Error(`PORT must be a number from 1 to 65535, not "${value}"`)
  return number
}

export const config = {
  port: port(process.env.PORT),
  // Where library.db, the saved covers and the sign-in details live.
  dataDir: process.env.ENCORE_DATA_DIR || '/data',
  // The music folder, read but only written to when someone saves identified tags into the files.
  musicDir: process.env.ENCORE_MUSIC_DIR || '/music',
  // A free key from acoustid.org turns on identifying songs by their sound.
  acoustidKey: process.env.ENCORE_ACOUSTID_KEY || null,
  // Set to true when a reverse proxy sits in front of the server, so password tries are counted per visitor rather
  // than all together under the proxy's address. Only safe when the server can't be reached except through the proxy.
  trustProxy: process.env.ENCORE_TRUST_PROXY === 'true',
  // Chromaprint's fpcalc, which the image installs.
  fpcalcPath: process.env.ENCORE_FPCALC || 'fpcalc'
}
