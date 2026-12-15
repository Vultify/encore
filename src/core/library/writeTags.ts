import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseFile } from 'music-metadata'
import { File, Picture, PictureType, TagTypes } from 'node-taglib-sharp'
import { coreHost, serverMusicDir } from '../host'
import { checkLibraryPath, musicStat, openLibraryFile, withMusicInput } from './paths'
import type { AudioFormat, Track } from '../../shared/api'

// The main tag each format carries. Writing makes sure it exists, then updates every tag in the file through it.
const MAIN_TAG: Record<AudioFormat, TagTypes> = {
  mp3: TagTypes.Id3v2,
  m4a: TagTypes.Apple,
  flac: TagTypes.Xiph,
  wav: TagTypes.Id3v2
}

// The rewritten copy has to play for the same length as the original, within this many seconds.
const LENGTH_TOLERANCE = 0.5

export class WriteError extends Error {}

const writing = new Set<string>()

const sameText = (a: string | undefined, b: string | null): boolean => (a ?? '').trim() === (b ?? '').trim()

async function digest(stream: AsyncIterable<Buffer>): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}

// Verify the edited copy before replacing the original. The final rename stays on the same filesystem.
export async function writeTags(track: Track, coverPath: string | null): Promise<void> {
  if (!Object.hasOwn(MAIN_TAG, track.format)) throw new WriteError('Unsupported audio format.')
  // The tag library reopens its input by name. Keep that file off a writable music share
  // so another client cannot substitute a link while the editor is working.
  const name = `.encore-saving-${randomUUID()}.${track.format}`
  const replacement = join(dirname(track.path), name)
  const copy = serverMusicDir() === undefined ? replacement : join(coreHost().dataDir, name)
  if (writing.has(track.path)) throw new WriteError('This song is already being saved.')
  writing.add(track.path)
  let copied = false
  let staged = false

  try {
    const before = await musicStat(track.path)
    if (!before.isFile()) throw new WriteError('Expected a song file.')
    await withMusicInput(track.path, (input) => copyFile(input, copy, constants.COPYFILE_EXCL))
    copied = true
    const original = await parseFile(copy, { duration: true, skipCovers: true })
    if (coverPath) await checkLibraryPath(coverPath, 'artwork')
    const file = File.createFromPath(copy)
    try {
      file.getTag(MAIN_TAG[track.format], true)
      const tag = file.tag
      tag.title = track.title
      tag.performers = track.artist ? [track.artist] : []
      tag.album = track.album ?? ''
      tag.albumArtists = track.albumArtist ? [track.albumArtist] : []
      tag.track = track.trackNumber ?? 0
      tag.disc = track.discNumber ?? 0
      tag.year = track.year ?? 0
      if (coverPath) {
        const cover = Picture.fromPath(coverPath)
        cover.type = PictureType.FrontCover
        tag.pictures = [cover]
      }
      file.save()
    } finally {
      file.dispose()
    }

    const saved = await parseFile(copy, { duration: true, skipCovers: true })
    const lengthBefore = original.format.duration ?? 0
    const lengthAfter = saved.format.duration ?? 0
    if (Math.abs(lengthAfter - lengthBefore) > LENGTH_TOLERANCE) {
      throw new WriteError("The saved copy didn't play the same length as the original, so it wasn't used.")
    }
    if (!sameText(saved.common.title, track.title) || !sameText(saved.common.artist, track.artist) || !sameText(saved.common.album, track.album)) {
      throw new WriteError("The new tags didn't read back correctly, so the file wasn't changed.")
    }

    let verified
    if (copy !== replacement) {
      await checkLibraryPath(track.path)
      await copyFile(copy, replacement, constants.COPYFILE_EXCL)
      staged = true
      const opened = await openLibraryFile(replacement, 'music')
      verified = opened.info
      try {
        const expected = await digest(createReadStream(copy))
        if ((await digest(opened.file.createReadStream())) !== expected) throw new WriteError('The copy changed while saving.')
      } finally {
        await opened.file.close()
      }
    }
    const current = await musicStat(track.path)
    if (before.ino !== current.ino || before.size !== current.size || before.mtimeMs !== current.mtimeMs) {
      throw new WriteError('The file changed while saving. Try again after it finishes changing.')
    }
    if (verified) {
      const final = await musicStat(replacement)
      if (verified.dev !== final.dev || verified.ino !== final.ino || verified.ctimeMs !== final.ctimeMs) {
        throw new WriteError('The copy changed while saving.')
      }
    }
    await rename(replacement, track.path)
    staged = false
    if (copy === replacement) copied = false
  } catch (error) {
    if (error instanceof WriteError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EROFS') throw new WriteError('The music folder is mounted read-only.')
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      throw new WriteError('The file is in use or read-only. If Encore is playing it, play another song and try again.')
    }
    if (code === 'ENOENT') throw new WriteError("The file isn't where it used to be.")
    throw new WriteError("Couldn't save the tags. The file wasn't changed.")
  } finally {
    writing.delete(track.path)
    if (copied) await rm(copy, { force: true }).catch(() => {})
    if (staged) await checkLibraryPath(replacement).then(() => rm(replacement, { force: true })).catch(() => {})
  }
}
