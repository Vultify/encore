import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from '@playwright/test'
import { Channels, type Track } from '../src/shared/api'
import { makeMp3 } from './fixtures/audio'
import { makePng } from './fixtures/png'
import { startServer, type RunningServer } from './fixtures/server'
import { browser, waitForScan } from './fixtures/server-client'

let dir: string
let music: string
let server: RunningServer
let client: ReturnType<typeof browser>

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'encore-boundaries-'))
  music = join(dir, 'music')
  mkdirSync(music)
  server = await startServer(dir)
  client = browser(server.url)
  const response = await client.post('/api/setup', { password: 'correct horse battery', setupToken: server.setupToken })
  expect(response.status).toBe(200)
  await waitForScan(client)
})

test.afterEach(async () => {
  await server.stop()
  rmSync(dir, { recursive: true, force: true })
})

test('a server scan can seek to tags at the end of a song', async () => {
  const footer = Buffer.alloc(128)
  footer.write('TAGEnd title', 'latin1')
  writeFileSync(join(music, 'untitled.mp3'), Buffer.concat([makeMp3(100, {}), footer]))
  await client.call(Channels.scanMusicFolders)
  expect(await client.call(Channels.getTracks)).toMatchObject([{ title: 'End title' }])
})

test('devices share recent file checks until a scan or library removal', async () => {
  const second = browser(server.url)
  expect((await second.post('/api/sign-in', { password: 'correct horse battery' })).status).toBe(200)
  const path = join(music, 'song.mp3')
  writeFileSync(path, makeMp3(2, { title: 'Shared' }))
  await client.call(Channels.scanMusicFolders)
  const [track] = await client.call<Track[]>(Channels.getTracks)
  expect(await client.call(Channels.findMissing)).toEqual([])

  renameSync(path, join(dir, 'offline.mp3'))
  expect(await second.call(Channels.findMissing)).toEqual([])
  expect((await second.send(`/media/track/${track.id}`)).status).toBe(404)
  expect(await client.call(Channels.findMissing)).toEqual([track.id])
  renameSync(join(dir, 'offline.mp3'), path)
  await second.call(Channels.scanMusicFolders)
  expect(await client.call(Channels.findMissing)).toEqual([])

  renameSync(path, join(dir, 'offline.mp3'))
  await second.call(Channels.scanMusicFolders)
  expect(await client.call(Channels.findMissing)).toEqual([track.id])
  await client.call(Channels.removeTracks, [track.id])
  expect(await second.call(Channels.findMissing)).toEqual([])
})

test('a returning music folder restores seeking and watching without a server restart', async () => {
  const song = makeMp3(3, { title: 'Original' })
  writeFileSync(join(music, 'song.mp3'), song)
  await client.call(Channels.scanMusicFolders)
  const [track] = await client.call<Track[]>(Channels.getTracks)
  const url = `/media/track/${track.id}`
  const seek = () => client.send(url, { headers: { Range: 'bytes=8192-9215' } })
  expect(Buffer.from(await (await client.send(url)).arrayBuffer())).toEqual(song)

  const offline = join(dir, 'offline')
  // Windows can hold the folder open briefly while the server closes the stream after the last byte.
  await expect(() => renameSync(music, offline)).toPass({ timeout: 5_000 })
  expect((await seek()).status).toBe(404)
  expect(await client.call(Channels.scanMusicFolders)).toMatchObject({ issue: 'unavailable' })
  expect((await client.status()).scan.issue).toBe('unavailable')
  expect(await client.call(Channels.findMissing)).toEqual([track.id])

  // A fresh directory at the same path forces the watcher to leave the old one.
  mkdirSync(music)
  renameSync(join(offline, 'song.mp3'), join(music, 'song.mp3'))
  expect(await client.call(Channels.scanMusicFolders)).toMatchObject({ found: 1, added: [] })
  expect((await client.status()).scan.issue).toBeUndefined()
  expect(await client.call(Channels.findMissing)).toEqual([])
  expect(await client.call(Channels.getTracks)).toMatchObject([{ id: track.id }])
  const response = await seek()
  expect(response.status).toBe(206)
  expect(response.headers.get('content-range')).toBe(`bytes 8192-9215/${song.length}`)
  expect(Buffer.from(await response.arrayBuffer())).toEqual(song.subarray(8192, 9216))

  writeFileSync(join(music, 'new.mp3'), makeMp3(2, { title: 'New' }))
  await expect.poll(async () => (await client.status()).songs, { timeout: 10_000 }).toBe(2)
})

