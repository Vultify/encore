/// <reference lib="dom" />
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import type { MiniEncoreApi } from '../src/shared/api'
import { makeMp3, makeWav } from './fixtures/audio'
import { makePng } from './fixtures/png'
import { importFolder, launchEncore, onWayland } from './launch'

let musicDir: string
let app: ElectronApplication
let page: Page
let dataDir: string

test.beforeAll(() => {
  musicDir = mkdtempSync(join(tmpdir(), 'encore-mini-'))
  writeFileSync(join(musicDir, 'Band - Song A.wav'), makeWav(8))
  writeFileSync(join(musicDir, 'Band - Song B.mp3'), makeMp3(6, { title: 'Song B', artist: 'Band', cover: makePng(40, 40, [200, 40, 60]) }))
})

test.afterAll(() => {
  rmSync(musicDir, { recursive: true, force: true })
})

test.beforeEach(async () => {
  ;({ app, page, dataDir } = await launchEncore())
  await importFolder(page, musicDir)
  await page.reload()
  await page.getByRole('tab', { name: 'Local files' }).click()
})

test.afterEach(async () => {
  await app.close()
})

const dock = (): Locator => page.getByRole('region', { name: 'Player' })

interface WindowInfo {
  title: string
  visible: boolean
  onTop: boolean
  focusable: boolean
  bounds: { x: number; y: number; width: number; height: number }
  workArea: { x: number; y: number; width: number; height: number }
}

// What each window is doing, from the main process.
const windows = (): Promise<WindowInfo[]> =>
  app.evaluate(({ BrowserWindow, screen }) =>
    BrowserWindow.getAllWindows().map((win) => ({
      title: win.getTitle(),
      visible: win.isVisible(),
      onTop: win.isAlwaysOnTop(),
      focusable: win.isFocusable(),
      bounds: win.getBounds(),
      workArea: screen.getDisplayMatching(win.getBounds()).workArea
    }))
  )

const windowNamed = async (title: string): Promise<WindowInfo | undefined> => (await windows()).find((win) => win.title === title)

// Pops out from the dock and returns the mini player's page.
async function popOut(): Promise<Page> {
  const opened = app.waitForEvent('window')
  await dock().getByRole('button', { name: 'Pop out to mini player' }).click()
  const mini = await opened
  await mini.waitForLoadState('domcontentloaded')
  return mini
}

