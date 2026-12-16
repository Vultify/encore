/// <reference lib="dom" />
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { makeMp3 } from './fixtures/audio'
import { makePng } from './fixtures/png'
import { startServer, type RunningServer } from './fixtures/server'
import { importFolder, launchEncore, makeDataDir, type Encore } from './launch'
import type { EncoreApi, MiniEncoreApi } from '../src/shared/api'

// The desktop app connected to Encore Server: its library, songs and covers come from the server, and going back
// finds this computer's own library just as it was. Switching reloads the window in place, and a few checks reopen
// Encore on the same data folder to see what it starts on. The file name leaves out "server", since the server's own
// CI job runs every spec with that in its name and has no desktop app to launch.

const PASSWORD = 'correct horse battery'

// Linux tests have no keyring, so they allow Electron's built-in lock to keep the sign-in.
const SERVER_ENV = { ENCORE_ALLOW_BUILT_IN_LOCK: '1' }

let dir: string
let dataDir: string
let localMusic: string
let server: RunningServer
let encore: Encore | null = null

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'encore-connect-'))
  mkdirSync(join(dir, 'music', 'Meteora'), { recursive: true })
  writeFileSync(
    join(dir, 'music', 'Meteora', 'numb.mp3'),
    makeMp3(8, { title: 'Numb', artist: 'Linkin Park', album: 'Meteora', cover: makePng(64, 64, [220, 40, 40]) })
  )
  writeFileSync(join(dir, 'music', 'Meteora', 'faint.mp3'), makeMp3(4, { title: 'Faint', artist: 'Linkin Park', album: 'Meteora' }))
  localMusic = join(dir, 'local')
  mkdirSync(localMusic)
  writeFileSync(join(localMusic, 'home.mp3'), makeMp3(4, { title: 'Home Song', artist: 'This Computer' }))
  dataDir = makeDataDir()
  server = await startServer(dir)
  await setUpServer()
})

test.afterEach(async () => {
  await encore?.app.close().catch(() => {})
  encore = null
  await server.stop()
  rmSync(dir, { recursive: true, force: true })
  rmSync(dataDir, { recursive: true, force: true })
})

