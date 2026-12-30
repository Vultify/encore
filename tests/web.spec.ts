import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { Channels, type Track } from '../src/shared/api'
import { makeMp3 } from './fixtures/audio'
import { makePng } from './fixtures/png'
import { startServer, type RunningServer } from './fixtures/server'
import { startLookupServer } from './fixtures/lookup-server'

// Encore Server's web app in a real browser, served by the built server (npm run build:server).

const PASSWORD = 'correct horse battery'

async function busyOnce(page: Page, channel: string): Promise<void> {
  await page.route(`**/api/call/${channel}`, (route) =>
    route.fulfill({ status: 429, json: { error: 'Server busy. Try again shortly.' } }), { times: 1 })
}

let dir: string
let server: RunningServer

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'encore-web-'))
  mkdirSync(join(dir, 'music', 'Meteora'), { recursive: true })
  writeFileSync(
    join(dir, 'music', 'Meteora', 'numb.mp3'),
    makeMp3(4, { title: 'Numb', artist: 'Linkin Park', album: 'Meteora', cover: makePng(64, 64, [220, 40, 40]) })
  )
  writeFileSync(join(dir, 'music', 'Meteora', 'faint.mp3'), makeMp3(4, { title: 'Faint', artist: 'Linkin Park', album: 'Meteora' }))
  server = await startServer(dir)
})

test.afterEach(async () => {
  await server.stop()
  rmSync(dir, { recursive: true, force: true })
})

async function setUp(page: Page): Promise<void> {
  await page.goto(server.url)
  await expect(page.getByRole('heading', { name: 'Welcome to Encore Server' })).toBeVisible()
  await page.getByLabel('Setup token').fill(server.setupToken)
  await page.getByLabel('New password').fill(PASSWORD)
  await page.getByLabel('Type it again').fill(PASSWORD)
  await page.getByRole('button', { name: 'Set password' }).click()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
}

test('setup never forwards credentials through a redirect', async ({ page }) => {
  await page.goto(server.url)
  await page.route('**/api/setup', (route) => route.fulfill({ status: 307, headers: { Location: '/elsewhere' } }))
  const posts: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST') posts.push(new URL(request.url()).pathname)
  })
  await page.getByLabel('Setup token').fill(server.setupToken)
  await page.getByLabel('New password').fill(PASSWORD)
  await page.getByLabel('Type it again').fill(PASSWORD)
  await page.getByRole('button', { name: 'Set password' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  expect(posts).toEqual(['/api/setup'])
})

