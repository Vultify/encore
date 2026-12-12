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
  // Chromaprint's fpcalc, which the image installs.
  fpcalcPath: process.env.ENCORE_FPCALC || 'fpcalc'
}
