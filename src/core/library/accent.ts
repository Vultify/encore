import { ARTWORK_ID } from '../../shared/api'
import { coreHost } from '../host'
import { artworkPath } from './artwork'
import { pickAccent } from './palette'

// A small copy of the cover is plenty to find its main color, and quick to read.
const SAMPLE_SIZE = 48

// Each cover's color, worked out once. Null means the cover has no real color, so teal stays.
const accents = new Map<string, Promise<string | null>>()

// A cover that can't be read has no color, the same as a grey one.
async function sampleAccent(artworkId: string): Promise<string | null> {
  try {
    const sample = await (await coreHost().openImage(artworkPath(artworkId)))?.pixels(SAMPLE_SIZE)
    return sample ? pickAccent(sample.data, sample.order) : null
  } catch {
    return null
  }
}

export function accentForArtwork(artworkId: string): Promise<string | null> {
  if (!ARTWORK_ID.test(artworkId)) return Promise.resolve(null)
  if (!accents.has(artworkId)) accents.set(artworkId, sampleAccent(artworkId))
  return accents.get(artworkId)!
}