test('an indexed album replaced by a link cannot be streamed or changed', async () => {
  const album = join(music, 'album')
  const outside = join(dir, 'music-old')
  const original = makeMp3(2, { title: 'Original' })
  mkdirSync(album)
  writeFileSync(join(album, 'song.mp3'), original)
  await client.call(Channels.scanMusicFolders)
  const [track] = await client.call<Track[]>(Channels.getTracks)

  // Give this song an accepted match without contacting a lookup service.
  const db = new DatabaseSync(join(dir, 'data', 'library.db'))
  try {
    db.prepare("INSERT INTO track_matches (track_id, source, source_id, title, matched_at) VALUES (?, 'itunes', '1', 'Matched', 1)").run(track.id)
  } finally {
    db.close()
  }
  expect(await client.call(Channels.getTracks)).toMatchObject([{ identified: true }])
  renameSync(album, outside)
  symlinkSync(outside, album, 'junction')

  expect((await client.send(`/media/track/${track.id}`)).status).toBe(404)
  expect(await client.call(Channels.findMissing)).toEqual([track.id])
  expect(await client.call(Channels.saveToFiles, [track.id])).toMatchObject({ saved: [], failed: [{ trackId: track.id }] })
  expect(readFileSync(join(outside, 'song.mp3')).equals(original)).toBe(true)

  // The match is still available to save once the real album is back.
  renameSync(album, join(dir, 'old-link'))
  renameSync(outside, album)
  expect(await client.call(Channels.saveToFiles, [track.id])).toMatchObject({
    saved: [{ id: track.id, title: 'Matched', identified: false }],
    failed: []
  })
})

test('tracks from an earlier music root stay in the library but cannot be played', async () => {
  writeFileSync(join(music, 'old.mp3'), makeMp3(2, { title: 'Old song' }))
  await client.call(Channels.scanMusicFolders)
  const [track] = await client.call<Track[]>(Channels.getTracks)
  await server.stop()

  // A string prefix check would mistake the original music folder for a child of this one.
  const next = join(dir, 'mus')
  mkdirSync(next)
  server = await startServer(dir, undefined, { ENCORE_MUSIC_DIR: next })
  client = browser(server.url)
  expect((await client.post('/api/sign-in', { password: 'correct horse battery' })).status).toBe(200)
  await waitForScan(client)
  expect(await client.call(Channels.getTracks)).toMatchObject([{ id: track.id }])
  expect(await client.call(Channels.findMissing)).toEqual([track.id])
  expect((await client.send(`/media/track/${track.id}`)).status).toBe(404)
})

test('the watcher and a full scan ignore linked music and folder covers', async () => {
  const outside = join(dir, 'other')
  mkdirSync(outside)
  writeFileSync(join(outside, 'other.mp3'), makeMp3(2, { title: 'Other' }))
  symlinkSync(outside, join(music, 'linked'), 'junction')
  // Windows requires extra privileges for links to individual files.
  if (process.platform !== 'win32') {
    writeFileSync(join(outside, 'cover.png'), makePng(32, 32, [220, 40, 40]))
    symlinkSync(join(outside, 'cover.png'), join(music, 'cover.png'))
    symlinkSync(join(outside, 'other.mp3'), join(music, 'linked.mp3'))
  }
  writeFileSync(join(music, 'song.mp3'), makeMp3(2, { title: 'Allowed' }))
  const tracks = () => client.call<Track[]>(Channels.getTracks)
  await expect.poll(tracks, { timeout: 10_000 }).toMatchObject([{ title: 'Allowed', artworkId: null }])
  expect(await client.call(Channels.scanMusicFolders)).toMatchObject({ found: 1 })
  expect(await tracks()).toMatchObject([{ title: 'Allowed', artworkId: null }])

  const fallback = makePng(32, 32, [40, 220, 40])
  writeFileSync(join(music, 'folder.png'), fallback)
  writeFileSync(join(music, 'next.mp3'), makeMp3(2, { title: 'Next' }))
  await client.call(Channels.scanMusicFolders)
  const next = (await tracks()).find((track) => track.title === 'Next')!
  expect(next.artworkId).toBeTruthy()
  expect(Buffer.from(await (await client.send(`/art/local/${next.artworkId}`)).arrayBuffer())).toEqual(fallback)
})