async function setUpServer(): Promise<void> {
  const response = await fetch(`${server.url}/api/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ setupToken: server.setupToken, password: PASSWORD })
  })
  expect(response.ok).toBe(true)
}

// The server's own answer to a message, signed in as a separate device.
async function askServer<T>(channel: string, ...args: unknown[]): Promise<T> {
  const signIn = await fetch(`${server.url}/api/sign-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD })
  })
  const cookie = signIn.headers.getSetCookie()[0].split(';')[0]
  const response = await fetch(`${server.url}/api/call/${channel}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ args })
  })
  return ((await response.json()) as { result: T }).result
}

async function open(): Promise<Page> {
  encore = await launchEncore(dataDir, SERVER_ENV)
  return encore.page
}

type Marked = Window & { encore?: EncoreApi; beforeSwitch?: boolean }

// Does what switches libraries, then waits for the window to reload on the server at that address, or on this
// computer's library with null. The page is marked first, so a reload on the same server is told apart too.
async function switchesTo(page: Page, address: string | null, action: () => Promise<void>): Promise<void> {
  await page.evaluate(() => void ((window as Marked).beforeSwitch = true))
  await action()
  const shown = (): Promise<string | null | undefined> =>
    page
      .evaluate(() => ((window as Marked).beforeSwitch ? undefined : (window as Marked).encore?.server.address))
      .catch(() => undefined)
  await expect.poll(shown, { timeout: 15_000 }).toBe(address)
  await page.waitForLoadState('domcontentloaded')
}

async function closeEncore(): Promise<void> {
  await encore!.app.close()
  encore = null
}

async function openSettings(page: Page): Promise<Locator> {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
  return page.getByRole('region', { name: 'Encore Server' })
}

async function openLocalFiles(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library' }).click()
  await page.getByRole('tab', { name: 'Local files' }).click()
}

const songs = (page: Page): Locator => page.getByRole('listitem')

// Connects from Settings on this computer's library, and waits for the window to show the server's.
async function connect(page: Page, address: string): Promise<void> {
  const section = await openSettings(page)
  await section.getByRole('button', { name: 'Connect', exact: true }).click()
  await section.getByLabel('Address').fill(address)
  await section.getByLabel('Password').fill(PASSWORD)
  await switchesTo(page, new URL(address).origin, () => section.getByRole('button', { name: 'Connect', exact: true }).click())
}

test("connecting plays the server's library, and going back finds this computer's library as it was", async () => {
  const page = await open()
  await importFolder(page, localMusic)
  await page.reload()
  await openLocalFiles(page)
  await expect(songs(page).filter({ hasText: 'Home Song' })).toBeVisible()

  // Something is playing on this computer's library, with the mini player showing it.
  const dock = page.getByRole('region', { name: 'Player' })
  await songs(page).filter({ hasText: 'Home Song' }).dblclick()
  await expect(dock).toContainText('Home Song')
  await dock.getByRole('button', { name: 'Pause' }).click()
  const popped = encore!.app.waitForEvent('window')
  await dock.getByRole('button', { name: 'Pop out to mini player' }).click()
  const mini = await popped
  await mini.waitForLoadState('domcontentloaded')
  await expect(mini.getByRole('region', { name: 'Mini player' })).toContainText('Home Song')
  await mini.getByRole('button', { name: 'Open Encore' }).click()
  const miniSong = (): Promise<string | null> =>
    mini.evaluate(async () => (await (window as unknown as { encore: MiniEncoreApi }).encore.mini.current())?.title ?? null)

  // A wrong password says so and keeps Encore as it is.
  const section = await openSettings(page)
  await section.getByRole('button', { name: 'Connect', exact: true }).click()
  const address = server.url.replace('http://', '')
  const warning = section.getByText(/HTTP sends your password without encryption/)
  await section.getByLabel('Address').fill(server.url)
  await expect(warning).toBeVisible()
  await section.getByLabel('Address').fill(`HTTPS://${address}`)
  await expect(warning).toHaveCount(0)
  await section.getByLabel('Address').fill(address)
  await expect(warning).toBeVisible()
  await section.getByLabel('Password').fill('not the password')
  await section.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(section.getByRole('alert')).toHaveText('Wrong password')
  await page.screenshot({ path: 'test-results/server-connect-form.png' })

  // The address works without http://, and the right password reloads the window on the server's library, with
  // nothing from this computer's still playing, in the window or the mini player.
  await section.getByLabel('Password').fill(PASSWORD)
  await switchesTo(page, server.url, () => section.getByRole('button', { name: 'Connect', exact: true }).click())
  await expect(dock).not.toContainText('Home Song')
  await expect.poll(miniSong).not.toBe('Home Song')

  await openLocalFiles(page)
  await expect(songs(page).filter({ hasText: 'Numb' })).toBeVisible()
  await expect(songs(page).filter({ hasText: 'Faint' })).toBeVisible()
  await expect(songs(page).filter({ hasText: 'Home Song' })).toHaveCount(0)
  // The server's songs are on the server, so none of them is missing.
  await page.waitForTimeout(1000)
  await expect(page.getByText('File not found')).toHaveCount(0)
  // Nothing on this computer can be added to the server's library.
  await expect(page.getByText('Drop music files anywhere')).toHaveCount(0)

  // Covers come from the server.
  const cover = songs(page).filter({ hasText: 'Numb' }).locator('img').first()
  await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)

  // Songs stream from the server, with seeking.
  await songs(page).filter({ hasText: 'Numb' }).dblclick()
  await expect(dock).toContainText('Numb')
  await expect(dock).toContainText('/ 0:08')
  await dock.getByLabel('Seek').fill('5')
  await expect(dock).toContainText(/0:0[5-7] \//)
  await dock.getByRole('button', { name: 'Pause' }).click()
  await expect.poll(miniSong).toBe('Numb')

  // Liking a song is saved on the server.
  await songs(page).filter({ hasText: 'Faint' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Like' }).click()
  await expect.poll(async () => (await askServer<{ title: string; likedAt: number | null }[]>('library:get-tracks')).find((track) => track.title === 'Faint')?.likedAt).toEqual(expect.any(Number))

  // Settings shows the server, with its Scan now in place of music folders.
  const connected = await openSettings(page)
  await expect(connected.getByText(`Connected to ${server.url}`)).toBeVisible()
  const music = page.getByRole('region', { name: 'Music' })
  await expect(music.getByRole('button', { name: 'Scan now' })).toBeVisible()
  const schedule = music.getByRole('combobox', { name: 'Scheduled scans' })
  await schedule.selectOption('360')
  await expect.poll(() => askServer('server:scan-schedule')).toMatchObject({ minutes: 360 })
  await askServer('server:set-scan-interval', 0)
  await expect(schedule).toHaveValue('0')
  // Chromium can draw transparent options on white behind Encore's light text.
  await expect(schedule.locator('option').first()).toHaveCSS('background-color', 'rgb(8, 8, 10)')
  await expect(music.getByText('Music folders')).toHaveCount(0)
  await expect(music.getByText('Library backups')).toHaveCount(0)
  expect(await page.evaluate(async () => {
    const api = (window as unknown as { encore: EncoreApi }).encore
    return [await api.backupLibrary(), await api.restoreLibrary()]
  })).toEqual([null, null])
  await connected.screenshot({ path: 'test-results/server-connected-settings.png' })

  // Identify new songs automatically is the server's own setting.
  await music.getByRole('switch', { name: 'Identify new songs automatically' }).click()
  await expect.poll(() => askServer<boolean>('server:identify-new-songs')).toBe(true)

  // A song added on the server shows up by itself, through the server's events.
  writeFileSync(join(dir, 'music', 'Meteora', 'breaking.mp3'), makeMp3(4, { title: 'Breaking the Habit', artist: 'Linkin Park', album: 'Meteora' }))
  await openLocalFiles(page)
  await expect(songs(page).filter({ hasText: 'Breaking the Habit' })).toBeVisible({ timeout: 15_000 })
  const back = await openSettings(page)

  // Going back reloads the window on this computer's library, untouched, and picks up where listening left off there.
  await switchesTo(page, null, () => back.getByRole('button', { name: 'Disconnect' }).click())
  await expect(dock).toContainText('Home Song')
  await openLocalFiles(page)
  await expect(songs(page).filter({ hasText: 'Home Song' })).toBeVisible()
  await expect(songs(page).filter({ hasText: 'Numb' })).toHaveCount(0)
  await expect((await openSettings(page)).getByRole('button', { name: 'Connect', exact: true })).toBeVisible()
})

test('desktop sign-in never forwards a password through a redirect', async () => {
  const paths: string[] = []
  const proxy = createServer((request, response) => {
    paths.push(request.url!)
    if (request.url === '/api/status') response.end(JSON.stringify({ version: '1.2.0', needsSetup: false }))
    else if (request.url === '/api/sign-in') response.writeHead(307, { Location: '/elsewhere' }).end()
    else response.writeHead(400).end()
  })
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done))
  try {
    const section = await openSettings(await open())
    await section.getByRole('button', { name: 'Connect', exact: true }).click()
    await section.getByLabel('Address').fill(`http://127.0.0.1:${(proxy.address() as { port: number }).port}`)
    await section.getByLabel('Password').fill(PASSWORD)
    await section.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(section.getByRole('alert')).toBeVisible()
    expect(paths).toEqual(['/api/status', '/api/sign-in'])
  } finally {
    proxy.close()
  }
})

