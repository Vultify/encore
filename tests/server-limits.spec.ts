import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { Channels, type Track } from '../src/shared/api'
import { makeMp3 } from './fixtures/audio'
import { makePng } from './fixtures/png'
import { startServer, type RunningServer } from './fixtures/server'
import { browser, waitForScan } from './fixtures/server-client'

test('busy lookups and preview downloads are bounded across devices and recover after upstream failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'encore-limits-'))
  mkdirSync(join(dir, 'music'))
  writeFileSync(join(dir, 'music', 'song.mp3'), makeMp3(3, { title: 'Numb', artist: 'Linkin Park' }))
  const cover = makePng(16, 16, [20, 40, 200])
  const waiting: ServerResponse[] = []
  let hold = true
  const catalog = createServer((request, response) => {
    if (request.url?.startsWith('/art/')) {
      if (hold) waiting.push(response)
      else response.writeHead(200, { 'Content-Type': 'image/png' }).end(cover)
      return
    }
    const song = { kind: 'song', trackId: 2, trackName: 'Numb', artistName: 'Linkin Park', artworkUrl100: `${origin}/art/100x100bb.png` }
    response.end(JSON.stringify({ results: [song] }))
  })
  catalog.listen(0, '127.0.0.1')
  await once(catalog, 'listening')
  const origin = `http://127.0.0.1:${(catalog.address() as AddressInfo).port}`
  let server: RunningServer | undefined
  try {
    server = await startServer(dir, undefined, { ENCORE_LOOKUP_URL: `${origin}/search`, ENCORE_LOOKUP_GAP_MS: '0' })
    const first = browser(server.url)
    const second = browser(server.url)
    const password = 'correct horse battery'
    expect((await first.post('/api/setup', { password, setupToken: server.setupToken })).status).toBe(200)
    expect((await second.post('/api/sign-in', { password })).status).toBe(200)
    await waitForScan(first)
    const [track] = await first.call<Track[]>(Channels.getTracks)
    // Hold four signed-in reads open by sending the last byte of each request later.
    const firstUrl = server.url
    const reads = Array.from({ length: 4 }, () => {
      const read = request(`${firstUrl}/api/call/${Channels.getTracks}`, {
        method: 'POST',
        headers: { Cookie: first.setCookieHeader(), 'Content-Type': 'application/json', 'Content-Length': '2' }
      })
      read.write('{')
      return read
    })
    try {
      const status = async (channel: string) => {
        const response = await second.post(`/api/call/${channel}`, {})
        await response.body?.cancel()
        return response.status
      }
      await expect.poll(() => status(Channels.getTracks)).toBe(429)
      for (const channel of [Channels.listPlaylists, Channels.identifySaved, Channels.listeningStats]) {
        expect(await status(channel), channel).toBe(429)
      }
      expect(await second.call(Channels.findMissing)).toEqual([])
    } finally {
      await Promise.all(reads.map(async (read) => {
        const response = once(read, 'response')
        read.end('}')
        const [reply] = await response
        reply.resume()
        await once(reply, 'end')
      }))
    }
    expect(await second.call<Track[]>(Channels.getTracks)).toHaveLength(1)
    await first.call(Channels.identifyStart, [track.id])

    const candidate = 'itunes-2'
    const preview = `/art/preview/${candidate}`
    const applies = Array.from({ length: 4 }, () => first.post(`/api/call/${Channels.identifyApply}`, { args: [track.id, candidate] }))
    await expect.poll(() => waiting.length).toBe(4)
    for (const channel of [
      Channels.findMissing,
      Channels.scanMusicFolders,
      Channels.saveToFiles,
      Channels.identifyStart,
      Channels.identifyApply,
      Channels.soundConnection,
      Channels.connectSound,
      Channels.accentColor
    ]) {
      const response = await second.post(`/api/call/${encodeURIComponent(channel)}`, { args: [] })
      expect(response.status, channel).toBe(429)
      expect(response.headers.get('Retry-After')).toBe('1')
    }

    // An image grid has a separate budget from library commands. Failed downloads must free both.
    const previews = Array.from({ length: 8 }, () => first.send(preview))
    await expect.poll(() => waiting.length).toBe(12)
    expect((await second.send(preview)).status).toBe(429)
    expect((await browser(server.url).send(preview)).status).toBe(401)
    expect(await second.status()).toMatchObject({ signedIn: true })
    await second.call(Channels.identifyStop)
    expect(await second.call<Track[]>(Channels.getTracks)).toHaveLength(1)
    const song = await second.send(`/media/track/${track.id}`, { headers: { Range: 'bytes=0-9' } })
    expect(song.status).toBe(206)
    expect((await song.arrayBuffer()).byteLength).toBe(10)

    hold = false
    for (const response of waiting) response.writeHead(503).end()
    for (const response of await Promise.all(applies)) expect(response.status).toBe(200)
    for (const response of await Promise.all(previews)) expect(response.status).toBe(404)
    expect(await second.call(Channels.findMissing)).toEqual([])
    expect((await second.send(preview)).status).toBe(200)
  } finally {
    for (const response of waiting) if (!response.writableEnded) response.writeHead(503).end()
    await server?.stop()
    catalog.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
