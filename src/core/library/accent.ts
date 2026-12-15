import { ARTWORK_ID } from '../../shared/api'
import { coreHost } from '../host'
import { artworkPath } from './artwork'
import { checkLibraryPath } from './paths'
import { pickAccent } from './palette'

// A small copy of the cover is plenty to find its main color, and quick to read.
const SAMPLE_SIZE = 48

// Each cover's color, worked out once. Null means the cover has no real color, so teal stays.
const accents = new Map<string, Promise<string | null>>()

// A cover that can't be read has no color for now, like a grey one, but it's tried again next time, since the file
// may still be being saved or the drive may be waking up.
async function sampleAccent(artworkId: string): Promise<string | null> {
  try {
    const path = artworkPath(artworkId)
    await checkLibraryPath(path, 'artwork')
    const sample = await (await coreHost().openImage(path))?.pixels(SAMPLE_SIZE)
    if (sample) return pickAccent(sample.data, sample.order)
  } catch {
    // Treated the same as a cover that couldn't be opened.
  }
  accents.delete(artworkId)
  return null
}

export function accentForArtwork(artworkId: string): Promise<string | null> {
  if (!ARTWORK_ID.test(artworkId)) return Promise.resolve(null)
  if (!accents.has(artworkId)) accents.set(artworkId, sampleAccent(artworkId))
  return accents.get(artworkId)!
}
