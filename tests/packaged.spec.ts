/// <reference lib="dom" />
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { makeWav } from './fixtures/audio'
import { importFolder, OFFLINE_ENV, TempDirs } from './launch'

// Checks the app as the installer or AppImage ships it. Runs only with `npm run test:packaged` on Windows or
// `npm run test:packaged:linux` on Linux, which build it first, so it never tests an old build.
const EXE = join('dist', 'win-unpacked', 'Encore.exe')
const LINUX_DIR = join('dist', 'linux-unpacked')
const APPIMAGE = resolve('dist', 'Encore-x86_64.AppImage')
const temp = new TempDirs()

const run = process.env.npm_lifecycle_event
test.skip(
  !(run === 'test:packaged' && existsSync(EXE)) && !(run === 'test:packaged:linux' && existsSync(APPIMAGE)),
  'Run npm run test:packaged, or npm run test:packaged:linux on Linux'
)
test.afterEach(() => temp.removeAll())

// Plays a short song, which shows the packaged app can read and play music.
async function playASong(page: Page): Promise<void> {
  const music = temp.make('encore-packaged-')
  writeFileSync(join(music, 'Band - Tone.wav'), makeWav(4))
  await importFolder(page, music)
  await page.reload()
  await page.getByRole('tab', { name: 'Local files' }).click()
  await page.getByRole('listitem').filter({ hasText: 'Tone' }).dblclick()
  await expect(page.getByRole('region', { name: 'Player' }).getByRole('button', { name: 'Pause' })).toBeVisible()
}

async function openSettings(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
}