test('a new server picks a password, then plays the library in the browser without the desktop-only parts', async ({ page }) => {
  await page.goto(server.url)
  await expect(page).toHaveTitle('Encore')
  await expect(page.getByRole('heading', { name: 'Welcome to Encore Server' })).toBeVisible()

  await expect(page.getByText('HTTP sends your setup token and password without encryption. Use HTTPS instead.')).toBeVisible()
  await page.screenshot({ path: 'test-results/http-setup.png' })

  // Mistakes are caught before anything is sent.
  const token = page.getByLabel('Setup token')
  await page.getByLabel('New password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Set password' }).click()
  await expect(page.getByRole('alert')).toContainText('Enter the setup token')
  await token.fill('incorrect')
  await page.getByLabel('New password').fill('short')
  await page.getByLabel('Type it again').fill('short')
  await page.getByRole('button', { name: 'Set password' }).click()
  await expect(page.getByRole('alert')).toHaveText('Use at least 8 characters.')
  await page.getByLabel('New password').fill(PASSWORD)
  await page.getByLabel('Type it again').fill(`${PASSWORD}!`)
  await page.getByRole('button', { name: 'Set password' }).click()
  await expect(page.getByRole('alert')).toHaveText("The passwords don't match.")

  await page.getByLabel('Type it again').fill(PASSWORD)
  await page.getByRole('button', { name: 'Set password' }).click()

  await expect(page.getByRole('alert')).toContainText(/setup token/i)
  await expect(token).toHaveAttribute('aria-invalid', 'true')
  await token.fill(` ${server.setupToken} `)
  await page.getByRole('button', { name: 'Set password' }).click()

  // The library the server scanned is there, with its covers.
  const library = page.getByRole('region', { name: 'Library' })
  await library.getByRole('tab', { name: 'Local files' }).click()
  const songs = library.getByRole('list', { name: 'Local files' }).getByRole('listitem')
  await expect(songs).toHaveCount(2)
  await expect(songs.filter({ hasText: 'Numb' }).locator('img')).toHaveJSProperty('complete', true)
  expect(await songs.filter({ hasText: 'Numb' }).locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)

  // A browser has its own window buttons, no mini player, and nothing to drop.
  await expect(page.getByRole('button', { name: 'Minimize' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Close to tray' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Pop out to mini player' })).toHaveCount(0)
  await expect(page.getByText('Drop music files anywhere')).toHaveCount(0)

  // Songs stream from the server.
  const streamed = page.waitForResponse((response) => response.url().includes('/media/track/') && response.ok())
  await songs.filter({ hasText: 'Numb' }).dblclick()
  await streamed
  const dock = page.getByRole('region', { name: 'Player' })
  await expect(dock.getByRole('button', { name: 'Pause' })).toBeVisible()
  // The seek bar moving on means the song really is playing, not just asked for.
  await expect.poll(async () => Number(await dock.getByLabel('Seek').inputValue())).toBeGreaterThan(0)

  // Settings keeps what a browser can use, and adds signing out.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByRole('region', { name: 'Settings' })
  await expect(settings.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', 'https://github.com/Vultify/encore/blob/main/PRIVACY.md')
  await expect(settings.getByRole('region', { name: 'Look' })).toBeVisible()
  await expect(settings.getByRole('region', { name: 'Mini player' })).toHaveCount(0)
  await expect(settings.getByRole('region', { name: 'Startup' })).toHaveCount(0)
  await expect(settings.getByText('Music folders')).toHaveCount(0)
  await expect(settings.getByText('Library backups')).toHaveCount(0)
  await expect(settings.getByText('Check for updates automatically')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/web-settings.png' })

  // Preferences stay in this browser.
  await settings.getByRole('radio', { name: 'Violet' }).click()
  await page.reload()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
  await expect(settings.getByRole('radio', { name: 'Violet' })).toHaveAttribute('aria-checked', 'true')

  await settings.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in to Encore' })).toBeVisible()
})

test('scheduled scans stay in sync across tabs and recover from a failed save', async ({ page, context }) => {
  await setUp(page)
  const other = await context.newPage()
  await other.goto(server.url)
  const schedule = (tab: Page) => tab.getByRole('combobox', { name: 'Scheduled scans' })
  for (const tab of [page, other]) {
    await tab.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
    await expect(schedule(tab)).toHaveValue('default')
  }
  await schedule(page).selectOption('0')
  await expect(schedule(other)).toHaveValue('0')
  await page.getByRole('region', { name: 'Music' }).screenshot({ path: 'test-results/scan-schedule.png' })
  await busyOnce(page, Channels.setScanInterval)
  await schedule(page).selectOption('1440')
  await expect(page.getByRole('alert')).toContainText('Couldn’t save the scan schedule')
  await expect(schedule(page)).toHaveValue('0')
  await schedule(page).selectOption('1440')
  await expect(schedule(other)).toHaveValue('1440')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a lost save reply does not override the schedule confirmed by the event stream', async ({ page }) => {
  await setUp(page)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
  const schedule = page.getByRole('combobox', { name: 'Scheduled scans' })
  await page.route(`**/api/call/${Channels.setScanInterval}`, async (route) => {
    await route.fetch()
    await expect(schedule).toHaveValue('360')
    await route.abort()
  })
  await schedule.selectOption('360')
  await expect(schedule).toBeEnabled()
  await expect(schedule).toHaveValue('360')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('failed sign-out offers a retry even after leaving Settings', async ({ page }) => {
  await setUp(page)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
  const button = page.getByRole('button', { name: 'Sign out' })
  const warning = page.getByRole('status').filter({ hasText: "Couldn't confirm sign-out" })
  await page.route('**/api/sign-out', async (route) => {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' }).click()
    await route.fulfill({ status: 502 })
  }, { times: 1 })
  await button.click()
  await expect(warning).toHaveAttribute('data-visible', 'true')
  await page.screenshot({ path: 'test-results/sign-out-retry.png' })
  await page.route('**/api/sign-out', (route) => route.fulfill({ status: 200, body: 'Gateway error' }), { times: 1 })
  const retry = warning.getByRole('button', { name: 'Retry' })
  await retry.click()
  await expect(warning).toHaveAttribute('data-visible', 'true')
  await page.route('**/api/sign-out', (route) => route.fulfill({ status: 401 }), { times: 1 })
  await retry.click()
  await expect(warning).toHaveAttribute('data-visible', 'true')
  await retry.click()
  await expect(page.getByRole('heading', { name: 'Sign in to Encore' })).toBeVisible()
})

// The request fixture keeps its own cookies, like a second device.
async function serverSettings(page: Page, other: APIRequestContext) {
  await setUp(page)
  expect((await other.post(`${server.url}/api/sign-in`, { data: { password: PASSWORD } })).ok()).toBe(true)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
  return page.getByRole('region', { name: 'Encore Server' })
}

test('Manage devices retries a failed load and signs out just the other device', async ({ page, request }) => {
  const settings = await serverSettings(page, request)
  await page.route('**/api/devices', (route) => route.fulfill({ status: 502 }), { times: 1 })
  await settings.getByRole('button', { name: 'Manage devices' }).click()
  await expect(settings.getByRole('alert')).toBeVisible()
  await settings.getByRole('button', { name: 'Retry' }).click()
  const devices = settings.getByRole('list', { name: 'Signed-in devices' })
  const rows = devices.getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: 'This device' })).toHaveCount(1)
  await devices.screenshot({ path: 'test-results/web-devices.png' })
  await rows.filter({ hasText: 'Last active' }).getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('This device')
  expect((await request.get(`${server.url}/api/devices`)).status()).toBe(401)
  expect((await page.request.get(`${server.url}/api/devices`)).ok()).toBe(true)
})

