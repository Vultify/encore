import { hostname } from 'node:os'
import { app, nativeImage, net } from 'electron'
import fpcalcWindows from '../../resources/bin/win/fpcalc.exe?asset&asarUnpack'
import fpcalcLinux from '../../resources/bin/linux/fpcalc?asset&asarUnpack'
import { setCoreHost, type CoverImage } from '../core/host'
import { canLockAway, saveSoundKey, soundKey } from './settings'

// The person's own AcoustID key comes from connecting in Settings. Tests can hand one in instead, and while developing
// it can come from .env. Built apps never carry one, since it belongs to a person.
const FALLBACK_KEY = process.env.ENCORE_ACOUSTID_KEY ?? (import.meta.env.DEV ? import.meta.env.MAIN_VITE_ACOUSTID_KEY : '') ?? ''

// Electron's image tools work straight away, so each answer is simply wrapped in a promise.
async function openImage(path: string): Promise<CoverImage | null> {
  const image = nativeImage.createFromPath(path)
  if (image.isEmpty()) return null
  return {
    width: image.getSize().width,
    resized: async (width, encoding) => {
      const small = image.resize({ width, quality: 'good' })
      return encoding === 'png' ? small.toPNG() : small.toJPEG(85)
    },
    // Electron hands over bitmaps as blue, green, red, alpha.
    pixels: async (size) => ({ data: image.resize({ width: size, height: size, quality: 'good' }).toBitmap(), order: 'bgra' })
  }
}

// Gives the core what it needs from Electron. Called once the data folder is settled and before the library opens.
export function startCore(): void {
  setCoreHost({
    dataDir: app.getPath('userData'),
    fetch: (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init),
    openImage,
    soundKey: () => soundKey() ?? (FALLBACK_KEY || null),
    soundKeyFromConnecting: () => soundKey() !== null,
    canKeepSoundKey: canLockAway,
    saveSoundKey,
    // AcoustID shows this when the person approves connecting, so they can tell which computer asked.
    deviceName: hostname() || 'Encore',
    // Chromaprint's own fpcalc builds, one per system. Each installer only carries its own.
    fpcalcPath: process.platform === 'win32' ? fpcalcWindows : fpcalcLinux
  })
}
