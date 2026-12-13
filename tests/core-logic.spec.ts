import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { setCoreHost } from '../src/core/host'
import { allTracks, closeLibrary, openLibrary } from '../src/core/library/database'
import { importMusic } from '../src/core/library/import'
import { createPlaylist, allPlaylists } from '../src/core/library/playlists'
import { serveMedia } from '../src/core/library/media'
import { serveArtwork } from '../src/core/library/artwork'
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