test('retrying after a lost sign-out reply clears the warning and the stale device', async ({ page, request }) => {
  const settings = await serverSettings(page, request)
  await settings.getByRole('button', { name: 'Manage devices' }).click()
  const rows = settings.getByRole('list', { name: 'Signed-in devices' }).getByRole('listitem')
  const signOut = rows.getByRole('button', { name: 'Sign out' })
  await page.route('**/api/revoke-device', async (route) => {
    expect((await route.fetch()).ok()).toBe(true)
    await route.fulfill({ status: 502 })
  }, { times: 1 })
  await signOut.click()
  const warning = page.getByRole('status').filter({ hasText: "Couldn't confirm sign-out" })
  await expect(warning).toHaveAttribute('data-visible', 'true')
  expect((await request.get(`${server.url}/api/devices`)).status()).toBe(401)
  await signOut.click()
  await expect(rows).toHaveCount(1)
  await expect(warning).not.toHaveAttribute('data-visible', 'true')
})

test('a failed device sign-out warns even after leaving Settings', async ({ page, request }) => {
  const settings = await serverSettings(page, request)
  await settings.getByRole('button', { name: 'Manage devices' }).click()
  await page.route('**/api/revoke-device', async (route) => {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' }).click()
    await route.fulfill({ status: 502 })
  }, { times: 1 })
  await settings.getByRole('list', { name: 'Signed-in devices' }).getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('status').filter({ hasText: "Couldn't confirm sign-out" })).toHaveAttribute('data-visible', 'true')
  expect((await request.get(`${server.url}/api/devices`)).ok()).toBe(true)
})

