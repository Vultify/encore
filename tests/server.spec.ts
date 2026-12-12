import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { Channels, type Playlist, type Track } from '../src/shared/api'
import { makeMp3 } from './fixtures/audio'
import { makePng } from './fixtures/png'

// Runs the built Encore Server (npm run build:server) as its own process, the way the Docker image does, and talks
// to it over HTTP like a browser would.

const PASSWORD = 'correct horse battery'

const freePort = (): Promise<number> =>
  new Promise((done) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => done(port))
    })
  })

interface RunningServer {
  url: string
  process: ChildProcess
  stop: () => Promise<void>
}

async function startServer(dir: string): Promise<RunningServer> {
  const port = await freePort()
  const child = spawn(process.execPath, [resolve('server/dist/index.mjs')], {
    env: { ...process.env, PORT: String(port), ENCORE_DATA_DIR: join(dir, 'data'), ENCORE_MUSIC_DIR: join(dir, 'music') },
    // Its output is read as it comes, so a full pipe can't stall it, and kept to explain a failed start.
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  child.stdout!.on('data', (chunk) => (output += chunk))
  child.stderr!.on('data', (chunk) => (output += chunk))
  const url = `http://127.0.0.1:${port}`
  for (let tries = 0; ; tries++) {
    const ready = await fetch(`${url}/api/status`).then((response) => response.ok, () => false)
    if (ready) break
    if (tries > 100 || child.exitCode !== null) throw new Error(`Encore Server did not start:\n${output}`)
    await new Promise((wait) => setTimeout(wait, 100))
  }
  return {
    url,
    process: child,
    stop: () =>
      new Promise((done) => {
        if (child.exitCode !== null) return done()
        child.once('exit', () => done())
        child.kill('SIGTERM')
      })
  }
}

// A browser holding one signed-in cookie.
function browser(url: string) {
  let cookie = ''
  const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const response = await fetch(`${url}${path}`, { ...init, headers: { ...(init.headers as object), ...(cookie && { Cookie: cookie }) } })
    const set = response.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0]
    return response
  }
  const post = (path: string, body: unknown): Promise<Response> =>
    send(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return {
    send,
    post,
    status: async () => (await send('/api/status')).json(),
    call: async <T>(channel: string, ...args: unknown[]): Promise<T> => {
      const response = await post(`/api/call/${channel}`, { args })
      expect(response.status, channel).toBe(200)
      return ((await response.json()) as { result: T }).result
    },
    setCookieHeader: () => cookie
  }
}

async function waitForScan(client: ReturnType<typeof browser>): Promise<void> {
  await expect.poll(async () => (await client.status()).scan.scanning, { timeout: 10_000 }).toBe(false)
}

test.describe('Encore Server', () => {
  let dir: string
  let server: RunningServer

  test.beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'encore-server-'))
    mkdirSync(join(dir, 'music', 'Meteora'), { recursive: true })
    writeFileSync(join(dir, 'music', 'Meteora', 'numb.mp3'), makeMp3(3, { title: 'Numb', artist: 'Linkin Park', album: 'Meteora' }))
    // Big enough that the server makes a small copy for thumbnails, and red enough to give an accent color.
    writeFileSync(join(dir, 'music', 'Meteora', 'cover.png'), makePng(600, 600, [220, 40, 40]))
    server = await startServer(dir)
  })

  test.afterEach(async () => {
    await server.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  test('first run sets a password, then the library, playlists and streaming work once signed in', async () => {
    const client = browser(server.url)
    expect(await client.status()).toMatchObject({ needsSetup: true, signedIn: false, songs: null })

    // Nothing but the status is open before signing in.
    expect((await client.send('/media/track/1')).status).toBe(401)
    expect((await client.send('/art/thumb/x')).status).toBe(401)
    expect((await client.post(`/api/call/${Channels.getTracks}`, { args: [] })).status).toBe(401)

    // Too short is explained rather than called wrong, and doesn't count as a password try.
    const short = await client.post('/api/setup', { password: 'short' })
    expect(short.status).toBe(400)
    expect((await short.json()).error).toContain('8')
    const setUp = await client.post('/api/setup', { password: PASSWORD })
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

  test('signing in, signing out, too many wrong passwords, and staying signed in across a restart', async () => {
    const owner = browser(server.url)
    await owner.post('/api/setup', { password: PASSWORD })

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

  test('scan progress and new songs reach signed-in browsers as events', async () => {
    const client = browser(server.url)
    await client.post('/api/setup', { password: PASSWORD })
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

// The image installs sharp from server/package.json, and the tests use the root one, so they have to be the same.
test('the server image installs the same sharp the tests use', () => {
  const root = JSON.parse(readFileSync('package.json', 'utf8'))
  const image = JSON.parse(readFileSync('server/package.json', 'utf8'))
  const lock = JSON.parse(readFileSync('server/package-lock.json', 'utf8'))
  expect(image.dependencies.sharp).toBe(root.devDependencies.sharp)
  expect(lock.packages['node_modules/sharp'].version).toBe(root.devDependencies.sharp)
})
