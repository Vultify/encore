/// <reference lib="dom" />
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import type { EncoreApi } from '../src/shared/api'
import { makeWav } from './fixtures/audio'
import { FEED, INSTALLER } from './fixtures/update-server'
import { importFolder, onWindows, TempDirs } from './launch'

// Installs the last release for real and lets it update itself to the build in dist, the way a person's copy would.
// It replaces the installed Encore and uses its real data folder, so it only runs on GitHub's throwaway machines.
// ENCORE_UPGRADE_FROM is the released installer or AppImage to start from.
const OLD_RELEASE = process.env.ENCORE_UPGRADE_FROM ? resolve(process.env.ENCORE_UPGRADE_FROM) : ''
test.skip(!process.env.GITHUB_ACTIONS || !OLD_RELEASE, 'Replaces the installed Encore, so it only runs on GitHub')

const { version: NEW_VERSION } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const STARTUP_SWITCH = onWindows ? 'Start with Windows' : 'Start when you sign in'
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const INSTALL_DIR = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'encore')

const temp = new TempDirs()
let feed: Server | undefined
let app: ElectronApplication | undefined

test.afterEach(async () => {
  await app?.close().catch(() => {})
  stopEncore()
  feed?.close()
  temp.removeAll()
})

function stopEncore(): void {
  try {
    if (onWindows) execFileSync('taskkill', ['/IM', 'Encore.exe', '/T', '/F'], { stdio: 'ignore' })
    else execFileSync('pkill', ['-x', 'encore'], { stdio: 'ignore' })
  } catch {
    // Nothing was running.
  }
}

// Serves the new build the way a release does: the feed electron-builder wrote, and the file it names.
async function serveNewBuild(): Promise<string> {
  const files = [FEED, INSTALLER]
  feed = createServer((request, response) => {
    const name = basename(new URL(request.url ?? '/', 'http://localhost').pathname)
    if (!files.includes(name)) return void response.writeHead(404).end()
    const path = join('dist', name)
    response.writeHead(200, { 'content-length': statSync(path).size })
    createReadStream(path).pipe(response)
  })
  await new Promise<void>((done) => feed?.listen(0, '127.0.0.1', done))
  const { port } = feed.address() as AddressInfo
  return `provider: generic\nurl: http://127.0.0.1:${port}/\nupdaterCacheDirName: encore-updater\n`
}

interface OldCopy {
  executablePath: string
  env: Record<string, string>
  // The app to open once it has updated.
  updated: string
}

// Sets up the released copy and points its own update settings at the new build. Everything else in it is as released.
function setUpOldCopy(updateConfig: string): OldCopy {
  if (onWindows) {
    execFileSync(OLD_RELEASE, ['/S'])
    writeFileSync(join(INSTALL_DIR, 'resources', 'app-update.yml'), updateConfig)
    const exe = join(INSTALL_DIR, 'Encore.exe')
    return { executablePath: exe, env: {}, updated: exe }
  }
  // An AppImage is read-only, so its contents run unpacked, told which AppImage file they came from.
  const folder = temp.make('encore-apps-')
  const appImage = join(folder, INSTALLER)
  copyFileSync(OLD_RELEASE, appImage)
  chmodSync(appImage, 0o755)
  execFileSync(appImage, ['--appimage-extract'], { cwd: folder, stdio: 'ignore' })
  const found = readdirSync(folder, { recursive: true, encoding: 'utf8' }).find((path) => path.endsWith(join('resources', 'app-update.yml')))
  if (!found) throw new Error('The released AppImage has no update settings')
  writeFileSync(join(folder, found), updateConfig)
  return { executablePath: join(folder, found, '..', '..', 'encore'), env: { APPIMAGE: appImage }, updated: appImage }
}

async function open(executablePath: string, env: Record<string, string> = {}, args: string[] = []): Promise<Page> {
  app = await electron.launch({ executablePath, args, env: { ...process.env, ...env } as Record<string, string> })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return page
}

async function openSettings(page: Page): Promise<Locator> {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Settings/ }).click()
  return page.getByRole('switch', { name: STARTUP_SWITCH })
}