test('popping out swaps the window for a floating pill at the bottom center of the screen, and clicking the song swaps back', async () => {
  await page.getByRole('listitem').filter({ hasText: 'Song B' }).dblclick()
  const mini = await popOut()
  const pill = mini.getByRole('region', { name: 'Mini player' })

  await expect(pill).toContainText('Song B')
  await expect(pill).toContainText('Band')
  await expect(pill.locator('img')).toHaveAttribute('src', /^encore-art:\/\/thumb\//)
  // A title that fits stays still.
  await expect(pill.locator('[data-scrolling]')).toHaveCount(0)
  await expect.poll(async () => (await windowNamed('Encore mini player'))?.visible).toBe(true)
  expect((await windowNamed('Encore'))?.visible).toBe(false)

  const info = (await windowNamed('Encore mini player'))!
  expect(info.onTop).toBe(true)
  expect(info.focusable).toBe(false)
  // Wayland desktops place windows themselves, so only elsewhere does the pill land where Encore puts it.
  if (!onWayland) {
    const center = info.bounds.x + info.bounds.width / 2
    expect(Math.abs(center - (info.workArea.x + info.workArea.width / 2))).toBeLessThanOrEqual(1)
    // The pill sits just above the taskbar; the window's see-through margin may reach past it.
    expect(info.bounds.y + info.bounds.height).toBeGreaterThan(info.workArea.y + info.workArea.height - 80)
  }

  await mini.waitForTimeout(400)
  await mini.screenshot({ path: 'test-results/mini-player.png' })

  // Clicking the song brings Encore back and puts the pill away.
  await mini.getByRole('button', { name: 'Open Encore' }).click()
  await expect.poll(async () => (await windowNamed('Encore'))?.visible).toBe(true)
  expect((await windowNamed('Encore mini player'))?.visible).toBe(false)
})

test('the pill controls the player in the main window', async () => {
  await page.getByRole('listitem').filter({ hasText: 'Song A' }).dblclick()
  const mini = await popOut()
  const pill = mini.getByRole('region', { name: 'Mini player' })
  await expect(pill).toContainText('Song A')

  await pill.getByRole('button', { name: 'Pause' }).click()
  await expect(dock().getByRole('button', { name: 'Play', exact: true })).toBeVisible()
  await expect(pill.getByRole('button', { name: 'Play', exact: true })).toBeVisible()

  await pill.getByRole('button', { name: 'Next song' }).click()
  await expect(dock()).toContainText('Song B')
  await expect(pill).toContainText('Song B')
  await expect(pill.getByRole('button', { name: 'Next song' })).toBeDisabled()

  await pill.getByRole('button', { name: 'Previous song' }).click()
  await expect(pill).toContainText('Song A')
})

test('the pill sets the volume, mutes, and shows the volume set in Encore', async () => {
  await dock().getByRole('button', { name: 'Mute' }).hover()
  await dock().getByLabel('Volume').fill('0.6')
  await page.getByRole('listitem').filter({ hasText: 'Song A' }).dblclick()
  const mini = await popOut()
  const pill = mini.getByRole('region', { name: 'Mini player' })
  const slider = pill.getByRole('slider', { name: 'Volume' })
  await expect(slider).toHaveValue('0.6')

  await slider.fill('0.3')
  await expect(dock().getByLabel('Volume')).toHaveValue('0.3')

  await pill.getByRole('button', { name: 'Mute' }).click()
  await expect(dock().getByRole('button', { name: 'Unmute' })).toBeVisible()
  await expect(slider).toHaveValue('0')
  await pill.getByRole('button', { name: 'Unmute' }).click()
  await expect(slider).toHaveValue('0.3')

  // The mouse wheel nudges it.
  await slider.hover()
  await mini.mouse.wheel(0, -100)
  await expect(slider).toHaveValue('0.35')
  await expect(dock().getByLabel('Volume')).toHaveValue('0.35')

  // A volume that makes no sense is ignored.
  await mini.evaluate(() => (window as unknown as { encore: MiniEncoreApi }).encore.mini.send({ volume: 7 }))
  await mini.waitForTimeout(300)
  await expect(dock().getByLabel('Volume')).toHaveValue('0.35')
})

test('the mini player can reach only its own controls, and the main window does not get them', async () => {
  const mini = await popOut()
  const reachable = await mini.evaluate(() =>
    Object.fromEntries(Object.entries((window as unknown as { encore: object }).encore).map(([group, calls]) => [group, Object.keys(calls).sort()]))
  )
  expect(reachable).toEqual({
    mini: ['current', 'onNowPlaying', 'openEncore', 'send', 'setInteractive'],
    library: ['accentColor'],
    preferences: ['get', 'onChange']
  })
  expect(await page.evaluate(() => 'mini' in (window as unknown as { encore: object }).encore)).toBe(false)
})

// Electron itself, for starting a second copy of Encore the way a desktop shortcut would.
const ELECTRON = require('electron') as unknown as string

// On Wayland a desktop shortcut runs Encore with --toggle-mini-player, which reaches the copy already open.
test('starting Encore again with --toggle-mini-player shows the mini player, and again hides it', async () => {
  const toggle = (): void => {
    // Electron-based terminals can pass their Node mode to the second app launch.
    const env: NodeJS.ProcessEnv = { ...process.env, ENCORE_DATA_DIR: dataDir }
    delete env.ELECTRON_RUN_AS_NODE
    execFileSync(ELECTRON, ['.', '--toggle-mini-player'], { env, timeout: 20_000 })
  }
  toggle()
  await expect.poll(async () => (await windowNamed('Encore mini player'))?.visible).toBe(true)
  toggle()
  await expect.poll(async () => (await windowNamed('Encore mini player'))?.visible).toBe(false)
  expect((await windowNamed('Encore'))?.visible).toBe(true)
})
