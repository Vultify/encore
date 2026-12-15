import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { mock } from 'node:test'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { coreHost, setCoreHost } from '../src/core/host'
import { allTracks, closeLibrary, library, openLibrary, removeTracks, saveMatch, setLiked, storedStamps } from '../src/core/library/database'
import { importMusic, saveToFiles } from '../src/core/library/import'
import { createPlaylist, allPlaylists } from '../src/core/library/playlists'
import { withMusicInput } from '../src/core/library/paths'
import { writeTags } from '../src/core/library/writeTags'
import { serveMedia } from '../src/core/library/media'
import { serveArtwork } from '../src/core/library/artwork'
import { listeningStats, startListen, updateListen } from '../src/core/library/history'
import { makePng } from './fixtures/png'
import { makeMp3 } from './fixtures/audio'

// Encore Server will run the core without Electron, so nothing in it may reach for Electron or the desktop app.
test('the core never imports Electron or the desktop app', () => {
  const coreDir = resolve('src/core')
  const files = readdirSync(coreDir, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'))
  expect(files.length).toBeGreaterThan(10)
  for (const file of files) {
    const source = readFileSync(join(coreDir, file), 'utf8')
    // Every way of loading a module: import ... from, a bare import, require() and import().
    const loaded = [...source.matchAll(/(?:from|import|require\()\s*\(?\s*['"`]([^'"`]+)['"`]/g)].map((match) => match[1])
    for (const name of loaded) {
      expect(name, file).not.toMatch(/^electron/)
      expect(name, file).not.toMatch(/^(\.\.\/)+(main|preload|renderer)\b/)
    }
    // Vite's build-time values only exist in the desktop app's build.
    expect(source, file).not.toContain('import.meta.env')
  }
})

test.describe('the core in plain Node', () => {
  let dir: string

  test.beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'encore-core-'))
    mkdirSync(join(dir, 'data'))
    mkdirSync(join(dir, 'music'))
    setCoreHost({ dataDir: join(dir, 'data'), fetch, openImage: async () => null, soundKey: () => null, soundKeyFromConnecting: () => false, canKeepSoundKey: () => true, saveSoundKey: () => true, deviceName: 'test', fpcalcPath: 'fpcalc' })
    openLibrary()
  })

  test.afterEach(() => {
    closeLibrary()
    rmSync(dir, { recursive: true, force: true })
  })

  test('refreshing keeps an ID, but reimporting after removal and restart gets a new one', async () => {
    const path = join(dir, 'music', 'song.mp3')
    writeFileSync(path, makeMp3(3, { title: 'Song' }))
    await importMusic([path])
    const [{ id }] = allTracks()
    writeFileSync(path, makeMp3(4, { title: 'Updated' }))
    await importMusic([path])
    expect(allTracks()).toMatchObject([{ id, title: 'Updated' }])

    expect(removeTracks([id])).toEqual([id])
    closeLibrary()
    openLibrary()
    await importMusic([path])
    expect(allTracks()[0].id).toBeGreaterThan(id)
  })

  test('batch refresh and likes return current matches in order and skip missing IDs', async () => {
    const paths = ['a.mp3', 'b.mp3'].map((name) => join(dir, 'music', name))
    for (const path of paths) writeFileSync(path, makeMp3(2, { title: 'Original' }))
    const [a, b] = (await importMusic(paths)).added
    saveMatch(a.id, {
      source: 'itunes', sourceId: '123', title: 'Matched', artist: 'Band', album: 'Album',
      albumArtist: null, trackNumber: 1, discNumber: null, year: null, artworkId: null
    })
    for (const path of paths) writeFileSync(path, makeMp3(4, { title: 'Changed' }))
    expect((await importMusic(paths)).updated).toMatchObject([
      { id: a.id, title: 'Matched', identified: true },
      { id: b.id, title: 'Changed', identified: false }
    ])
    expect(setLiked([b.id, 999, a.id], true)).toMatchObject([
      { id: b.id, title: 'Changed', likedAt: expect.any(Number) },
      { id: a.id, title: 'Matched', likedAt: expect.any(Number) }
    ])
  })

  test('scans a folder, keeps a playlist and streams a song with seeking', async () => {
    writeFileSync(join(dir, 'music', 'numb.mp3'), makeMp3(3, { title: 'Numb', artist: 'Linkin Park', album: 'Meteora' }))

    const result = await importMusic([join(dir, 'music')])
    expect(result.added.map((track) => track.title)).toEqual(['Numb'])
    const [track] = allTracks()
    expect(track).toMatchObject({ artist: 'Linkin Park', album: 'Meteora', format: 'mp3' })

    // Scanning again finds nothing new.
    expect(await importMusic([join(dir, 'music')])).toMatchObject({ found: 1, added: [], updated: [] })

    createPlaylist('Gym', [track.id])
    expect(allPlaylists().map((playlist) => playlist.name)).toEqual(['Gym'])

    const ranged = await serveMedia(new Request(`encore-media://track/${track.id}`, { headers: { Range: 'bytes=0-99' } }))
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('Content-Type')).toBe('audio/mpeg')
    expect((await ranged.arrayBuffer()).byteLength).toBe(100)

    expect((await serveMedia(new Request('encore-media://track/999'))).status).toBe(404)
  })

  test('server tag edits stay private until the verified file is ready', async () => {
    const musicDir = join(dir, 'music')
    const dataDir = join(dir, 'data')
    setCoreHost({ ...coreHost(), musicDir })
    const path = join(musicDir, 'song.mp3')
    writeFileSync(path, makeMp3(3, { title: 'Original' }))
    const [track] = (await importMusic([musicDir])).added
    const before = readdirSync(dataDir)
    let visible: string[] = []
    await writeTags({
      ...track,
      get title() {
        visible = readdirSync(musicDir)
        return 'Matched'
      }
    }, null)
    expect(visible).toEqual(['song.mp3'])
    expect(readdirSync(dataDir)).toEqual(before)
    expect(readdirSync(musicDir)).toEqual(['song.mp3'])
  })

  test('a changed staging file cannot replace a song on a writable share', async () => {
    const musicDir = join(dir, 'music')
    setCoreHost({ ...coreHost(), musicDir })
    const path = join(musicDir, 'song.mp3')
    const original = makeMp3(3, { title: 'Original' })
    writeFileSync(path, original)
    const [track] = (await importMusic([musicDir])).added
    const copy = fs.copyFile
    const copying = mock.method(fs, 'copyFile', async (...args: Parameters<typeof copy>) => {
      await copy(...args)
      if (String(args[1]).startsWith(musicDir)) writeFileSync(args[1], 'Changed on the share')
    })
    try {
      await expect(writeTags({ ...track, title: 'Matched' }, null)).rejects.toThrow('The copy changed')
      expect(readFileSync(path)).toEqual(original)
      expect(readdirSync(musicDir)).toEqual(['song.mp3'])
    } finally {
      copying.mock.restore()
    }
  })

  test('a filename reader keeps the checked song when its path is replaced', async () => {
    const musicDir = join(dir, 'music')
    setCoreHost({ ...coreHost(), musicDir })
    const path = join(musicDir, 'song.mp3')
    writeFileSync(path, 'original')
    await withMusicInput(path, async (input) => {
      renameSync(path, join(dir, 'moved.mp3'))
      writeFileSync(path, 'replacement')
      expect(readFileSync(input, 'utf8')).toBe('original')
    })
  })

  test('a desktop song replaced by a named pipe fails without waiting for a writer', async () => {
    test.skip(process.platform === 'win32', 'POSIX named pipes only')
    const path = join(dir, 'music', 'song.mp3')
    writeFileSync(path, makeMp3(3, { title: 'Original' }))
    const [track] = (await importMusic([path])).added
    renameSync(path, join(dir, 'original.mp3'))
    execFileSync('mkfifo', [path])
    expect((await serveMedia(new Request(`encore-media://track/${track.id}`))).status).toBe(404)
  })

  test('a failed reread keeps the last good tags, cover and stamp until a later scan succeeds', async () => {
    const music = join(dir, 'music')
    const path = join(music, 'guess.mp3')
    const scan = () => importMusic([music], { automatic: true })
    writeFileSync(path, makeMp3(3, { title: 'Original', artist: 'Band', album: 'First', cover: makePng(16, 16, [50, 60, 70]) }))
    const [original] = (await scan()).added
    expect(original.artworkId).toBeTruthy()
    const before = storedStamps([path])
    writeFileSync(path, '')
    expect((await scan()).updated).toEqual([])
    expect(allTracks()).toEqual([original])
    expect((await serveMedia(new Request(`encore-media://track/${original.id}`))).status).toBe(404)
    writeFileSync(path, 'not really audio')
    expect((await scan()).updated).toEqual([])
    expect(storedStamps([path])).toEqual(before)
    writeFileSync(path, makeMp3(4, { title: 'Recovered' }))
    expect((await scan()).updated).toMatchObject([{ id: original.id, title: 'Recovered' }])
  })

  test('a temporarily unreadable song is retried even when its stamp stays the same after access returns', async () => {
    test.skip(process.platform === 'win32' || process.getuid?.() === 0, 'Requires Unix file permissions')
    const path = join(dir, 'music', 'song.mp3')
    writeFileSync(path, makeMp3(2, { title: 'Original' }))
    const [original] = (await importMusic([path])).added
    writeFileSync(path, makeMp3(3, { title: 'New tags' }))
    chmodSync(path, 0)
    try {
      expect(await importMusic([path], { automatic: true })).toMatchObject({ updated: [], issue: 'permission' })
      expect(allTracks()).toEqual([original])
    } finally {
      chmodSync(path, 0o600)
    }
    expect((await importMusic([path], { automatic: true })).updated).toMatchObject([{ id: original.id, title: 'New tags' }])
  })

  test('a library failure after writing tags leaves the match available and reports that the file changed', async () => {
    const path = join(dir, 'music', 'song.mp3')
    writeFileSync(path, makeMp3(2, { title: 'Original' }))
    const [{ id }] = (await importMusic([path])).added
    saveMatch(id, {
      source: 'itunes', sourceId: '123', title: 'Matched', artist: 'Band', album: 'Album',
      albumArtist: null, trackNumber: 1, discNumber: null, year: null, artworkId: null
    })
    library().exec("CREATE TRIGGER fail_refresh BEFORE UPDATE ON tracks BEGIN SELECT RAISE(ABORT, 'test'); END")
    const result = await saveToFiles([id])
    expect(result.failed[0].reason).toContain('tags were written')
    expect(allTracks()[0].identified).toBe(true)
    library().exec('DROP TRIGGER fail_refresh')
    expect((await saveToFiles([id])).saved).toMatchObject([{ id, identified: false, title: 'Matched' }])
  })

  test('an empty or offline music folder preserves the library through restart and reconnection', async () => {
    const music = join(dir, 'music')
    const offline = join(dir, 'offline')
    const scan = () => importMusic([music], { automatic: true })
    writeFileSync(join(music, 'song.mp3'), makeMp3(3, { title: 'Original' }))
    const [{ id }] = (await scan()).added
    createPlaylist('Keep', [id])
    setLiked([id], true)
    saveMatch(id, {
      source: 'itunes', sourceId: '123', title: 'Matched', artist: 'Band', album: 'Album',
      albumArtist: null, trackNumber: 1, discNumber: null, year: null, artworkId: null
    })
    updateListen(startListen(id, null)!, 2, true)
    const snapshot = () => ({ tracks: allTracks(), playlists: allPlaylists(), history: listeningStats(0, 'day') })
    const before = snapshot()
    renameSync(music, offline)
    expect((await scan()).issue).toBe('unavailable')
    expect(snapshot()).toEqual(before)
    mkdirSync(music)
    expect((await scan()).issue).toBeUndefined()
    closeLibrary()
    openLibrary()
    expect(snapshot()).toEqual(before)
    rmSync(music, { recursive: true })
    renameSync(offline, music)
    expect(await scan()).toEqual({ found: 1, added: [], updated: [] })
    expect(snapshot()).toEqual(before)
  })

  test('a share lost after listing keeps the last good file details until the next scan', async () => {
    const music = join(dir, 'music')
    const path = join(music, 'song.mp3')
    const offline = join(dir, 'offline')
    const scan = () => importMusic([music], { automatic: true })
    writeFileSync(path, makeMp3(2, { title: 'Original' }))
    const [original] = (await scan()).added
    const before = storedStamps([path])
    writeFileSync(path, makeMp3(3, { title: 'Recovered' }))
    const list = fs.readdir
    const listing = mock.method(fs, 'readdir', async (...args: Parameters<typeof list>) => {
      const entries = await list(...args)
      if (args[0] === music) renameSync(music, offline)
      return entries
    })
    try {
      expect(await scan()).toMatchObject({ found: 1, updated: [], issue: 'unavailable' })
      expect(storedStamps([path])).toEqual(before)
      expect(allTracks()).toEqual([original])
    } finally {
      listing.mock.restore()
    }
    renameSync(offline, music)
    expect((await scan()).updated).toMatchObject([{ id: original.id, title: 'Recovered' }])
  })

  // Change the file after the scan took its first stamp, as the tag reader opens it.
  async function changeDuringRead(path: string, contents: Buffer) {
    const open = fs.open
    const reading = mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
      if (args[0] === path) writeFileSync(path, contents)
      return open(...args)
    })
    try {
      return await importMusic([path])
    } finally {
      reading.mock.restore()
    }
  }

  test('a download that grows as the tag reader opens it waits for a stable scan', async () => {
    const path = join(dir, 'music', 'song.mp3')
    writeFileSync(path, makeMp3(2, { title: 'Partial' }))
    const result = await changeDuringRead(path, makeMp3(4, { title: 'Complete' }))
    expect(result).toMatchObject({ found: 1, added: [], issue: 'changed' })
    expect(storedStamps([path]).size).toBe(0)
    expect((await importMusic([path])).added).toMatchObject([{ title: 'Complete' }])
  })

  test('a replacement truncated during a failed reread reports the change and keeps the original', async () => {
    const path = join(dir, 'music', 'song.mp3')
    writeFileSync(path, makeMp3(2, { title: 'Original' }))
    const [original] = (await importMusic([path])).added
    writeFileSync(path, makeMp3(3, { title: 'Replacement' }))
    expect(await changeDuringRead(path, Buffer.alloc(0))).toMatchObject({ updated: [], issue: 'changed' })
    expect(allTracks()).toEqual([original])
  })

  test('a folder containing only removed songs is still readable and nonempty', async () => {
    const music = join(dir, 'music')
    writeFileSync(join(music, 'song.mp3'), makeMp3(2, { title: 'Removed' }))
    const [song] = (await importMusic([music])).added
    removeTracks([song.id])
    expect(await importMusic([music], { automatic: true })).toEqual({ found: 1, added: [], updated: [] })
  })

  test('a removal during a scan wins over pending updates', async () => {
    const path = join(dir, 'music', 'song.mp3')
    writeFileSync(path, makeMp3(2, { title: 'Original' }))
    const [{ id }] = (await importMusic([path])).added
    writeFileSync(path, makeMp3(3, { title: 'Updated' }))
    const result = await importMusic([path], {
      automatic: true,
      onProgress: ({ done }) => {
        if (done && allTracks().length) removeTracks([id])
      }
    })
    expect(result.updated).toEqual([])
    expect(allTracks()).toEqual([])
    expect((await importMusic([path], { automatic: true })).added).toEqual([])
    expect((await importMusic([path])).added).toHaveLength(1)
  })

  test('serves saved covers by id and nothing else', async () => {
    mkdirSync(join(dir, 'data', 'artwork'))
    const id = `${'a'.repeat(40)}.png`
    writeFileSync(join(dir, 'data', 'artwork', id), Buffer.from([1, 2, 3]))

    const cover = await serveArtwork(new Request(`encore-art://local/${id}`))
    expect(cover.status).toBe(200)
    expect(cover.headers.get('Content-Type')).toBe('image/png')
    expect(cover.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(new Uint8Array(await cover.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))

    expect((await serveArtwork(new Request(`encore-art://local/${'b'.repeat(40)}.png`))).status).toBe(404)
    expect((await serveArtwork(new Request('encore-art://local/..%2Flibrary.db'))).status).toBe(404)
  })
})
