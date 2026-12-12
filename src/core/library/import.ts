import { stat } from 'node:fs/promises'
import type { ImportProgress, ImportResult, NewTrack, SaveToFilesResult } from '../../shared/api'
import { clearMatch, forgetRemoved, removedLocations, saveTracks, storedTracks, trackById, trackLocations, type FileStamp } from './database'
import { locationKey } from './paths'
import { artworkPath } from './artwork'
import { writeTags, WriteError } from './writeTags'
import { findAudioFiles } from './scan'
import { readTrack } from './tags'
import { createFolderCoverLookup } from './fallbacks'

// How many files are read at once, and how often progress is sent to the interface.
const READ_CONCURRENCY = 8
const PROGRESS_INTERVAL_MS = 100
const STAT_BATCH = 64

const sameStamp = (a: FileStamp, b: FileStamp): boolean => a.size === b.size && a.modified === b.modified

// Imports run one at a time, so songs dropped while a music folder is being caught up aren't read twice.
let importQueue: Promise<unknown> = Promise.resolve()

interface ImportOptions {
  onProgress?: (progress: ImportProgress) => void
  // Music folder scans skip songs taken out of the library. Anything added by hand brings them back.
  automatic?: boolean
}

// Finds the songs in the given files and folders, reads only the new or changed ones, and saves them.
export function importMusic(paths: string[], options: ImportOptions = {}): Promise<ImportResult> {
  const run = importQueue.then(() => importPaths(paths, options))
  importQueue = run.catch(() => {})
  return run
}

async function importPaths(paths: string[], { onProgress, automatic = false }: ImportOptions): Promise<ImportResult> {
  const found = await findAudioFiles(paths)
  let files = found
  if (automatic) {
    const removed = removedLocations(found.map((file) => file.path))
    files = found.filter((file) => !removed.has(locationKey(file.path)))
  } else {
    forgetRemoved(found.map((file) => file.path))
  }
  const stored = storedTracks(files.map((file) => file.path))

  // Songs already in the library with the same size and modified time are skipped.
  const stamps = await Promise.all(
    files.map(async (file) => {
      const info = await stat(file.path).catch(() => null)
      return info ? { size: info.size, modified: Math.round(info.mtimeMs) } : { size: -1, modified: -1 }
    })
  )
  const toRead = files
    .map((file, i) => ({ file, stamp: stamps[i], existing: stored.get(locationKey(file.path)) }))
    .filter(({ stamp, existing }) => !existing || !sameStamp(existing.stamp, stamp))

  const folderCover = createFolderCoverLookup()
  const read = new Array<{ track: NewTrack; stamp: FileStamp }>(toRead.length)
  let next = 0
  let done = 0
  let lastSent = 0

  const report = (force = false): void => {
    const now = Date.now()
    if (!force && now - lastSent < PROGRESS_INTERVAL_MS) return
    lastSent = now
    onProgress?.({ done, total: toRead.length })
  }

  const worker = async (): Promise<void> => {
    while (next < toRead.length) {
      const index = next++
      const { file, stamp } = toRead[index]
      read[index] = { track: await readTrack(file, folderCover), stamp }
      done += 1
      report()
    }
  }

  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, toRead.length) }, worker))
  report(true)

  const saved = saveTracks(read)
  const isNew = new Set(toRead.filter(({ existing }) => !existing).map(({ file }) => locationKey(file.path)))
  return {
    found: files.length,
    added: saved.filter((track) => isNew.has(locationKey(track.path))),
    updated: saved.filter((track) => !isNew.has(locationKey(track.path)))
  }
}

// Writes identified songs' tags into their files one at a time. Once a file carries the match itself, it's read
// again so the library matches what's on disk, and the match is dropped since the file now says the same thing.
export async function saveToFiles(trackIds: number[]): Promise<SaveToFilesResult> {
  const folderCover = createFolderCoverLookup()
  const result: SaveToFilesResult = { saved: [], failed: [] }
  for (const trackId of trackIds) {
    const track = trackById(trackId)
    if (!track) continue
    if (!track.identified) {
      result.failed.push({ trackId, title: track.title, reason: 'Only identified songs can be saved to their files.' })
      continue
    }
    try {
      await writeTags(track, track.artworkId ? artworkPath(track.artworkId) : null)
      const info = await stat(track.path)
      const fresh = await readTrack({ path: track.path, format: track.format }, folderCover)
      saveTracks([{ track: fresh, stamp: { size: info.size, modified: Math.round(info.mtimeMs) } }])
      const updated = clearMatch(trackId)
      if (updated) result.saved.push(updated)
    } catch (error) {
      const reason = error instanceof WriteError ? error.message : "Couldn't save the tags. The file wasn't changed."
      result.failed.push({ trackId, title: track.title, reason })
    }
  }
  return result
}

// Checks every song's file, a batch at a time so a big library doesn't open thousands of handles at once.
export async function findMissing(): Promise<number[]> {
  const songs = trackLocations()
  const missing: number[] = []
  for (let start = 0; start < songs.length; start += STAT_BATCH) {
    const batch = songs.slice(start, start + STAT_BATCH)
    const found = await Promise.all(batch.map(({ location }) => stat(location).then((info) => info.isFile(), () => false)))
    batch.forEach(({ id }, i) => {
      if (!found[i]) missing.push(id)
    })
  }
  return missing
}