test("an address that isn't Encore Server, or a server with no password yet, says so", async () => {
  const other: Server = createServer((_request, response) => response.writeHead(404).end())
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done))
  const fresh = await startServer(mkdtempSync(join(tmpdir(), 'encore-fresh-')))
  try {
    const page = await open()
    const section = await openSettings(page)
    await section.getByRole('button', { name: 'Connect', exact: true }).click()
    const tryAddress = async (address: string): Promise<void> => {
      await section.getByLabel('Address').fill(address)
      await section.getByLabel('Password').fill(PASSWORD)
      await section.getByRole('button', { name: 'Connect', exact: true }).click()
    }

    const { port } = other.address() as { port: number }
    await tryAddress(`127.0.0.1:${port}`)
    await expect(section.getByRole('alert')).toHaveText(`There's no Encore Server at http://127.0.0.1:${port}.`)

    await tryAddress(fresh.url)
    await expect(section.getByRole('alert')).toContainText('This server has no password yet.')

    await tryAddress('http://127.0.0.1:9')
    await expect(section.getByRole('alert')).toContainText("Couldn't reach Encore Server at http://127.0.0.1:9.")

    await tryAddress('ftp://nas')
    await expect(section.getByRole('alert')).toContainText("doesn't look like an address")
  } finally {
    other.close()
    await fresh.stop()
  }
})

