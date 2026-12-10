/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { dropFiles as drop } from './drop'
import { launchEncore } from './launch'
import type { EncoreApi, ImportResult } from '../src/shared/api'
import { makeMp3, makeWav } from './fixtures/audio'

let app: ElectronApplication
let page: Page
let dataDir: string
let musicDir: string
let cover: Buffer

// A small music folder: a tagged album with a cover, an untagged WAV, broken files, and files Encore should skip.
test.beforeAll(() => {
  musicDir = mkdtempSync(join(tmpdir(), 'encore-music-'))
  cover = readFileSync('resources/icon.png')
  const album = { artist: 'The Testers', album: 'Night Drive', year: '2024', cover }

  mkdirSync(join(musicDir, 'Album', 'Disc 2'), { recursive: true })
  writeFileSync(join(musicDir, 'Album', '02 Second.mp3'), makeMp3(184, { ...album, title: 'Second Song', track: '2/2' }))
  writeFileSync(join(musicDir, 'Album', '01 First.mp3'), makeMp3(3, { ...album, title: 'First Song', track: '1/2' }))
  writeFileSync(join(musicDir, 'Album', 'Disc 2', '03 Live.m4a'), '')
  writeFileSync(join(musicDir, 'Loose.wav'), makeWav(2))

  // Untagged downloads named "Artist - Title", in a folder with its own cover image.
  mkdirSync(join(musicDir, 'Downloads'))
  writeFileSync(join(musicDir, 'Downloads', 'Real Friends - Late Nights In My Car.mp3'), makeMp3(2, {}))
  writeFileSync(join(musicDir, 'Downloads', '07. Artist Two – Song Name (Official Video).mp3'), makeMp3(2, {}))
  writeFileSync(join(musicDir, 'Downloads', 'folder.png'), cover)
  writeFileSync(join(musicDir, 'Broken.FLAC'), 'not really audio')
  writeFileSync(join(musicDir, 'cover.jpg'), '')
  writeFileSync(join(musicDir, 'notes.txt'), '')
})

test.afterAll(() => {
  rmSync(musicDir, { recursive: true, force: true })
})

// Every test starts with an empty library.
test.beforeEach(async () => {
  const encore = await launchEncore()
  app = encore.app
  page = encore.page
  dataDir = encore.dataDir
})

test.afterEach(async () => {
  await app.close()
})

const songs = (...names: string[]): string[] => names.map((name) => join(musicDir, name))

const dropFiles = (paths: string[], events?: string[]): Promise<void> => drop(page, paths, events)

const importPaths = (paths: string[]): Promise<ImportResult> =>
  page.evaluate((list) => (window as unknown as { encore: EncoreApi }).encore.library.importPaths(list), paths)

