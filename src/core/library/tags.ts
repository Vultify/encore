import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, extname } from 'node:path'
import { parseFile, parseFromTokenizer, selectCover } from 'music-metadata'
import { FileTokenizer } from 'strtok3'
import type { NewTrack } from '../../shared/api'
import type { AudioFile } from './scan'
import { serverMusicDir } from '../host'
import { openLibraryFile } from './paths'
import { saveArtwork } from './artwork'
import { guessFromName } from './fallbacks'

const clean = (value: string | undefined): string | null => value?.trim() || null
const positive = (value: number | null | undefined): number | null => (value && value > 0 ? value : null)

// Keep random access to trailing tags without letting the parser reopen a changed path.
class SongTokenizer extends FileTokenizer {
  constructor(file: FileHandle, path: string, size: number) {
    super(file, { fileInfo: { path, size } })
  }
}

// Reads one song's tags and cover. Anything missing is filled from the file name and the folder's cover image.
export async function readTrack(
  { path, format }: AudioFile,
  folderCover: (folder: string) => Promise<string | null>,
  mode: 'new' | 'refresh',
  onError?: (error: unknown) => void
): Promise<NewTrack | null> {
  const fileTitle = basename(path, extname(path))
  const track: NewTrack = {
    path,
    format,
    title: fileTitle,
    artist: null,
    album: null,
    albumArtist: null,
    trackNumber: null,
    discNumber: null,
    year: null,
    duration: null,
    artworkId: null
  }

  const server = serverMusicDir() !== undefined
  const opened = server ? await openLibraryFile(path, 'music').catch(onError ?? (() => null)) : null
  if (server && !opened) return null
  try {
    const { common, format: audio } = opened
      ? await parseFromTokenizer(new SongTokenizer(opened.file, path, opened.size))
      : await parseFile(path)
    // Some parsers accept empty or truncated input without finding an audio stream.
    if (mode === 'refresh' && !audio.codec && !audio.sampleRate && !audio.duration) return null
    const cover = selectCover(common.picture)

    // Some files, including some iTunes purchases, fill in only the "sort as" fields, so those are the backup.
    track.title = clean(common.title) ?? clean(common.titleSort) ?? fileTitle
    track.artist = clean(common.artist) ?? clean(common.artists?.join(', ')) ?? clean(common.artistSort)
    track.album = clean(common.album) ?? clean(common.albumSort)
    track.albumArtist = clean(common.albumArtist) ?? clean(common.albumArtistSort)
    track.trackNumber = positive(common.trackNumber)
    track.discNumber = positive(common.discNumber)
    track.year = positive(common.year)
    track.duration = positive(audio.duration)
    track.artworkId = cover ? await saveArtwork(cover.data, cover.format) : null
  } catch (error) {
    // New, unusual formats can still be listed by name. Never turn a filesystem error
    // into a song, or a failed reread into an update that erases known tags.
    if ((error as NodeJS.ErrnoException)?.syscall) {
      onError?.(error)
      return null
    }
    if (mode === 'refresh') return null
  } finally {
    await opened?.file.close()
  }

  // Without an artist tag, the title is usually "Artist - Title", whether it came from the tag or the file name.
  if (!track.artist) {
    const guess = guessFromName(track.title)
    track.artist = guess.artist
    track.title = guess.title
    track.trackNumber ??= guess.trackNumber
  }

  // A missing track number can still come from a file name like "02 Stand Steady".
  track.trackNumber ??= guessFromName(fileTitle).trackNumber
  track.artworkId ??= await folderCover(dirname(path))
  return track
}
