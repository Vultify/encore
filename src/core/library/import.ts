import { stat } from 'node:fs/promises'
import type { ImportProgress, ImportResult, NewTrack, SaveToFilesResult, ScanIssue } from '../../shared/api'
import { clearMatch, forgetRemoved, removedLocations, saveTracks, storedStamps, trackById, trackLocations, type FileStamp } from './database'
import { locationKey } from './paths'
import { artworkPath } from './artwork'
import { writeTags, WriteError } from './writeTags'
import { findAudioFiles, type AudioFile } from './scan'
import { readTrack } from './tags'
import { createFolderCoverLookup } from './fallbacks'

// How many files are read at once, and how often progress is sent to the interface.
const READ_CONCURRENCY = 8
const PROGRESS_INTERVAL_MS = 100
const STAT_BATCH = 64

const sameStamp = (a: FileStamp, b: FileStamp): boolean => a.size === b.size && a.modified === b.modified

async function fileStamp(path: string, onError: (error: unknown) => void = () => {}): Promise<FileStamp | null> {
  const info = await stat(path).catch(onError)
  return info?.isFile() ? { size: info.size, modified: Math.round(info.mtimeMs) } : null
}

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
  let issue: ScanIssue | undefined
  const onError = (error: unknown): void => {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') issue = 'permission'
    else if (issue !== 'permission') issue = 'unavailable'
  }
  const found = await findAudioFiles(paths, onError)
  let files = found
  if (automatic) {
    const removed = removedLocations(found.map((file) => file.path))
    files = found.filter((file) => !removed.has(locationKey(file.path)))
  } else {
    forgetRemoved(found.map((file) => file.path))
  }
  const stored = storedStamps(files.map((file) => file.path))

  // Songs already in the library with the same size and modified time are skipped.
  const toRead: { file: AudioFile; stamp: FileStamp; isNew: boolean }[] = []
  for (let start = 0; start < files.length; start += STAT_BATCH) {
    const batch = files.slice(start, start + STAT_BATCH)
    const stamps = await Promise.all(batch.map((file) => fileStamp(file.path, onError)))
    batch.forEach((file, index) => {
      const stamp = stamps[index]
      const previous = stored.get(locationKey(file.path))
      if (stamp && (!previous || !sameStamp(previous, stamp))) toRead.push({ file, stamp, isNew: !previous })
    })
  }

  const folderCover = createFolderCoverLookup()
  const read: { track: NewTrack; stamp: FileStamp }[] = []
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
      const { file, stamp, isNew } = toRead[index]
      const track = await readTrack(file, folderCover, isNew ? 'new' : 'refresh', onError)
      // A download or a disappearing drive can change the file while its tags are being read.
      const after = await fileStamp(file.path, onError)
      if (after && !sameStamp(stamp, after)) issue ??= 'changed'
      else if (track && after) read[index] = { track, stamp }
      done += 1
      report()
    }
  }

  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, toRead.length) }, worker))
  report(true)

  // A user can remove a song while the workers are reading. Recheck immediately
  // before the synchronous save. Filtering also skips holes left by failed reads.
  const removed = removedLocations(read.flatMap(({ track }) => [track.path]))
  const saved = saveTracks(read.filter(({ track }) => !removed.has(locationKey(track.path))))
  return {
    issue,
    found: found.length,
    added: saved.filter((track) => !stored.has(locationKey(track.path))),
    updated: saved.filter((track) => stored.has(locationKey(track.path)))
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
    let written = false
    try {
      await writeTags(track, track.artworkId ? artworkPath(track.artworkId) : null)
      written = true
      const stamp = await fileStamp(track.path)
      const fresh = stamp && (await readTrack({ path: track.path, format: track.format }, folderCover, 'refresh'))
      const after = fresh && (await fileStamp(track.path))
      if (!stamp || !fresh || !after || !sameStamp(stamp, after) || trackById(trackId)?.path !== track.path) {
        throw new WriteError("The tags were written, but Encore couldn't verify the file. Try scanning again.")
      }
      saveTracks([{ track: fresh, stamp }])
      const updated = clearMatch(trackId)
      if (updated) result.saved.push(updated)
    } catch (error) {
      const reason = error instanceof WriteError
        ? error.message
        : written
          ? "The tags were written, but Encore couldn't refresh the library. Try scanning again."
          : "Couldn't save the tags. The file wasn't changed."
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