test('signing out all devices needs confirmation and includes this browser', async ({ page, request }) => {
  const settings = await serverSettings(page, request)
  await settings.getByRole('button', { name: 'Manage devices' }).click()
  const all = settings.getByRole('button', { name: 'Sign out all devices' })
  const confirm = page.getByRole('alertdialog')
  await all.click()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()
  expect((await request.get(`${server.url}/api/devices`)).ok()).toBe(true)
  await all.click()
  await confirm.getByRole('button', { name: 'Sign out all devices' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in to Encore' })).toBeVisible()
  expect((await request.get(`${server.url}/api/devices`)).status()).toBe(401)
})

test('changing the server password checks the old password and signs out every device', async ({ page, request }) => {
  const settings = await serverSettings(page, request)
  await settings.getByRole('button', { name: 'Change password' }).click()
  await expect(settings.getByText(/HTTP sends your passwords without encryption/)).toBeVisible()
  const save = settings.getByRole('button', { name: 'Save password' })
  const next = `${PASSWORD} changed`
  await settings.getByLabel('Current password').fill('wrong password')
  await settings.getByLabel('New password').fill(next)
  await settings.getByLabel('Type it again').fill(PASSWORD)
  await save.click()
  await expect(settings.getByRole('alert')).toContainText("passwords don't match")
  await settings.getByLabel('Type it again').fill(next)
  await save.click()
  await expect(settings.getByRole('alert')).toContainText(/wrong|incorrect/i)
  expect((await request.get(`${server.url}/api/devices`)).ok()).toBe(true)
  await settings.getByLabel('Current password').fill(PASSWORD)
  await save.click()
  await expect(page.getByRole('heading', { name: 'Sign in to Encore' })).toBeVisible()
  expect((await request.get(`${server.url}/api/devices`)).status()).toBe(401)
  await page.getByLabel('Password').fill(next)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
})

test('signing in, with a wrong password first, and the page served with the right headers', async ({ page, request }) => {
  await setUp(page)
  await page.context().clearCookies()
  await page.reload()

  await expect(page.getByRole('heading', { name: 'Sign in to Encore' })).toBeVisible()
  await expect(page.getByText(/HTTP sends your password without encryption/)).toBeVisible()
  await page.getByLabel('Password').fill('not the password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert')).toHaveText('Wrong password')
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
  await page.screenshot({ path: 'test-results/web-library.png' })

  // The page is always checked again, so an updated server's page shows straight away. Its scripts are kept for good,
  // since their names change with their contents.
  const home = await request.get(server.url)
  expect(home.headers()['cache-control']).toBe('no-cache')
  expect(home.headers()['x-frame-options']).toBe('DENY')
  const script = (await home.text()).match(/src="(\/assets\/[^"]+\.js)"/)![1]
  const asset = await request.get(`${server.url}${script}`)
  expect(asset.ok()).toBe(true)
  expect(asset.headers()['cache-control']).toContain('immutable')
  expect((await request.get(`${server.url}/assets/missing.js`)).status()).toBe(404)

  // A phone adding the page to its home screen gets Encore's icon, before anyone signs in on it.
  expect(await home.text()).toContain('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"')
  const manifest = await request.get(`${server.url}/manifest.webmanifest`)
  expect(manifest.headers()['content-type']).toContain('application/manifest+json')
  const icons = ((await manifest.json()) as { icons: { src: string }[] }).icons.map((icon) => icon.src)
  for (const icon of [...icons, '/icons/apple-touch-icon.png', '/icons/favicon.svg']) {
    const response = await request.get(`${server.url}${icon}`)
    expect(response.ok(), icon).toBe(true)
    expect(response.headers()['content-type']).toMatch(/^image\//)
  }
})

test('a device signed out from elsewhere goes back to the sign-in screen', async ({ page }) => {
  await setUp(page)
  // The session ends without this page knowing, as when it runs out or the password is reset.
  await page.evaluate(() => fetch('/api/sign-out', { method: 'POST' }))
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in to Encore' })).toBeVisible()
})

test('dropping a file on the page is turned away instead of leaving Encore', async ({ page }) => {
  await setUp(page)
  const before = page.url()
  // A file dragged in from the desktop, which the browser would otherwise open in place of Encore.
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(['not really music'], 'song.mp3', { type: 'audio/mpeg' }))
    return data
  })
  const prevented = await page.evaluate((dataTransfer) => {
    const over = new DragEvent('dragover', { dataTransfer, cancelable: true, bubbles: true })
    const drop = new DragEvent('drop', { dataTransfer, cancelable: true, bubbles: true })
    document.body.dispatchEvent(over)
    document.body.dispatchEvent(drop)
    return over.defaultPrevented && drop.defaultPrevented
  }, transfer)
  expect(prevented).toBe(true)
  expect(page.url()).toBe(before)
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
})

test('a proxy error opening the event stream does not stop library updates', async ({ page }) => {
  await page.route('**/api/events', (route) => route.fulfill({ status: 502 }), { times: 1 })
  const connected = page.waitForResponse((response) => response.url().endsWith('/api/events') && response.ok(), { timeout: 10_000 })
  await setUp(page)
  await connected
  const library = page.getByRole('region', { name: 'Library' })
  await library.getByRole('tab', { name: 'Local files' }).click()
  const songs = library.getByRole('list', { name: 'Local files' }).getByRole('listitem')
  await expect(songs).toHaveCount(2)
  writeFileSync(join(dir, 'music', 'new.mp3'), makeMp3(4, { title: 'New song' }))
  await expect(songs).toHaveCount(3, { timeout: 10_000 })
})

test('songs the server found while restarting show up once the page reconnects', async ({ page }) => {
  await setUp(page)
  const library = page.getByRole('region', { name: 'Library' })
  await library.getByRole('tab', { name: 'Local files' }).click()
  const songs = library.getByRole('list', { name: 'Local files' }).getByRole('listitem')
  await expect(songs).toHaveCount(2)

  // The server goes down, a song is added, and it comes back on the same address and scans it in before the page's
  // event stream reconnects.
  const port = Number(new URL(server.url).port)
  await server.stop()
  writeFileSync(join(dir, 'music', 'Meteora', 'somewhere.mp3'), makeMp3(4, { title: 'Somewhere I Belong', artist: 'Linkin Park', album: 'Meteora' }))
  server = await startServer(dir, port)
  await expect(songs).toHaveCount(3, { timeout: 15_000 })
})

