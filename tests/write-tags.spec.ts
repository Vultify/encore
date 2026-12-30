import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { parseFile } from 'music-metadata'
import { AUDIO_FORMATS, type AudioFormat, type Track } from '../src/shared/api'
import { writeTags } from '../src/core/library/writeTags'
import { makeMp3, makeWav } from './fixtures/audio'

let dir: string

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'encore-write-'))
})

test.afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const song = (path: string, format: Track['format']): Track => ({
  id: 1,
  path,
  format,
  title: 'Numb',
  artist: 'Linkin Park',
  album: 'Meteora',
  albumArtist: 'Linkin Park',
  trackNumber: 13,
  discNumber: 1,
  year: 2003,
  duration: 186,
  artworkId: null,
  addedAt: 0,
  likedAt: null,
  identified: true
})

// The FLAC and M4A fixtures contain five seconds of 8 kHz mono silence encoded with FFmpeg.
function audio(format: AudioFormat): Buffer {
  if (format === 'mp3') return makeMp3(5, { title: 'Wrong Title', artist: 'Wrong Artist', album: 'Tribute Album' })
  if (format === 'wav') return makeWav(5)
  return readFileSync(resolve('tests/fixtures', `silence.${format}`))
}

for (const format of AUDIO_FORMATS) {
  test(`${format} writes tags and a cover without changing the length or leaving temporary copies`, async () => {
    const name = `numb.${format}`
    const path = join(dir, name)
    const original = audio(format)
    writeFileSync(path, original)
    const before = await parseFile(path, { duration: true })
    expect(before.format.duration).toBeGreaterThan(4.9)

    // A missing cover fails after the copy is made. The original must still be safe to retry.
    await expect(writeTags(song(path, format), join(dir, 'missing.png'))).rejects.toThrow()
    expect(readFileSync(path).equals(original)).toBe(true)
    expect(readdirSync(dir)).toEqual([name])

    const cover = resolve('resources/icon.png')
    await writeTags(song(path, format), cover)
    const after = await parseFile(path, { duration: true })
    expect(after.common).toMatchObject({ title: 'Numb', artist: 'Linkin Park', album: 'Meteora', albumArtist: 'Linkin Park', year: 2003 })
    expect(after.common.trackNumber).toBe(13)
    expect(after.common.discNumber).toBe(1)
    expect(after.common.picture?.[0]?.format).toBe('image/png')
    expect(readFileSync(cover).equals(after.common.picture![0].data)).toBe(true)
    expect(after.format.duration).toBeCloseTo(before.format.duration!, 2)
    expect(readdirSync(dir)).toEqual([name])
  })
}

test('an external edit made while tagging the copy survives the save', async () => {
  const path = join(dir, 'song.mp3')
  writeFileSync(path, makeMp3(3, { title: 'Original' }))
  const edited = makeMp3(4, { title: 'External edit' })
  const track = song(path, 'mp3')
  // Edit when the writer asks for the title, after copying and before the final file check.
  const saving = writeTags({
    ...track,
    get title() {
      writeFileSync(path, edited)
      return track.title
    }
  }, null)
  await expect(saving).rejects.toThrow('The file changed while saving')
  expect(readFileSync(path).equals(edited)).toBe(true)
  expect(readdirSync(dir)).toEqual(['song.mp3'])
})

test('refuses a file that isn’t audio and leaves it alone', async () => {
  const broken = join(dir, 'broken.mp3')
  writeFileSync(broken, 'not really audio')
  await expect(writeTags(song(broken, 'mp3'), null)).rejects.toThrow()
  expect(readFileSync(broken, 'utf8')).toBe('not really audio')
  expect(readdirSync(dir)).toEqual(['broken.mp3'])
})

test('tag saves leave unrelated files alone and reject concurrent writes to the same song', async () => {
  const path = join(dir, 'song.mp3')
  const other = join(dir, '.encore-saving-song.mp3')
  writeFileSync(other, 'keep me')
  const track = song(path, 'mp3')
  await expect(writeTags(track, null)).rejects.toThrow()
  expect(readFileSync(other, 'utf8')).toBe('keep me')
  writeFileSync(path, makeMp3(3, { title: 'Original' }))
  const first = writeTags(track, null)
  await expect(writeTags(track, null)).rejects.toThrow('already being saved')
  await first
  expect(readFileSync(other, 'utf8')).toBe('keep me')
  expect(readdirSync(dir).sort()).toEqual(['.encore-saving-song.mp3', 'song.mp3'])
})