test('dropped songs show their tags and cover art in Local files', async () => {
  await dropFiles(songs('Album/02 Second.mp3', 'Album/01 First.mp3', 'Loose.wav', 'cover.jpg'))

  await expect(page.getByRole('status').filter({ hasText: 'Added 3 songs' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Local files' })).toHaveAttribute('aria-selected', 'true')

  // Album songs come first in track order, the untagged file last.
  const rows = page.getByRole('list', { name: 'Local files' }).getByRole('listitem')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('First Song')
  await expect(rows.nth(0)).toContainText('The Testers · Night Drive')
  await expect(rows.nth(0)).toContainText('0:03')
  await expect(rows.nth(1)).toContainText('Second Song')
  await expect(rows.nth(1)).toContainText('3:04')
  await expect(rows.nth(2)).toContainText('Loose')
  await expect(rows.nth(2)).toContainText('Unknown artist')
  await expect(rows.nth(2)).toContainText('0:02')

  // The cover loads through the artwork scheme. The untagged song shows the music icon instead.
  const cover = rows.nth(0).locator('img')
  await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await expect(rows.nth(2).locator('img')).toHaveCount(0)

  await page.waitForTimeout(900)
  await page.screenshot({ path: 'test-results/local-files.png' })

  await dropFiles(songs('Loose.wav'))
  await expect(page.getByRole('status').filter({ hasText: 'already in your library' })).toBeVisible()
  await expect(rows).toHaveCount(3)
})

test('importing a folder reads every song in every subfolder', async () => {
  const { found, added, updated } = await importPaths([musicDir, musicDir])
  expect(found).toBe(7)
  expect(updated).toEqual([])
  // Named with / on every system, so the list below reads the same on Windows and Linux.
  const byFile = Object.fromEntries(added.map((track) => [track.path.slice(musicDir.length + 1).replaceAll(sep, '/'), track]))
  expect(Object.keys(byFile).sort()).toEqual([
    'Album/01 First.mp3',
    'Album/02 Second.mp3',
    'Album/Disc 2/03 Live.m4a',
    'Broken.FLAC',
    'Downloads/07. Artist Two – Song Name (Official Video).mp3',
    'Downloads/Real Friends - Late Nights In My Car.mp3',
    'Loose.wav'
  ])

  expect(byFile['Album/01 First.mp3']).toMatchObject({
    format: 'mp3',
    title: 'First Song',
    artist: 'The Testers',
    album: 'Night Drive',
    trackNumber: 1,
    year: 2024
  })

  // Both album songs share one saved cover file.
  const artworkId = byFile['Album/01 First.mp3'].artworkId
  expect(artworkId).toMatch(/^[a-f0-9]{40}\.png$/)
  expect(byFile['Album/02 Second.mp3'].artworkId).toBe(artworkId)
  expect(existsSync(join(dataDir, 'artwork', artworkId!))).toBe(true)

  // Files that can't be read still come back, titled by their file names.
  expect(byFile['Broken.FLAC']).toMatchObject({ format: 'flac', title: 'Broken', artist: null, duration: null })
  expect(byFile['Album/Disc 2/03 Live.m4a']).toMatchObject({ title: 'Live', trackNumber: 3 })
  expect(byFile['Loose.wav'].artworkId).toBeNull()
})

// Some real iTunes purchases have empty title, artist, and album fields, with only the "sort as" fields filled in and
// the track number only in the file name. Untagged downloads get theirs from the file name and their folder's cover.
test('songs missing their main tags get them from "sort as" tags, the file name, and the folder cover', async () => {
  const sortDir = mkdtempSync(join(tmpdir(), 'encore-sort-'))
  try {
    writeFileSync(join(sortDir, '02 Stand Steady.mp3'), makeMp3(2, { sortTitle: 'Stand Steady', sortArtist: 'Real Friends', sortAlbum: 'Composure' }))
    const {
      added: [sorted]
    } = await importPaths([sortDir])
    expect(sorted).toMatchObject({ title: 'Stand Steady', artist: 'Real Friends', album: 'Composure', trackNumber: 2 })
  } finally {
    rmSync(sortDir, { recursive: true, force: true })
  }

  const {
    added: [video, plain]
  } = await importPaths([join(musicDir, 'Downloads')])
  expect(plain).toMatchObject({ artist: 'Real Friends', title: 'Late Nights In My Car', trackNumber: null })
  expect(video).toMatchObject({ artist: 'Artist Two', title: 'Song Name', trackNumber: 7 })
  expect(plain.artworkId).toMatch(/^[a-f0-9]{40}\.png$/)
  expect(video.artworkId).toBe(plain.artworkId)
})

test('importing again skips unchanged songs and re-reads changed ones', async () => {
  const changingDir = mkdtempSync(join(tmpdir(), 'encore-changing-'))
  const song = join(changingDir, 'Changing.mp3')
  try {
    writeFileSync(song, makeMp3(2, { title: 'Old Title', artist: 'Someone' }))
    const first = await importPaths([changingDir])
    expect(first.added).toHaveLength(1)

    const again = await importPaths([changingDir])
    expect(again).toMatchObject({ found: 1, added: [], updated: [] })

    // A retagged file has a new size and modified time, so it's read again and keeps its id.
    writeFileSync(song, makeMp3(2, { title: 'New Title', artist: 'Someone' }))
    utimesSync(song, new Date(), new Date(Date.now() + 5000))
    const changed = await importPaths([changingDir])
    expect(changed.added).toEqual([])
    expect(changed.updated).toHaveLength(1)
    expect(changed.updated[0]).toMatchObject({ id: first.added[0].id, title: 'New Title' })
  } finally {
    rmSync(changingDir, { recursive: true, force: true })
  }
})

// Linux paths keep their case, so Song.wav and song.wav are two songs there, and the library keeps both.
test('on Linux, songs whose names differ only in case are both added', async () => {
  test.skip(process.platform === 'win32', 'Windows paths ignore case')
  const dir = mkdtempSync(join(tmpdir(), 'encore-case-'))
  try {
    writeFileSync(join(dir, 'Band - Song.wav'), makeWav(2))
    writeFileSync(join(dir, 'band - song.wav'), makeWav(2))
    const first = await importPaths([dir])
    expect(first.added).toHaveLength(2)
    // Reading the folder again finds both already in the library.
    const again = await importPaths([dir])
    expect(again.added).toHaveLength(0)
    expect(again.updated).toHaveLength(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