test('near the end of a song, the start of the next one is read ahead, so a sleeping NAS drive wakes in time', async ({ page }) => {
  await setUp(page)
  const library = page.getByRole('region', { name: 'Library' })
  await library.getByRole('tab', { name: 'Local files' }).click()
  const songs = library.getByRole('list', { name: 'Local files' }).getByRole('listitem')
  await expect(songs).toHaveCount(2)
  const first = (await songs.first().textContent())!.includes('Faint') ? 'Faint' : 'Numb'
  const second = first === 'Faint' ? 'Numb' : 'Faint'

  // The player's own requests for songs, as opposed to the read-ahead, which asks for just the start.
  const played: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/media/track/') && request.headers().range !== 'bytes=0-262143') played.push(request.url())
  })
  // The songs are 4 seconds long, well inside the read-ahead window, so the read starts as soon as the first plays.
  const readAhead = page.waitForResponse((response) => response.request().headers().range === 'bytes=0-262143')
  await songs.filter({ hasText: first }).dblclick()
  const ahead = await readAhead
  expect(ahead.status()).toBe(206)
  // It's read while the first song is still on.
  const dock = page.getByRole('region', { name: 'Player' })
  await expect(dock).toContainText(first)

  // Then the next song plays as usual, and it's the very song that was read ahead.
  await expect(dock).toContainText(second, { timeout: 10_000 })
  await expect.poll(() => new Set(played).size).toBe(2)
  expect(ahead.url()).toBe(played.at(-1))
  expect(ahead.url()).not.toBe(played[0])
})

test('a missing share is reported only after sign-in and an empty folder clears the warning', async ({ page, request }) => {
  await server.stop()
  const share = join(dir, 'share')
  server = await startServer(dir, undefined, { ENCORE_MUSIC_DIR: share })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await setUp(page)
  const warning = page.getByRole('status').filter({ hasText: 'Check the folder, drive or network share' })
  await expect(warning).toBeVisible()
  expect((await (await request.get(`${server.url}/api/status`)).json()).scan).not.toHaveProperty('issue')
  await page.screenshot({ path: 'test-results/missing-share.png' })
  await warning.getByRole('button', { name: 'Got it' }).click()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
  const scan = page.getByRole('button', { name: 'Scan now' })
  await scan.click()
  await expect(warning).toHaveAttribute('data-visible', 'true')
  mkdirSync(share)
  // A scan requested elsewhere clears the warning even when there are no new songs.
  const recovered = await page.request.post(`${server.url}/api/call/${Channels.scanMusicFolders}`, { data: { args: [] } })
  expect(recovered.status()).toBe(200)
  await expect(warning).toHaveAttribute('data-visible', 'false')
  await scan.click()
  await expect(page.getByRole('status').filter({ hasText: 'No supported songs found' })).toBeVisible()
  expect((await (await page.request.get(`${server.url}/api/status`)).json()).scan).not.toHaveProperty('issue')
  expect(errors).toEqual([])
})

test('a partially readable music folder still loads songs and explains Docker permissions', async ({ page }) => {
  test.skip(process.platform === 'win32' || process.getuid?.() === 0, 'Requires Unix file permissions')
  await server.stop()
  const locked = join(dir, 'music', 'locked')
  mkdirSync(locked, { mode: 0 })
  try {
    server = await startServer(dir)
    await setUp(page)
    await expect(page.getByRole('status').filter({ hasText: 'PUID and PGID' })).toBeVisible()
    await page.getByRole('tab', { name: 'Local files' }).click()
    await expect(page.getByRole('list', { name: 'Local files' }).getByRole('listitem')).toHaveCount(2)
  } finally {
    chmodSync(locked, 0o755)
  }
})

test('a watcher reports an unreadable song even when nothing was added', async ({ page }) => {
  test.skip(process.platform === 'win32' || process.getuid?.() === 0, 'Requires Unix file permissions')
  await setUp(page)
  const song = join(dir, 'music', 'locked.mp3')
  writeFileSync(song, makeMp3(3, { title: 'Locked' }), { mode: 0 })
  try {
    await expect(page.getByRole('status').filter({ hasText: 'Music access denied' })).toBeVisible({ timeout: 10_000 })
  } finally {
    chmodSync(song, 0o600)
  }
})

