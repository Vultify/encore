import { spawnSync } from 'node:child_process'
import { existsSync, statSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { Channels, type IdentifyResult, type Playlist, type Track } from '../src/shared/api'
import { makeMp3 } from './fixtures/audio'
import { makePng } from './fixtures/png'
import { startServer, type RunningServer } from './fixtures/server'
import { browser, waitForScan } from './fixtures/server-client'
import { startLookupServer } from './fixtures/lookup-server'

// Runs the built Encore Server (npm run build:server) as its own process, the way the Docker image does, and talks
// to it over HTTP like a browser would.

const PASSWORD = 'correct horse battery'

test.describe('Encore Server', () => {
  let dir: string
  let server: RunningServer

  test.beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'encore-server-'))
    mkdirSync(join(dir, 'music', 'Meteora'), { recursive: true })
    writeFileSync(join(dir, 'music', 'Meteora', 'numb.mp3'), makeMp3(3, { title: 'Numb', artist: 'Linkin Park', album: 'Meteora' }))
    // Big enough that the server makes a small copy for thumbnails, and red enough to give an accent color.
    writeFileSync(join(dir, 'music', 'Meteora', 'cover.png'), makePng(600, 600, [220, 40, 40]))
    server = await startServer(dir, undefined, { ENCORE_SCAN_MINUTES: '60' })
  })

  test.afterEach(async () => {
    await server.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  test('the scan schedule is private, validated and saved across restarts', async () => {
    const client = browser(server.url)
    const path = `/api/call/${Channels.setScanInterval}`
    expect((await client.post(path, { args: [0] })).status).toBe(401)
    await client.post('/api/setup', { password: PASSWORD, setupToken: server.setupToken })
    for (const value of ['60', false, -1, 0.01, 100000]) {
      expect((await client.post(path, { args: [value] })).status).toBe(400)
    }
    expect(await client.call(Channels.scanSchedule)).toEqual({ minutes: null, defaultMinutes: 60 })
    await client.call(Channels.setScanInterval, 0)
    await server.stop()
    server = await startServer(dir, undefined, { ENCORE_SCAN_MINUTES: '15' })
    const next = browser(server.url)
    await next.post('/api/sign-in', { password: PASSWORD })
    expect(await next.call(Channels.scanSchedule)).toEqual({ minutes: 0, defaultMinutes: 15 })
    expect(await next.call(Channels.scanMusicFolders)).toMatchObject({ found: 1 })
    expect(await next.call(Channels.setScanInterval, null)).toEqual({ minutes: null, defaultMinutes: 15 })
  })

  test('a failed second start leaves the running server’s setup token usable', async () => {
    const duplicate = spawnSync(process.execPath, ['server/dist/index.mjs'], {
      env: { ...process.env, PORT: new URL(server.url).port, ENCORE_DATA_DIR: join(dir, 'data'), ENCORE_MUSIC_DIR: join(dir, 'music') },
      timeout: 10_000,
      encoding: 'utf8'
    })
    expect(duplicate.stderr).toContain('EADDRINUSE')
    const response = await browser(server.url).post('/api/setup', { password: PASSWORD, setupToken: server.setupToken })
    expect(response.status).toBe(200)
  })

  test('only the current setup token can claim a new server, once', async () => {
    const client = browser(server.url)
    for (const setupToken of [undefined, 123, 'wrong']) {
      const response = await client.post('/api/setup', { password: PASSWORD, setupToken })
      expect(response.status).toBe(401)
      expect(response.headers.has('set-cookie')).toBe(false)
    }
    const file = join(dir, 'data', 'setup-token')
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0)
    const old = server.setupToken
    expect(JSON.stringify(await client.status()).includes(old)).toBe(false)
    await server.stop()
    server = await startServer(dir)
    const setupToken = server.setupToken
    const claim = (token: string) => browser(server.url).post('/api/setup', { password: PASSWORD, setupToken: token })
    expect((await claim(old)).status).toBe(401)
    const attempts = await Promise.all([claim(setupToken), claim(setupToken)])
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 409])
    expect(attempts.filter((r) => r.headers.has('set-cookie'))).toHaveLength(1)
    expect(existsSync(file)).toBe(false)
    await server.stop()
    server = await startServer(dir)
    expect(existsSync(file)).toBe(false)
    expect((await claim(setupToken)).status).toBe(409)
    expect((await browser(server.url).post('/api/sign-in', { password: PASSWORD })).status).toBe(200)
  })

  test('first run sets a password, then the library, playlists and streaming work once signed in', async () => {
    const client = browser(server.url)
    expect(await client.status()).toMatchObject({ needsSetup: true, signedIn: false, songs: null })

    // Nothing but the status is open before signing in.
    expect((await client.send('/media/track/1')).status).toBe(401)
    expect((await client.send('/art/thumb/x')).status).toBe(401)
    expect((await client.post(`/api/call/${Channels.getTracks}`, { args: [] })).status).toBe(401)

    // Too short is explained rather than called wrong, and doesn't count as a password try.
    const short = await client.post('/api/setup', { setupToken: server.setupToken, password: 'short' })
    expect(short.status).toBe(400)
    expect((await short.json()).error).toContain('8')
    const setUp = await client.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
    expect(setUp.status).toBe(200)
    const cookie = setUp.headers.get('set-cookie') ?? ''
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Strict/i)
    // Plain HTTP, so no Secure flag, or browsers would drop the cookie.
    expect(cookie).not.toMatch(/Secure/i)

    // Nobody else can take over the server by setting up again.
    expect((await browser(server.url).post('/api/setup', { password: 'someone else' })).status).toBe(409)

    await waitForScan(client)
    expect(await client.status()).toMatchObject({ needsSetup: false, signedIn: true, songs: 1 })

    const [track] = await client.call<Track[]>(Channels.getTracks)
    expect(track).toMatchObject({ title: 'Numb', artist: 'Linkin Park', album: 'Meteora' })
    expect(track.artworkId).toBeTruthy()

    for (const path of [`/media/track/${track.id}`, `/art/local/${track.artworkId}`, `/art/thumb/${track.artworkId}`]) {
      const head = await client.send(path, { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect(Number(head.headers.get('Content-Length'))).toBeGreaterThan(0)
      expect(head.body).toBeNull()
    }

    const ranged = await client.send(`/media/track/${track.id}`, { headers: { Range: 'bytes=0-99' } })
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('Content-Type')).toBe('audio/mpeg')
    expect(ranged.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect((await ranged.arrayBuffer()).byteLength).toBe(100)
    expect((await client.send('/media/track/999')).status).toBe(404)

    // Covers come through sharp on the server: the small copy is smaller, and the accent color is picked from it.
    const full = await client.send(`/art/local/${track.artworkId}`)
    const thumb = await client.send(`/art/thumb/${track.artworkId}`)
    expect(thumb.status).toBe(200)
    expect((await thumb.arrayBuffer()).byteLength).toBeLessThan((await full.arrayBuffer()).byteLength)
    expect(await client.call<string | null>(Channels.accentColor, track.artworkId)).toMatch(/^#[0-9a-f]{6}$/)
    expect((await client.send('/art/local/..%2Fserver.db')).status).toBe(404)
    expect((await client.send('/art/a%20b@c/x')).status).toBe(404)

    const { created } = await client.call<{ created: Playlist }>(Channels.createPlaylist, 'Gym', [track.id])
    expect(created.entries.map((entry) => entry.trackId)).toEqual([track.id])
    expect((await client.post(`/api/call/${Channels.createPlaylist}`, { args: [42] })).status).toBe(400)

    // The server never reads paths a browser sends.
    expect((await client.post(`/api/call/${Channels.importPaths}`, { args: [['/etc']] })).status).toBe(404)
    // Plain form posts from other sites can't reach it.
    const form = await client.send(`/api/call/${Channels.getTracks}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'args=[]'
    })
    expect(form.status).toBe(400)
  })

  test('signed-in clients cannot call desktop operations or choose a different scan folder', async () => {
    const client = browser(server.url)
    await client.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
    await waitForScan(client)
    const outside = join(dir, 'other')
    mkdirSync(outside)
    writeFileSync(join(outside, 'other.mp3'), makeMp3(3, { title: 'Other' }))

    for (const channel of [
      Channels.importPaths,
      Channels.addMusicFolder,
      Channels.restoreLibrary,
      Channels.folderImport,
      'library:unknown',
      'constructor',
      '__proto__'
    ]) {
      const response = await client.post(`/api/call/${encodeURIComponent(channel)}`, { args: [[outside]] })
      expect(response.status, channel).toBe(404)
      expect(await response.json()).toEqual({ error: 'Unknown message' })
    }

    await client.call(Channels.scanMusicFolders, [outside])
    expect((await client.call<Track[]>(Channels.getTracks)).map((track) => track.title)).toEqual(['Numb'])
  })

  test('playing a song or loading its cover renews the browser cookie', async () => {
    const client = browser(server.url)
    await client.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
    await waitForScan(client)
    const [track] = await client.call<Track[]>(Channels.getTracks)
    const db = new DatabaseSync(join(dir, 'data', 'server.db'))
    try {
      for (const path of [`/media/track/${track.id}`, `/art/local/${track.artworkId}`]) {
        db.prepare('UPDATE sessions SET used_at = ?').run(Date.now() - 2 * 60 * 60 * 1000)
        const response = await client.send(path)
        expect(response.status).toBe(200)
        await response.arrayBuffer()
        expect(response.headers.get('set-cookie')?.includes('Max-Age=2592000')).toBe(true)
      }
    } finally {
      db.close()
    }
  })

  test('signing in, signing out, too many wrong passwords, and staying signed in across a restart', async () => {
    const owner = browser(server.url)
    await owner.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })

    const other = browser(server.url)
    expect((await other.post('/api/sign-in', { password: 'wrong password' })).status).toBe(401)
    expect((await other.post('/api/sign-in', { password: PASSWORD })).status).toBe(200)
    expect((await other.status()).signedIn).toBe(true)
    expect((await other.post('/api/sign-out', {})).status).toBe(200)
    expect((await other.status()).signedIn).toBe(false)

    // Ten wrong tries lock out even the right password for a while.
    for (let i = 0; i < 10; i++) expect((await other.post('/api/sign-in', { password: `wrong ${i} xxxx` })).status).toBe(401)
    const locked = await other.post('/api/sign-in', { password: PASSWORD })
    expect(locked.status).toBe(429)
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0)

    // The owner's session and the password survive a restart.
    await server.stop()
    server = await startServer(dir)
    const sameCookie = owner.setCookieHeader()
    const again = await fetch(`${server.url}/api/status`, { headers: { Cookie: sameCookie } })
    expect((await again.json()).signedIn).toBe(true)
    expect((await browser(server.url).status()).needsSetup).toBe(false)

    // A restart clears the count. Guesses sent all at once count as they start, so only ten get checked.
    const crowd = browser(server.url)
    const statuses = await Promise.all(
      Array.from({ length: 30 }, (_, i) => crowd.post('/api/sign-in', { password: `guess ${i} xxxx` }).then((response) => response.status))
    )
    expect(statuses.filter((status) => status === 401)).toHaveLength(10)
    expect(statuses.filter((status) => status === 429)).toHaveLength(20)
  })

  test('only signed-in devices can list sessions, remove another device or sign everyone out', async () => {
    const owner = browser(server.url)
    await owner.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
    const other = browser(server.url)
    expect((await other.send('/api/devices')).status).toBe(401)
    expect((await other.post('/api/revoke-device', { id: 'unknown' })).status).toBe(401)
    expect((await other.post('/api/sign-out-all', {})).status).toBe(401)
    expect((await other.post('/api/change-password', { currentPassword: PASSWORD, newPassword: 'another password' })).status).toBe(401)

    const login = await other.send('/api/sign-in', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0 Safari/537.36' },
      body: JSON.stringify({ password: PASSWORD })
    })
    expect(login.status).toBe(200)
    const list = async () => {
      const response = await owner.send('/api/devices')
      expect(response.status).toBe(200)
      return (await response.json()).devices as { id: string; current: boolean }[]
    }
    const devices = await list()
    expect(devices).toHaveLength(2)
    const current = devices.find((device) => device.current)!
    const remote = devices.find((device) => !device.current)!
    expect(remote).toEqual({
      id: expect.any(String),
      name: 'Chrome on Linux',
      current: false,
      createdAt: expect.any(Number),
      lastUsedAt: expect.any(Number)
    })
    expect(remote.id).not.toBe(current.id)
    expect(remote.id === other.setCookieHeader().split('=')[1]).toBe(false)
    expect((await owner.post('/api/revoke-device', { id: current.id })).status).toBe(404)
    const revoked = await owner.post('/api/revoke-device', { id: remote.id })
    expect(await revoked.json()).toEqual({ revoked: true })
    expect((await owner.post('/api/revoke-device', { id: remote.id })).status).toBe(404)
    expect((await other.send('/api/devices')).status).toBe(401)
    expect((await other.send('/media/track/1')).status).toBe(401)
    expect(await list()).toMatchObject([{ id: current.id, current: true }])

    expect((await other.post('/api/sign-in', { password: PASSWORD })).status).toBe(200)
    const cookie = owner.setCookieHeader()
    const signedOut = await owner.post('/api/sign-out-all', {})
    expect(await signedOut.json()).toEqual({ signedIn: false })
    expect(owner.setCookieHeader()).toBe('')
    expect((await other.status()).signedIn).toBe(false)
    // Clearing the browser cookie alone would leave a copied cookie usable.
    expect((await owner.send('/api/devices', { headers: { Cookie: cookie } })).status).toBe(401)
    expect((await owner.post('/api/sign-in', { password: PASSWORD })).status).toBe(200)
  })

  test('changing the password requires the current one and invalidates every session across restarts', async () => {
    const owner = browser(server.url)
    await owner.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
    const other = browser(server.url)
    await other.post('/api/sign-in', { password: PASSWORD })
    const change = (currentPassword: string, newPassword: string) => owner.post('/api/change-password', { currentPassword, newPassword })
    const replacement = 'a different password'
    expect((await change('wrong password', replacement)).status).toBe(403)
    expect((await change(PASSWORD, 'short')).status).toBe(400)
    expect((await change(PASSWORD, PASSWORD)).status).toBe(400)
    expect((await other.status()).signedIn).toBe(true)

    const cookies = [owner.setCookieHeader(), other.setCookieHeader()]
    const changed = await change(PASSWORD, replacement)
    expect(await changed.json()).toEqual({ signedIn: false })
    expect(owner.setCookieHeader()).toBe('')
    expect((await other.status()).signedIn).toBe(false)
    await server.stop()
    server = await startServer(dir)
    for (const cookie of cookies) {
      expect((await fetch(`${server.url}/api/devices`, { headers: { Cookie: cookie } })).status).toBe(401)
    }
    const fresh = browser(server.url)
    expect((await fresh.post('/api/sign-in', { password: PASSWORD })).status).toBe(401)
    expect((await fresh.post('/api/sign-in', { password: replacement })).status).toBe(200)
  })

  test('password changes count wrong guesses toward the sign-in limit', async () => {
    const owner = browser(server.url)
    await owner.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
    for (let i = 0; i < 10; i++) {
      const attempt = await owner.post('/api/change-password', { currentPassword: `bad guess ${i}`, newPassword: 'another password' })
      expect(attempt.status).toBe(403)
    }
    const locked = await owner.post('/api/change-password', { currentPassword: PASSWORD, newPassword: 'another password' })
    expect(locked.status).toBe(429)
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await browser(server.url).post('/api/sign-in', { password: PASSWORD })).status).toBe(429)
    expect((await owner.status()).signedIn).toBe(true)
  })

  test('scan progress and new songs reach signed-in browsers as events', async () => {
    const client = browser(server.url)
    await client.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
    await waitForScan(client)

    const controller = new AbortController()
    const stream = await fetch(`${server.url}/api/events`, { headers: { Cookie: client.setCookieHeader() }, signal: controller.signal })
    expect(stream.headers.get('content-type')).toContain('text/event-stream')
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
    let received = ''
    const until = async (text: string): Promise<void> => {
      while (!received.includes(text)) received += (await reader.read()).value ?? ''
    }

    writeFileSync(join(dir, 'music', 'Meteora', 'faint.mp3'), makeMp3(3, { title: 'Faint', artist: 'Linkin Park', album: 'Meteora' }))
    // The folder watcher picks the new song up by itself.
    await until(`event: ${Channels.folderImport}`)
    expect(received).toContain('Faint')

    await client.call(Channels.scanMusicFolders)
    await until(`event: ${Channels.importProgress}`)

    // Signing out ends the stream at the next event, instead of it carrying on.
    const signOut = await fetch(`${server.url}/api/sign-out`, { method: 'POST', headers: { Cookie: client.setCookieHeader() } })
    expect(signOut.status).toBe(200)
    writeFileSync(join(dir, 'music', 'Meteora', 'somewhere.mp3'), makeMp3(3, { title: 'Somewhere', artist: 'Linkin Park' }))
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value
    }
    expect(received).not.toContain('Somewhere')
    controller.abort()

    // Signed-out browsers get nothing.
    expect((await fetch(`${server.url}/api/events`)).status).toBe(401)
  })
})

test('the server checks its music folder on a timer, and turns down a timer it cannot use', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'encore-server-'))
  mkdirSync(join(dir, 'music'), { recursive: true })
  try {
    const server = await startServer(dir, undefined, { ENCORE_SCAN_MINUTES: '0.01' })
    try {
      const client = browser(server.url)
      await client.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
      await waitForScan(client)
      const controller = new AbortController()
      const stream = await fetch(`${server.url}/api/events`, { headers: { Cookie: client.setCookieHeader() }, signal: controller.signal })
      const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
      let received = ''
      const until = async (channel: string): Promise<void> => {
        while (!received.includes(`event: ${channel}`)) {
          const { done, value } = await reader.read()
          if (done) throw new Error(`The event stream ended before ${channel}:\n${received}`)
          received += value
        }
      }
      // Nobody asks for a scan, but its progress still arrives.
      await until(Channels.importProgress)
      await client.call(Channels.setScanInterval, 0)
      await until(Channels.scanSchedule)
      received = ''
      // Wait through two old timer ticks, then restore the configured interval without restarting.
      await new Promise((resolve) => setTimeout(resolve, 1300))
      await client.call(Channels.setScanInterval, null)
      await until(Channels.scanSchedule)
      expect(received).not.toContain(`event: ${Channels.importProgress}`)
      await until(Channels.importProgress)
      controller.abort()
    } finally {
      await server.stop()
    }

    // Blank, not a number, or so long a timer would fire straight away.
    for (const minutes of [' ', 'hourly', '100000']) {
      await expect(startServer(dir, undefined, { ENCORE_SCAN_MINUTES: minutes })).rejects.toThrow('ENCORE_SCAN_MINUTES')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('with Identify new songs automatically on, the server looks up new songs by itself and keeps the matches for review', async () => {
  const lookup = await startLookupServer({
    numb: [{ trackId: 2, trackName: 'Numb', artistName: 'LINKIN PARK', collectionName: 'Meteora', trackNumber: 13, releaseDate: '2003-03-25T08:00:00Z', trackTimeMillis: 3000 }],
    faint: [{ trackId: 3, trackName: 'Faint', artistName: 'LINKIN PARK', collectionName: 'Meteora', trackNumber: 7, releaseDate: '2003-03-25T08:00:00Z', trackTimeMillis: 3000 }],
    papercut: [{ trackId: 4, trackName: 'Papercut', artistName: 'LINKIN PARK', collectionName: 'Hybrid Theory', trackNumber: 1, releaseDate: '2000-10-24T08:00:00Z', trackTimeMillis: 3000 }]
  })
  const dir = mkdtempSync(join(tmpdir(), 'encore-server-'))
  mkdirSync(join(dir, 'music'), { recursive: true })
  const settings = { ENCORE_LOOKUP_URL: lookup.url, ENCORE_LOOKUP_GAP_MS: '0' }
  let server = await startServer(dir, undefined, settings)
  try {
    const client = browser(server.url)
    await client.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
    await waitForScan(client)
    const saved = (): Promise<IdentifyResult[]> => client.call<IdentifyResult[]>(Channels.identifySaved)

    // Off to start with, so a new song is only added.
    expect(await client.call<boolean>(Channels.serverIdentifyNewSongs)).toBe(false)
    writeFileSync(join(dir, 'music', 'numb.mp3'), makeMp3(3, { title: 'Numb', artist: 'Linkin Park' }))
    await client.call(Channels.scanMusicFolders)
    expect(await saved()).toEqual([])
    expect(lookup.terms).toEqual([])

    // Switched on from any browser, it's kept by the server.
    expect((await client.post(`/api/call/${Channels.setServerIdentifyNewSongs}`, { args: ['yes'] })).status).toBe(400)
    await client.call(Channels.setServerIdentifyNewSongs, true)
    expect(await client.call<boolean>(Channels.serverIdentifyNewSongs)).toBe(true)

    // The next new songs are looked up with no browser asking.
    writeFileSync(join(dir, 'music', 'faint.mp3'), makeMp3(3, { title: 'Faint', artist: 'Linkin Park' }))
    writeFileSync(join(dir, 'music', 'papercut.mp3'), makeMp3(3, { title: 'Papercut', artist: 'Linkin Park' }))
    await client.call(Channels.scanMusicFolders)
    // Stop in a browser only ends lookups browsers asked for, not the server's own.
    await client.post(`/api/call/${Channels.identifyStop}`, { args: [] })
    // A lookup someone starts meanwhile goes ahead instead of being turned away, and the server carries on after.
    // Its match is kept for review too.
    const numb = (await client.call<Track[]>(Channels.getTracks)).find((track) => track.title === 'Numb')!
    await client.call(Channels.identifyStart, [numb.id])
    await expect.poll(async () => (await saved()).length, { timeout: 10_000 }).toBe(3)
    // Nothing is applied until it's picked.
    const tracks = await client.call<Track[]>(Channels.getTracks)
    expect(tracks.every((track) => !track.identified)).toBe(true)
    const faint = tracks.find((track) => track.title === 'Faint')!
    const papercut = tracks.find((track) => track.title === 'Papercut')!

    const faintMatch = (await saved()).find((result) => result.trackId === faint.id)!
    expect(faintMatch.candidates[0]).toMatchObject({ title: 'Faint', album: 'Meteora' })
    expect(faintMatch.candidates[0]).not.toHaveProperty('coverUrl')

    // After a restart, a match picked from a page that was already open still saves, without the list being read
    // again first.
    const port = Number(new URL(server.url).port)
    await server.stop()
    server = await startServer(dir, port, settings)
    expect(await client.call<boolean>(Channels.serverIdentifyNewSongs)).toBe(true)
    // Covers on the review page still show, for matches the list hasn't been read for yet.
    const papercutMatch = (await saved()).find((result) => result.trackId === papercut.id)!
    expect((await client.send(`/art/preview/${papercutMatch.candidates[0].id}`)).status).toBe(200)
    const picked = await client.call<Track>(Channels.identifyApply, faint.id, faintMatch.candidates[0].id)
    expect(picked).toMatchObject({ album: 'Meteora', identified: true })
    expect(picked.artworkId).toBeTruthy()
    expect((await saved()).map((result) => result.trackId).sort()).toEqual([numb.id, papercut.id].sort())

    // Skipping forgets the others.
    await client.post(`/api/call/${Channels.identifyDismiss}`, { args: [papercut.id] })
    await client.post(`/api/call/${Channels.identifyDismiss}`, { args: [numb.id] })
    await expect.poll(saved).toEqual([])

    // Switched off, new songs are left alone again.
    await client.call(Channels.setServerIdentifyNewSongs, false)
    const searches = lookup.terms.length
    writeFileSync(join(dir, 'music', 'one-step-closer.mp3'), makeMp3(3, { title: 'One Step Closer', artist: 'Linkin Park' }))
    await client.call(Channels.scanMusicFolders)
    expect(await saved()).toEqual([])
    expect(lookup.terms).toHaveLength(searches)
  } finally {
    await server.stop()
    await lookup.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('new songs the server could not look up while offline are looked up after a restart', async () => {
  const lookup = await startLookupServer({
    numb: [{ trackId: 2, trackName: 'Numb', artistName: 'LINKIN PARK', collectionName: 'Meteora', trackNumber: 13, releaseDate: '2003-03-25T08:00:00Z', trackTimeMillis: 3000 }]
  })
  const dir = mkdtempSync(join(tmpdir(), 'encore-server-'))
  mkdirSync(join(dir, 'music'), { recursive: true })
  // Nothing answers on port 9, like having no internet.
  let server = await startServer(dir, undefined, { ENCORE_LOOKUP_URL: 'http://127.0.0.1:9/search', ENCORE_LOOKUP_GAP_MS: '0' })
  try {
    const client = browser(server.url)
    await client.post('/api/setup', { setupToken: server.setupToken, password: PASSWORD })
    await waitForScan(client)
    await client.call(Channels.setServerIdentifyNewSongs, true)
    writeFileSync(join(dir, 'music', 'numb.mp3'), makeMp3(3, { title: 'Numb', artist: 'Linkin Park' }))
    await client.call(Channels.scanMusicFolders)
    const saved = (): Promise<IdentifyResult[]> => client.call<IdentifyResult[]>(Channels.identifySaved)
    expect(await saved()).toEqual([])

    // Back online after a restart, the song is still waiting, though the music folder has nothing new.
    const port = Number(new URL(server.url).port)
    await server.stop()
    server = await startServer(dir, port, { ENCORE_LOOKUP_URL: lookup.url, ENCORE_LOOKUP_GAP_MS: '0' })
    await expect.poll(async () => (await saved()).length, { timeout: 10_000 }).toBe(1)
  } finally {
    await server.stop()
    await lookup.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// The image installs sharp from server/package.json, and the tests use the root one, so they have to be the same.
test('the server image installs the same sharp the tests use', () => {
  const root = JSON.parse(readFileSync('package.json', 'utf8'))
  const image = JSON.parse(readFileSync('server/package.json', 'utf8'))
  const lock = JSON.parse(readFileSync('server/package-lock.json', 'utf8'))
  expect(image.dependencies.sharp).toBe(root.devDependencies.sharp)
  expect(lock.packages['node_modules/sharp'].version).toBe(root.devDependencies.sharp)
})