test('a server that is off when Encore opens is noticed, and the library loads by itself once it is back', async () => {
  // Encore is opened three times, with a wait for the volume to be saved.
  test.setTimeout(60_000)
  await connect(await open(), server.url)
  await closeEncore()
  const port = Number(new URL(server.url).port)
  await server.stop()

  // Volume is this computer's, so it's still saved while the server is off.
  const first = await open()
  await expect(first.getByText(`Can't reach Encore Server at ${server.url}.`)).toBeVisible()
  // The slider opens from the mute button.
  const firstDock = first.getByRole('region', { name: 'Player' })
  await firstDock.getByRole('button', { name: 'Mute' }).hover()
  await firstDock.getByLabel('Volume').fill('0.3')
  await first.waitForTimeout(6000)
  await closeEncore()

  const page = await open()
  await expect(page.getByRole('region', { name: 'Player' }).getByLabel('Volume')).toHaveValue('0.3')
  const toast = page.getByRole('status').filter({ hasText: "Can't reach Encore Server" })
  await expect(page.getByText(`Can't reach Encore Server at ${server.url}.`)).toBeVisible()
  // Trying again while it's still off says so again.
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(toast).toHaveAttribute('data-visible', 'true')

  // Back again, the library loads without being asked, and the notice is put away. The toast keeps its last words
  // while it fades, so it's checked for being put away.
  server = await startServer(dir, port)
  await openLocalFiles(page)
  await expect(songs(page).filter({ hasText: 'Numb' })).toBeVisible({ timeout: 20_000 })
  await expect(toast).toHaveAttribute('data-visible', 'false')
})

test('a stopped server behind a proxy, like tailscale serve, is noticed as not answering', async () => {
  // Passes everything on to the server, or answers 502 Bad Gateway for it, as a proxy does when the server is down.
  let serverDown = false
  const requests: string[] = []
  let failSignOut: (() => void) | undefined
  const proxy: Server = createServer((incoming, outgoing) => {
    if (incoming.url === '/api/sign-out' || incoming.url?.endsWith('%3Aupdate-listen')) requests.push(incoming.url)
    if (incoming.url === '/api/sign-out' && !failSignOut) {
      failSignOut = () => outgoing.writeHead(502).end()
      return
    }
    if (serverDown) return void outgoing.writeHead(502).end('Bad Gateway')
    const target = new URL(server.url)
    const forward = httpRequest(
      { host: target.hostname, port: target.port, path: incoming.url, method: incoming.method, headers: incoming.headers },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(outgoing)
      }
    )
    forward.on('error', () => outgoing.destroy())
    incoming.pipe(forward)
  })
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done))
  const address = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`
  try {
    await connect(await open(), address)
    await closeEncore()
    serverDown = true
    const page = await open()
    await expect(page.getByText(`Can't reach Encore Server at ${address}.`)).toBeVisible()

    // A final listening update must go out before sign-out. Retry once, then continue offline.
    await encore!.app.evaluate(({ dialog }) => {
      let attempts = 0
      dialog.showMessageBox = (async () => ({ response: attempts++, checkboxChecked: false })) as typeof dialog.showMessageBox
    })
    const settings = await openSettings(page)
    await page.evaluate(() => {
      window.addEventListener('beforeunload', () => (window as Marked).encore!.library.updateListen(1, 2, false))
    })
    await switchesTo(page, null, () => settings.getByRole('button', { name: 'Disconnect' }).click())
    await expect.poll(() => Boolean(failSignOut)).toBe(true)
    expect(await page.evaluate(() => (window as Marked).encore!.backupLibrary())).not.toBeNull()
    const win = await encore!.app.browserWindow(page)
    await win.evaluate((window) => window.hide())
    failSignOut!()
    await expect.poll(() => win.evaluate((window) => window.isVisible())).toBe(true)
    await expect.poll(() => requests).toEqual(['/api/call/library%3Aupdate-listen', '/api/sign-out', '/api/sign-out'])
  } finally {
    proxy.closeAllConnections()
    proxy.close()
  }
})

test('a server that signed this computer out asks for the password again, and keeps where listening left off', async () => {
  let page = await open()
  await connect(page, server.url)

  // Something is playing, so there's a spot to come back to.
  await openLocalFiles(page)
  await songs(page).filter({ hasText: 'Faint' }).dblclick()
  const dock = page.getByRole('region', { name: 'Player' })
  await expect(dock).toContainText('Faint')
  await dock.getByRole('button', { name: 'Pause' }).click()
  await closeEncore()

  // Resetting the server's password, by deleting server.db, signs every device out.
  const port = Number(new URL(server.url).port)
  await server.stop()
  rmSync(join(dir, 'data', 'server.db'))
  rmSync(join(dir, 'data', 'server.db-wal'), { force: true })
  rmSync(join(dir, 'data', 'server.db-shm'), { force: true })
  server = await startServer(dir, port)
  await setUpServer()

  page = await open()
  await expect(page.getByText('Encore Server signed this computer out.')).toBeVisible()
  await page.getByRole('button', { name: 'Sign in' }).click()
  const section = page.getByRole('region', { name: 'Encore Server' })
  await expect(section.getByLabel('Address')).toHaveCount(0)
  await expect(section.getByText(/HTTP sends your password without encryption/)).toBeVisible()
  await section.getByLabel('Password').fill(PASSWORD)
  await switchesTo(page, server.url, () => section.getByRole('button', { name: 'Sign in' }).click())

  // The same server's songs keep their numbers, so the song that was playing is still there to pick up.
  await expect(page.getByRole('region', { name: 'Player' })).toContainText('Faint')
  await openLocalFiles(page)
  await expect(songs(page).filter({ hasText: 'Numb' })).toBeVisible()
})

