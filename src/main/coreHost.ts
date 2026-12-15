import { hostname } from 'node:os'
import { Readable } from 'node:stream'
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

// net.fetch rejects manual redirects without exposing the destination. For artwork,
// pass each hop back to the core for validation while retaining Chromium's proxy settings.
function artworkRequest(url: string, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const request = net.request({ url, redirect: 'manual', credentials: 'omit' })
    const abort = (): void => {
      request.abort()
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    request.once('close', () => signal.removeEventListener('abort', abort))
    request.on('error', reject)
    request.once('redirect', (status, _method, location) => {
      resolve(new Response(null, { status, headers: { location } }))
      request.abort()
    })
    request.once('response', (response) => {
      const status = response.statusCode
      if (status !== 200 || !(response instanceof Readable)) {
        reject(new Error('Artwork unavailable'))
        request.abort()
        return
      }
      const headers = new Headers()
      for (const name of ['content-length', 'content-type']) {
        const value = response.headers[name]
        if (typeof value === 'string') headers.set(name, value)
      }
      response.once('close', () => {
        if (!response.readableEnded) request.abort()
      })
      resolve(new Response(Readable.toWeb(response) as ReadableStream, { headers }))
    })
    request.end()
  })
}

// Gives the core what it needs from Electron. Called once the data folder is settled and before the library opens.
export function startCore(): void {
  setCoreHost({
    dataDir: app.getPath('userData'),
    fetch: (input, init) => {
      if (init?.redirect === 'manual' && typeof input === 'string' && init.signal) return artworkRequest(input, init.signal)
      return net.fetch(input instanceof URL ? input.toString() : input, init)
    },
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