test('Scan now in Settings reads the music folder on the spot', async ({ page }) => {
  await setUp(page)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
  const scanNow = page.getByRole('region', { name: 'Settings' }).getByRole('button', { name: 'Scan now' })
  await busyOnce(page, Channels.scanMusicFolders)
  await scanNow.click()
  await expect(page.getByRole('status').filter({ hasText: 'Server busy' })).toBeVisible()
  await scanNow.click()
  await expect(page.getByRole('status').filter({ hasText: 'No new music in the music folder' })).toBeVisible()

  // Clicked straight away, before the folder watcher has waited for the copy to settle.
  writeFileSync(join(dir, 'music', 'Meteora', 'somewhere.mp3'), makeMp3(4, { title: 'Somewhere I Belong', artist: 'Linkin Park', album: 'Meteora' }))
  await scanNow.click()
  await expect(page.getByRole('status').filter({ hasText: 'Added 1 song from your music folders' })).toBeVisible()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library' }).click()
  const library = page.getByRole('region', { name: 'Library' })
  await library.getByRole('tab', { name: 'Local files' }).click()
  await expect(library.getByRole('list', { name: 'Local files' }).getByRole('listitem')).toHaveCount(3)
})

test('Identify new songs automatically is kept on the server, and its matches wait for review in any browser', async ({ page }) => {
  const lookup = await startLookupServer({
    papercut: [{ trackId: 4, trackName: 'Papercut', artistName: 'LINKIN PARK', collectionName: 'Hybrid Theory', trackNumber: 1, releaseDate: '2000-10-24T08:00:00Z', trackTimeMillis: 4000 }]
  })
  try {
    await server.stop()
    server = await startServer(dir, undefined, { ENCORE_LOOKUP_URL: lookup.url, ENCORE_LOOKUP_GAP_MS: '0' })
    await setUp(page)
    const main = page.getByRole('navigation', { name: 'Main' })
    await main.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('region', { name: 'Settings' })
    const toggle = settings.getByRole('switch', { name: 'Identify new songs automatically' })
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(settings).toContainText('even with no browser open')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')

    // A new browser sees the server's setting, not one of its own.
    const other = await page.context().browser()!.newContext()
    const otherPage = await other.newPage()
    await otherPage.goto(server.url)
    await otherPage.getByLabel('Password').fill(PASSWORD)
    await otherPage.getByRole('button', { name: 'Sign in' }).click()
    await otherPage.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
    await expect(otherPage.getByRole('switch', { name: 'Identify new songs automatically' })).toHaveAttribute('aria-checked', 'true')
    // Changing it in one browser changes it in the other, without reloading.
    await toggle.click()
    await expect(otherPage.getByRole('switch', { name: 'Identify new songs automatically' })).toHaveAttribute('aria-checked', 'false')
    await toggle.click()
    await expect(otherPage.getByRole('switch', { name: 'Identify new songs automatically' })).toHaveAttribute('aria-checked', 'true')

    // The server finds a match while both pages are open, and it reaches them without asking.
    writeFileSync(join(dir, 'music', 'papercut.mp3'), makeMp3(4, { title: 'Papercut', artist: 'Linkin Park' }))
    await otherPage.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Library' }).click()
    const otherLibrary = otherPage.getByRole('region', { name: 'Library' })
    await otherLibrary.getByRole('tab', { name: 'Local files' }).click()
    await expect(otherLibrary.getByRole('region', { name: 'Identify songs' })).toContainText('1 match is ready to review', { timeout: 15_000 })
    await other.close()

    await busyOnce(page, Channels.getTracks)
    await busyOnce(page, Channels.listPlaylists)
    await busyOnce(page, Channels.identifySaved)
    await busyOnce(page, Channels.findMissing)
    // A page opened later still has it, and picking it saves the album.
    await page.reload()
    const library = page.getByRole('region', { name: 'Library' })
    await library.getByRole('tab', { name: 'Local files' }).click()
    const banner = library.getByRole('region', { name: 'Identify songs' })
    await expect(banner).toContainText('1 match is ready to review')
    await banner.getByRole('button', { name: 'Review match' }).click()
    await busyOnce(page, Channels.identifyApply)
    const apply = library.getByRole('button', { name: 'Use this match' })
    await apply.click()
    await expect(page.getByRole('status').filter({ hasText: "Couldn't confirm that match" })).toBeVisible()
    await expect(apply).toBeEnabled()
    await page.screenshot({ path: 'test-results/lookup-retry.png' })
    await apply.click()

    await busyOnce(page, Channels.saveToFiles)
    const save = library.getByRole('button', { name: 'Save to the files too' })
    await save.click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Save to file' }).click()
    await expect(page.getByRole('status').filter({ hasText: "Couldn't confirm the tag save" })).toBeVisible()
    await expect(save).toBeEnabled()
    await library.getByRole('button', { name: 'Back to Local files' }).click()
    await expect(library.getByRole('list', { name: 'Local files' }).getByRole('listitem').filter({ hasText: 'Papercut' })).toContainText('Hybrid Theory')
    await page.reload()
    await library.getByRole('tab', { name: 'Local files' }).click()
    await expect(library.getByRole('region', { name: 'Identify songs' })).not.toContainText('ready to review')
  } finally {
    await lookup.close()
  }
})