test('signing in again warns about an older session when its saved token cannot be unlocked', async () => {
  await connect(await open(), server.url)
  await closeEncore()
  const file = join(dataDir, 'settings.json')
  const settings = JSON.parse(readFileSync(file, 'utf8'))
  settings.server.token = ''
  writeFileSync(file, JSON.stringify(settings))
  const page = await open()
  await encore!.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async (_win, options) => {
      Object.assign(globalThis, { warning: options.message })
      return { response: 0, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
  })
  await page.getByRole('button', { name: 'Sign in' }).click()
  const section = page.getByRole('region', { name: 'Encore Server' })
  await section.getByLabel('Password').fill(PASSWORD)
  await switchesTo(page, server.url, () => section.getByRole('button', { name: 'Sign in' }).click())
  await expect.poll(() => encore!.app.evaluate(() => Reflect.get(globalThis, 'warning'))).toContain('older sign-in')
  await openLocalFiles(page)
  await expect(songs(page).filter({ hasText: 'Numb' })).toBeVisible()
})

test("Disconnect stays on the server when this computer's library can't be opened, and works once it can", async () => {
  const page = await open()
  await connect(page, server.url)

  // The library file can't be opened while something else sits in its place.
  const libraryFile = join(dataDir, 'library.db')
  renameSync(libraryFile, `${libraryFile}.kept`)
  mkdirSync(libraryFile)
  const section = await openSettings(page)
  await section.getByRole('button', { name: 'Disconnect' }).click()
  await expect(section.getByRole('alert')).toContainText("This computer's library couldn't be opened, so Encore stayed connected.")
  await expect(section.getByText(`Connected to ${server.url}`)).toBeVisible()
  await openLocalFiles(page)
  await expect(songs(page).filter({ hasText: 'Numb' })).toBeVisible()

  rmSync(libraryFile, { recursive: true })
  renameSync(`${libraryFile}.kept`, libraryFile)
  const again = await openSettings(page)
  await switchesTo(page, null, () => again.getByRole('button', { name: 'Disconnect' }).click())
  await expect((await openSettings(page)).getByRole('button', { name: 'Connect', exact: true })).toBeVisible()
})

test("connecting while this computer's songs are being identified stops the run instead of waiting for it", async () => {
  // A stand-in for Apple's song search with no matches. Lookups are spaced 3 seconds apart, as they really are, so
  // identifying ten songs takes about half a minute.
  const lookups: Server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ resultCount: 0, results: [] }))
  })
  await new Promise<void>((done) => lookups.listen(0, '127.0.0.1', done))
  try {
    for (let n = 1; n <= 10; n++) writeFileSync(join(localMusic, `song-${n}.mp3`), makeMp3(2, { title: `Song ${n}`, artist: 'Someone' }))
    encore = await launchEncore(dataDir, {
      ...SERVER_ENV,
      ENCORE_LOOKUP_URL: `http://127.0.0.1:${(lookups.address() as { port: number }).port}/search`,
      ENCORE_LOOKUP_GAP_MS: '3000'
    })
    const page = encore.page
    await importFolder(page, localMusic)
    // The run is started and left going. Its answer never comes, since the page reloads on the server's library.
    await page.evaluate(async () => {
      const api = (window as unknown as { encore: EncoreApi }).encore
      const tracks = await api.library.getTracks()
      void api.identify.start(tracks.map((track) => track.id))
    })

    const started = Date.now()
    await connect(page, server.url)
    expect(Date.now() - started).toBeLessThan(12_000)
    await openLocalFiles(page)
    await expect(songs(page).filter({ hasText: 'Numb' })).toBeVisible()
  } finally {
    lookups.close()
  }
})