test('a configured data folder alias still serves its own covers', async () => {
  await server.stop()
  const alias = join(dir, 'alias')
  symlinkSync(join(dir, 'data'), alias, 'junction')
  const cover = makePng(16, 16, [40, 220, 40])
  writeFileSync(join(music, 'song.mp3'), makeMp3(2, { title: 'Song', cover }))
  server = await startServer(dir, undefined, { ENCORE_DATA_DIR: alias })
  client = browser(server.url)
  expect((await client.post('/api/sign-in', { password: 'correct horse battery' })).status).toBe(200)
  await waitForScan(client)
  const [track] = await client.call<Track[]>(Channels.getTracks)
  expect(Buffer.from(await (await client.send(`/art/local/${track.artworkId}`)).arrayBuffer())).toEqual(cover)
})

test('a linked artwork cache cannot serve images or supply accent colors', async () => {
  const id = `${'a'.repeat(40)}.png`
  const outside = join(dir, 'other')
  mkdirSync(join(outside, 'thumbs'), { recursive: true })
  const cover = makePng(64, 64, [220, 40, 40])
  writeFileSync(join(outside, id), cover)
  writeFileSync(join(outside, 'thumbs', id), cover)
  symlinkSync(outside, join(dir, 'data', 'artwork'), 'junction')

  expect((await client.send(`/art/local/${id}`)).status).toBe(404)
  expect((await client.send(`/art/thumb/${id}`)).status).toBe(404)
  expect(await client.call(Channels.accentColor, id)).toBeNull()

  writeFileSync(join(music, 'song.mp3'), makeMp3(2, { title: 'Song', cover }))
  await client.call(Channels.scanMusicFolders)
  expect(await client.call(Channels.getTracks)).toMatchObject([{ title: 'Song', artworkId: null }])
  expect(readdirSync(outside).sort()).toEqual([id, 'thumbs'])
})

test('a linked ancestor cannot redirect the configured music directory', async () => {
  await server.stop()
  writeFileSync(join(music, 'song.mp3'), makeMp3(2, { title: 'Hidden' }))
  const alias = join(dir, 'parent')
  const actual = join(dir, 'actual')
  mkdirSync(actual)
  renameSync(music, join(actual, 'music'))
  symlinkSync(actual, alias, 'junction')
  server = await startServer(dir, undefined, { ENCORE_MUSIC_DIR: join(alias, 'music') })
  client = browser(server.url)
  expect((await client.post('/api/sign-in', { password: 'correct horse battery' })).status).toBe(200)
  await waitForScan(client)
  expect(await client.call(Channels.scanMusicFolders)).toMatchObject({ found: 0, issue: 'unavailable' })
  expect(await client.call(Channels.getTracks)).toEqual([])
})

test('a rejected artwork entry can be saved when the link is removed', async () => {
  const cover = makePng(16, 16, [55, 80, 200])
  const id = `${createHash('sha1').update(cover).digest('hex')}.png`
  const cache = join(dir, 'data', 'artwork')
  mkdirSync(cache)
  symlinkSync(music, join(cache, id), 'junction')
  writeFileSync(join(music, 'one.mp3'), makeMp3(2, { title: 'One', cover }))
  await client.call(Channels.scanMusicFolders)
  expect(await client.call(Channels.getTracks)).toMatchObject([{ artworkId: null }])
  renameSync(join(cache, id), join(dir, 'old-link'))
  writeFileSync(join(music, 'two.mp3'), makeMp3(2, { title: 'Two', cover }))
  await client.call(Channels.scanMusicFolders)
  expect(readFileSync(join(cache, id))).toEqual(cover)
})