test('the server connects to AcoustID from Settings, and stays connected until disconnected', async ({ page }) => {
  const lookup = await startLookupServer({})
  try {
    await server.stop()
    server = await startServer(dir, undefined, { ENCORE_ACOUSTID_URL: lookup.acoustidUrl, ENCORE_ACOUSTID_APP_KEY: 'test-app' })
    await setUp(page)
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
    const music = page.getByRole('region', { name: 'Music' })
    await busyOnce(page, Channels.connectSound)
    await music.getByRole('button', { name: 'Connect to AcoustID' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Server busy' })).toBeVisible()
    await music.getByRole('button', { name: 'Connect to AcoustID' }).click()
    await expect(music.getByRole('link', { name: 'Open acoustid.org' })).toHaveAttribute('href', 'https://acoustid.org/link?code=CODE-1')
    // acoustid.org's sign-in doesn't lead on to the approval page, so the note says to open it again afterward.
    await expect(music.getByText('come back here afterward and open it again')).toBeVisible()
    await music.screenshot({ path: 'test-results/web-sound-waiting.png' })
    expect(lookup.links[0].device).toBe('Encore Server')
    lookup.links[0].state = 'approved'
    // Settings polls every three seconds. Allow a second poll if the first overlaps approval.
    await expect(music.getByText('Connected')).toBeVisible({ timeout: 10_000 })

    await busyOnce(page, Channels.soundConnection)
    // The server keeps it, so a reload, or any other browser, shows it connected.
    await page.reload()
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
    await expect(music.getByText('Connected')).toBeVisible()
    await music.getByRole('button', { name: 'Disconnect' }).click()
    await expect(music.getByRole('button', { name: 'Connect to AcoustID' })).toBeVisible()
    await page.reload()
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
    await expect(music.getByRole('button', { name: 'Connect to AcoustID' })).toBeVisible()
  } finally {
    await lookup.close()
  }
})

test('a second device setting up a server someone just set up is sent to sign in', async ({ page, request }) => {
  await page.goto(server.url)
  await expect(page.getByRole('heading', { name: 'Welcome to Encore Server' })).toBeVisible()
  await page.getByLabel('Setup token').fill(server.setupToken)
  // Another device finishes setting up first.
  expect((await request.post(`${server.url}/api/setup`, { data: { password: PASSWORD, setupToken: server.setupToken } })).ok()).toBe(true)
  await page.getByLabel('New password').fill(PASSWORD)
  await page.getByLabel('Type it again').fill(PASSWORD)
  await page.getByRole('button', { name: 'Set password' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in to Encore' })).toBeVisible()
  await expect(page.getByLabel('Setup token')).toHaveCount(0)
  await expect(page.getByLabel('Password')).toHaveValue('')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the layout fits the screen, a tap plays a song, and the ⋯ button opens its menu', async ({ page }) => {
    await setUp(page)
    // Nothing sticks out sideways, and the big album steps aside for the view.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await expect(page.getByRole('region', { name: 'Now playing' })).toBeHidden()

    const library = page.getByRole('region', { name: 'Library' })
    await library.getByRole('tab', { name: 'Local files' }).tap()
    const numb = library.getByRole('list', { name: 'Local files' }).getByRole('listitem').filter({ hasText: 'Numb' })
    await numb.getByText('Numb', { exact: true }).tap()
    const dock = page.getByRole('region', { name: 'Player' })
    await expect(dock.getByRole('button', { name: 'Pause' })).toBeVisible()
    await expect(dock.getByRole('button', { name: 'Next song' })).toBeVisible()
    // The dock keeps to the song, play, and next. The rest wait in Now Playing.
    await expect(dock.getByRole('button', { name: 'Shuffle' })).toBeHidden()
    await expect(dock.getByRole('button', { name: 'Mute' })).toBeHidden()

    // With no right-click, the ⋯ button is always there. Tapping another song to close the menu only closes it.
    const faint = library.getByRole('list', { name: 'Local files' }).getByRole('listitem').filter({ hasText: 'Faint' })
    await numb.getByRole('button', { name: 'More options for Numb' }).tap()
    await faint.getByText('Faint', { exact: true }).tap()
    await expect(page.getByRole('menu')).toHaveCount(0)
    // A song that wrongly started would take a moment to show in the dock, so this waits before checking.
    await page.waitForTimeout(500)
    expect(await dock.getByRole('button', { name: 'Open Now Playing' }).textContent()).toContain('Numb')
    await numb.getByRole('button', { name: 'More options for Numb' }).tap()
    await page.getByRole('menuitem', { name: 'Play next' }).tap()
    await expect(page.getByText('Numb plays next')).toBeVisible()

    await dock.getByRole('button', { name: 'Open Now Playing' }).tap()
    await expect(page.getByRole('region', { name: 'Now Playing' })).toBeVisible()
    await expect(dock.getByRole('button', { name: 'Shuffle' })).toBeVisible()
    await expect(dock.getByRole('button', { name: 'Equalizer' })).toBeVisible()
    // The volume the dock had no room for is here.
    const nowPlaying = page.getByRole('region', { name: 'Now Playing' })
    await nowPlaying.getByRole('button', { name: 'Mute' }).tap()
    await expect(dock.getByRole('button', { name: 'Pause' })).toBeVisible()
    await expect(nowPlaying.getByRole('button', { name: 'Unmute' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.screenshot({ path: 'test-results/web-phone-now-playing.png' })
  })
})

test('a saved queue and stale requests skip a song removed on another device', async ({ page, request }) => {
  await setUp(page)
  const call = async (channel: string, ...args: unknown[]) => {
    const response = await request.post(`${server.url}/api/call/${channel}`, { data: { args } })
    expect(response.status()).toBe(200)
    return (await response.json()).result
  }
  expect((await request.post(`${server.url}/api/sign-in`, { data: { password: PASSWORD } })).status()).toBe(200)
  const [keep, gone] = (await call(Channels.getTracks) as Track[]).sort((a, b) => a.id - b.id)
  await page.getByRole('tab', { name: 'Local files' }).click()
  const songs = page.getByRole('list', { name: 'Local files' }).getByRole('listitem')
  await songs.filter({ hasText: keep.title }).dblclick()
  const dock = page.getByRole('region', { name: 'Player' })
  await dock.getByRole('button', { name: 'Pause' }).click()
  await songs.filter({ hasText: gone.title }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add to queue', exact: true }).click()
  await page.goto(`${server.url}/api/status`)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('encore.player')!).session.queuedIds)).toEqual([gone.id])

  expect(await call(Channels.removeTracks, [gone.id])).toEqual([gone.id])
  writeFileSync(join(dir, 'music', 'new.mp3'), makeMp3(4, { title: 'New song' }))
  await call(Channels.scanMusicFolders)
  expect((await page.request.get(`${server.url}/media/track/${gone.id}`)).status()).toBe(404)
  const stale = await page.request.post(`${server.url}/api/call/${Channels.setLiked}`, { data: { args: [[gone.id], true] } })
  expect(await stale.json()).toMatchObject({ result: [] })
  expect(await call(Channels.getTracks)).toContainEqual(expect.objectContaining({ title: 'New song', likedAt: null }))

  await page.goto(server.url)
  await expect(dock).toContainText(keep.title)
  await dock.getByRole('button', { name: 'Open Now Playing' }).click()
  await expect(page.getByRole('complementary', { name: 'Up next' })).toContainText('Nothing up next')
})

test('a busy library offers a reload after two retries without losing the session', async ({ page }) => {
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await page.route(`**/api/call/${Channels.getTracks}`, (route) =>
    route.fulfill({ status: 429, json: { error: 'Server busy. Try again shortly.' } }), { times: 3 })
  await setUp(page)
  await page.getByRole('status').getByRole('button', { name: 'Reload' }).click()
  const library = page.getByRole('region', { name: 'Library' })
  await library.getByRole('tab', { name: 'Local files' }).click()
  await expect(library.getByRole('list', { name: 'Local files' }).getByRole('listitem')).toHaveCount(2)
  expect(errors).toEqual([])
})