// The command the system runs at sign-in, or null when Encore doesn't start then.
function startupCommand(): string | null {
  if (!onWindows) {
    const entry = join(homedir(), '.config', 'autostart', 'encore.desktop')
    return existsSync(entry) ? (/^Exec=(.*)$/m.exec(readFileSync(entry, 'utf8'))?.[1] ?? null) : null
  }
  try {
    const output = execFileSync('reg', ['query', RUN_KEY, '/v', 'com.vultify.encore'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return /REG_SZ\s+(.*\S)/.exec(output)?.[1] ?? null
  } catch {
    return null
  }
}

const library = (page: Page): Promise<unknown> =>
  page.evaluate(async () => {
    const { encore } = window as unknown as { encore: EncoreApi }
    const tracks = await encore.library.getTracks()
    const playlists = await encore.playlists.list()
    return {
      tracks: tracks.map(({ id, title, artist, likedAt }) => ({ id, title, artist, likedAt })),
      playlists: playlists.map(({ id, name, entries }) => ({ id, name, songs: entries.map((entry) => entry.trackId) }))
    }
  })

test('the last release updates itself to this build and keeps the library and starting at sign-in', async () => {
  test.setTimeout(300_000)
  const userData = onWindows ? join(process.env.APPDATA ?? '', 'encore') : join(homedir(), '.config', 'encore')
  // With Identify off, the songs made up here are never looked up.
  mkdirSync(userData, { recursive: true })
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ preferences: { identifyNewSongs: false } }))
  const music = temp.make('encore-upgrade-')
  for (const title of ['One', 'Two', 'Three']) writeFileSync(join(music, `Band - ${title}.wav`), makeWav(2))

  const old = setUpOldCopy(await serveNewBuild())
  let page = await open(old.executablePath, old.env)
  const oldVersion = await app?.evaluate(({ app }) => app.getVersion())
  expect(oldVersion).not.toBe(NEW_VERSION)
  // The folder seeded above has to be the one Encore really uses.
  expect(resolve((await app?.evaluate(({ app }) => app.getPath('userData'))) ?? '').toLowerCase()).toBe(resolve(userData).toLowerCase())

  await importFolder(page, music)
  await page.evaluate(async () => {
    const { encore } = window as unknown as { encore: EncoreApi }
    const ids = (await encore.library.getTracks()).map((track) => track.id)
    await encore.library.setLiked([ids[1]], true)
    await encore.playlists.create('Road trip', [ids[2], ids[0]])
  })
  const before = await library(page)

  const startup = await openSettings(page)
  await startup.click()
  await expect.poll(startupCommand).toContain('--hidden')
  const command = startupCommand()

  const card = page.getByRole('region', { name: 'Update' })
  await page.getByRole('region', { name: 'About' }).getByRole('button', { name: 'Check now' }).click()
  await expect(card.getByText(`Encore ${NEW_VERSION} is available`)).toBeVisible({ timeout: 30_000 })
  await card.getByRole('button', { name: 'Download' }).click()
  const restart = card.getByRole('button', { name: 'Restart to update' })
  await expect(restart).toBeVisible({ timeout: 120_000 })
  await restart.click()

  // The new version opens by itself once it's in.
  const logs = join(userData, 'logs')
  const log = (): string =>
    existsSync(logs) ? readdirSync(logs).map((file) => readFileSync(join(logs, file), 'utf8')).join('\n') : ''
  await expect.poll(log, { timeout: 120_000 }).toContain(`Encore ${NEW_VERSION} starting`)
  if (!onWindows) {
    const sha = (path: string): string => createHash('sha512').update(readFileSync(path)).digest('hex')
    expect(sha(old.updated)).toBe(sha(join('dist', INSTALLER)))
  }
  expect(startupCommand()).toBe(command)
  await new Promise((done) => setTimeout(done, 3000))
  stopEncore()
  await new Promise((done) => setTimeout(done, 2000))

  // Opened the way the system opens it at sign-in, it stays in the tray, with everything where it was.
  expect(command).toContain(old.updated)
  page = await open(old.updated, {}, ['--hidden'])
  expect(await app?.evaluate(({ app }) => app.getVersion())).toBe(NEW_VERSION)
  // A window that isn't meant to stay hidden shows once it has drawn, so it gets the time to.
  await expect.poll(async () => JSON.stringify(await library(page))).toBe(JSON.stringify(before))
  await page.waitForTimeout(2000)
  expect(await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((win) => win.isVisible()))).toBe(false)

  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show())
  const stillOn = await openSettings(page)
  await expect(stillOn).toBeChecked()
  await stillOn.click()
  await expect.poll(startupCommand).toBeNull()
  await stillOn.click()
  await expect.poll(startupCommand).toBe(command)
  await app?.close()

  // Uninstalling takes the sign-in entry with it. An AppImage has no uninstaller.
  if (!onWindows) return
  spawn(join(INSTALL_DIR, 'Uninstall Encore.exe'), ['/currentuser', '/S'], { stdio: 'ignore' })
  await expect.poll(startupCommand, { timeout: 60_000 }).toBeNull()
  await expect.poll(() => existsSync(old.updated), { timeout: 60_000 }).toBe(false)
})