// A copy of Encore with its own data, cache, and desktop folders, so it never touches the real ones.
// Pass the home and data folders of an earlier launch to open the same copy again.
async function launchPackaged(
  executablePath: string,
  env: Record<string, string> = {},
  home = temp.make('encore-home-'),
  dataDir = temp.make('encore-data-')
): Promise<{ app: ElectronApplication; page: Page; home: string; dataDir: string }> {
  const offlineFeed = join(temp.make('encore-feed-'), 'update-config.yml')
  writeFileSync(offlineFeed, 'provider: generic\nurl: http://127.0.0.1:9/\nupdaterCacheDirName: encore-updater-test\n')
  const app = await electron.launch({
    executablePath,
    env: {
      ...process.env,
      ...OFFLINE_ENV,
      ENCORE_UPDATE_CONFIG: offlineFeed,
      ENCORE_DATA_DIR: dataDir,
      XDG_CACHE_HOME: join(home, 'cache'),
      XDG_DATA_HOME: join(home, 'share'),
      XDG_CONFIG_HOME: join(home, 'config'),
      ...env
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page, home, dataDir }
}

test('the packaged app opens, plays a song, and offers Start with Windows and updates', async () => {
  test.skip(run !== 'test:packaged', 'Windows installer only')
  const music = temp.make('encore-packaged-')
  writeFileSync(join(music, 'Band - Tone.wav'), makeWav(4))

  // Installed copies look for new versions on Encore's GitHub Releases.
  const feed = readFileSync(join('dist', 'win-unpacked', 'resources', 'app-update.yml'), 'utf8')
  expect(feed).toMatch(/^provider: github$/m)
  expect(feed).toMatch(/^owner: Vultify$/m)
  expect(feed).toMatch(/^repo: encore$/m)

  // The test copy checks a feed that goes nowhere instead, so it never reaches GitHub.
  const offlineFeed = join(temp.make('encore-feed-'), 'update-config.yml')
  writeFileSync(offlineFeed, 'provider: generic\nurl: http://127.0.0.1:9/\nupdaterCacheDirName: encore-updater-test\n')
  const app = await electron.launch({
    executablePath: EXE,
    env: {
      ...process.env,
      ...OFFLINE_ENV,
      ENCORE_UPDATE_CONFIG: offlineFeed,
      LOCALAPPDATA: temp.make('encore-cache-'),
      ENCORE_DATA_DIR: temp.make('encore-data-')
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)

    // fpcalc has to sit outside the app archive, where Windows can run it.
    const fpcalc = join('dist', 'win-unpacked', 'resources', 'app.asar.unpacked', 'resources', 'bin', 'win', 'fpcalc.exe')
    expect(existsSync(fpcalc)).toBe(true)

    await importFolder(page, music)
    await page.reload()
    await page.getByRole('tab', { name: 'Local files' }).click()
    await page.getByRole('listitem').filter({ hasText: 'Tone' }).dblclick()
    await expect(page.getByRole('region', { name: 'Player' }).getByRole('button', { name: 'Pause' })).toBeVisible()

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
    await expect(page.getByRole('switch', { name: 'Start with Windows' })).toBeEnabled()
    await expect(page.getByRole('region', { name: 'About' }).getByRole('button', { name: 'Check now' })).toBeEnabled()
  } finally {
    await app.close()
  }
})

test('the AppImage adds itself to the app launcher, starts at sign-in, and updates itself', async () => {
  test.skip(run !== 'test:packaged:linux', 'Linux AppImage only')
  // Installed copies look for new versions on Encore's GitHub Releases, from latest-linux.yml.
  expect(readFileSync(join('dist', 'latest-linux.yml'), 'utf8')).toMatch(/^path: Encore-x86_64\.AppImage$/m)

  const { app, page, home } = await launchPackaged(APPIMAGE)
  try {
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
    await playASong(page)

    // The launcher entry and icon point at the AppImage, wherever it is.
    const entry = readFileSync(join(home, 'share', 'applications', 'encore.desktop'), 'utf8')
    expect(entry).toContain(`Exec=${APPIMAGE}\n`)
    expect(entry).toContain(`TryExec=${APPIMAGE}\n`)
    expect(entry).toContain('StartupWMClass=encore')
    expect(existsSync(join(home, 'share', 'icons', 'hicolor', '256x256', 'apps', 'encore.png'))).toBe(true)

    await openSettings(page)
    const signIn = page.getByRole('switch', { name: 'Start when you sign in' })
    const autostart = join(home, 'config', 'autostart', 'encore.desktop')
    await expect(signIn).toBeEnabled()
    await signIn.click()
    await expect.poll(() => existsSync(autostart)).toBe(true)
    expect(readFileSync(autostart, 'utf8')).toContain(`Exec=${APPIMAGE} --hidden\n`)
    await signIn.click()
    await expect.poll(() => existsSync(autostart)).toBe(false)

    await expect(page.getByRole('region', { name: 'About' }).getByRole('button', { name: 'Check now' })).toBeEnabled()
  } finally {
    await app.close()
  }
})

test('a Linux copy installed by a package leaves updates to the package manager', async () => {
  test.skip(run !== 'test:packaged:linux', 'Linux only')
  // fpcalc sits outside the app archive, where it can be run.
  const fpcalc = join(LINUX_DIR, 'resources', 'app.asar.unpacked', 'resources', 'bin', 'linux', 'fpcalc')
  accessSync(fpcalc, constants.X_OK)
  expect(existsSync(join(LINUX_DIR, 'resources', 'app.asar.unpacked', 'resources', 'bin', 'win'))).toBe(false)

  const { app, page, home } = await launchPackaged(join(LINUX_DIR, 'encore'), { APPIMAGE: '' })
  try {
    await playASong(page)
    await openSettings(page)
    const about = page.getByRole('region', { name: 'About' })
    await expect(about.getByText('Encore updates through the package manager that installed it.')).toBeVisible()
    await expect(about.getByRole('button', { name: 'Check now' })).toBeDisabled()
    await expect(page.getByRole('switch', { name: 'Check for updates automatically' })).toHaveCount(0)
    // A package brings its own launcher entry.
    expect(existsSync(join(home, 'share', 'applications', 'encore.desktop'))).toBe(false)
  } finally {
    await app.close()
  }
})

test('the launcher entry works from a folder with a space, and a sign-in entry removed outside Encore stays removed', async () => {
  test.skip(run !== 'test:packaged:linux', 'Linux AppImage only')
  const appImage = join(temp.make('encore-apps-'), 'My Apps', 'Encore-x86_64.AppImage')
  mkdirSync(dirname(appImage))
  copyFileSync(APPIMAGE, appImage)
  chmodSync(appImage, 0o755)

  let { app, page, home, dataDir } = await launchPackaged(appImage)
  const autostart = join(home, 'config', 'autostart', 'encore.desktop')
  try {
    // Exec is a command line, so the path is quoted. TryExec is a plain path, so it isn't.
    const entry = readFileSync(join(home, 'share', 'applications', 'encore.desktop'), 'utf8')
    expect(entry).toContain(`Exec="${appImage}"\n`)
    expect(entry).toContain(`TryExec=${appImage}\n`)

    await openSettings(page)
    await page.getByRole('switch', { name: 'Start when you sign in' }).click()
    await expect.poll(() => existsSync(autostart)).toBe(true)
  } finally {
    await app.close()
  }

  // Removed with the desktop's own startup settings, it doesn't come back when Encore opens again.
  rmSync(autostart)
  ;({ app, page } = await launchPackaged(appImage, {}, home, dataDir))
  try {
    await page.waitForTimeout(1500)
    expect(existsSync(autostart)).toBe(false)
  } finally {
    await app.close()
  }
})
