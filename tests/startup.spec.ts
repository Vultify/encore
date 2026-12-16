/// <reference lib="dom" />
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS } from '../src/core/library/schema'
import { locationKey } from '../src/core/library/paths'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type ElectronApplication } from '@playwright/test'
import type { EncoreApi } from '../src/shared/api'
import { makeWav } from './fixtures/audio'
import { launchEncore, makeDataDir, TempDirs } from './launch'

let app: ElectronApplication | undefined
const temp = new TempDirs()

test.afterEach(async () => {
  await app?.close()
  app = undefined
  temp.removeAll()
})

test('a damaged library file is set aside and Encore opens with a new one', async () => {
  const dataDir = temp.keep(makeDataDir())
  const music = temp.make('encore-music-')
  writeFileSync(join(music, 'Band - Fresh.wav'), makeWav(2))
  writeFileSync(join(dataDir, 'library.db'), 'this is not a database, just leftover bytes')
  // A music folder to read back in, and a saved spot pointing at a song from the old library.
  writeFileSync(
    join(dataDir, 'settings.json'),
    JSON.stringify({
      preferences: { musicFolders: [music] },
      player: {
        volume: 0.8,
        muted: false,
        session: { sourceKey: 'local-files', sourceName: 'Local files', sourceIds: [1], order: [0], cursor: 0, queuedIds: [], trackId: 1, fromQueue: false, position: 60, shuffle: false, repeat: 'off' }
      }
    })
  )

  const encore = await launchEncore(dataDir)
  app = encore.app
  // The folder is read back in first, and the notice comes after, so it isn't replaced by "Added 1 song".
  const notice = encore.page.getByRole('status').filter({ hasText: 'Your library file was damaged' })
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('library.damaged-')
  // The notice can render before Electron shows the first frame.
  await expect.poll(() => encore.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true)
  await encore.page.screenshot({ path: 'test-results/library-set-aside.png' })

  // The old file is kept, the new library has the folder's song, and the old saved spot is gone.
  expect(readdirSync(dataDir).some((name) => /^library\.damaged-.*\.db$/.test(name))).toBe(true)
  const { titles, session } = await encore.page.evaluate(async () => {
    const { encore } = window as unknown as { encore: EncoreApi }
    return { titles: (await encore.library.getTracks()).map((track) => track.title), session: (await encore.settings.getPlayer()).session }
  })
  expect(titles).toEqual(['Fresh'])
  expect(session).toBeNull()

  // It stays until dismissed, then fades out.
  await notice.getByRole('button', { name: 'Got it' }).click()
  await expect(notice).toHaveAttribute('data-visible', 'false')
})

test('a 1.1.0 desktop library keeps its songs, history and removals through upgrade and restart', async () => {
  const dataDir = temp.keep(makeDataDir())
  const music = temp.make('encore-music-')
  const song = join(music, 'Band - Original.wav')
  const removed = join(music, 'Band - Removed.wav')
  for (const file of [song, removed]) writeFileSync(file, makeWav(2))
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ preferences: { musicFolders: [music] } }))

  // Desktop 1.1.0 ended at schema 6, before saved matches and the new track ID sequence.
  const db = new DatabaseSync(join(dataDir, 'library.db'))
  try {
    for (const sql of MIGRATIONS.slice(0, 6)) db.exec(sql)
    db.exec('PRAGMA user_version = 6')
    db.prepare(`INSERT INTO tracks (id, location, location_key, format, title, added_at, liked_at)
      VALUES (42, ?, ?, 'wav', 'Original', 1, 123)`).run(song, locationKey(song))
    db.prepare('INSERT INTO removed_tracks (location_key, removed_at) VALUES (?, 2)').run(locationKey(removed))
    db.exec(`INSERT INTO playlists VALUES (1, 'Favorites', 0, 1, 1);
      INSERT INTO playlist_entries VALUES (1, 1, 42, 0, 1);
      INSERT INTO plays (track_id, played_at, listened_seconds) VALUES (42, 1, 30);`)
  } finally {
    db.close()
  }

  for (const restart of [false, true]) {
    if (restart) writeFileSync(join(music, 'Band - Fresh.wav'), makeWav(2))
    const encore = await launchEncore(dataDir)
    app = encore.app
    const state = await encore.page.evaluate(async () => {
      const { library, playlists } = (window as unknown as { encore: EncoreApi }).encore
      await library.scanMusicFolders()
      return { songs: await library.getTracks(), lists: await playlists.list(), stats: await library.listeningStats(0, 'day') }
    })
    expect(state.songs).toHaveLength(restart ? 2 : 1)
    expect(state.songs).toContainEqual(expect.objectContaining({ id: 42, title: 'Original', likedAt: 123 }))
    if (restart) expect(state.songs.find((song) => song.title === 'Fresh')?.id).toBeGreaterThan(4294967295)
    expect(state.lists).toMatchObject([{ name: 'Favorites', entries: [{ trackId: 42 }] }])
    expect(state.stats.tracks).toEqual([{ trackId: 42, plays: 1, seconds: 30 }])
    await app.close()
    app = undefined
  }

  const backup = new DatabaseSync(join(dataDir, 'backups', `library-v6-before-v${MIGRATIONS.length}.db`), { readOnly: true })
  try {
    expect(backup.prepare('PRAGMA user_version').get()?.user_version).toBe(6)
    expect(backup.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
    expect(backup.prepare('SELECT liked_at FROM tracks WHERE id = 42').get()?.liked_at).toBe(123)
  } finally {
    backup.close()
  }
})
