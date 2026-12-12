import sharp from 'sharp'
import type { CoverImage } from '../../src/core/host'

// Covers are opened one at a time and never kept, so a NAS with little memory isn't filled with decoded images.
sharp.cache(false)
sharp.concurrency(1)

// The server's stand-in for Electron's image tools. Sharp refuses images with absurd sizes by itself, so a damaged or
// hostile cover can't take all the memory.
export async function openImage(path: string): Promise<CoverImage | null> {
  const width = await sharp(path)
    .metadata()
    .then((info) => info.width ?? null)
    .catch(() => null)
  if (!width) return null
  return {
    width,
    resized: async (to, encoding) => {
      const small = sharp(path).resize({ width: to })
      return encoding === 'png' ? small.png().toBuffer() : small.jpeg({ quality: 85 }).toBuffer()
    },
    pixels: async (size) => ({
      data: await sharp(path).resize(size, size, { fit: 'fill' }).ensureAlpha().raw().toBuffer(),
      order: 'rgba'
    })
  }
}
