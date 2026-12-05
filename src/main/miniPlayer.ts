import { join } from 'node:path'
import { BrowserWindow, globalShortcut, ipcMain, screen, type WebContents } from 'electron'
import { Channels, type NowPlaying } from '../shared/api'
import { isWayland, launchCommand, shellCommand } from './platform'

// Starting Encore with this shows or hides the mini player, or opens Encore in the tray with the mini player if it
// wasn't running. On Wayland that's how a shortcut reaches Encore: the desktop runs this command for the key.
export const MINI_PLAYER_FLAG = '--toggle-mini-player'

// Null where Encore can claim its shortcut itself.
export const miniPlayerCommand = (): string | null => (isWayland() ? shellCommand(launchCommand(MINI_PLAYER_FLAG)) : null)

const PILL = { width: 500, height: 78 }
// Room around the pill for its glow and shadow, which the window's edge would otherwise cut off.
const MARGIN = 48
const SIZE = { width: PILL.width + MARGIN * 2, height: PILL.height + MARGIN * 2 }
// How far the pill floats above the taskbar.
const LIFT = 20

let win: BrowserWindow | null = null
let changed = (): void => {}
// The shortcut Encore holds right now, or null if another app already had the one picked. It's let go for a
// moment while a new one is being recorded.
let claimed: string | null = null
let paused = false
// True while a new mini player window loads, before it can show. A toggle then hides it instead of showing it twice.
let pendingShow = false

export const miniPlayerContents = (): WebContents | null => (win && !win.isDestroyed() ? win.webContents : null)

export const isMiniPlayerOpen = (): boolean => Boolean(win && !win.isDestroyed() && win.isVisible())

// A see-through, always-on-top window just big enough for the pill. It never takes focus, so pressing its
// buttons doesn't pull you out of the app you're working in.
function createWindow(): BrowserWindow {
  const created = new BrowserWindow({
    ...SIZE,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    title: 'Encore mini player',
    webPreferences: {
      preload: join(__dirname, '../preload/mini.js'),
      sandbox: true,
      contextIsolation: true
    }
  })
  created.setIgnoreMouseEvents(true, { forward: true })
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  created.webContents.on('will-navigate', (event) => event.preventDefault())
  created.on('closed', () => {
    win = null
    changed()
  })

  if (process.env.ELECTRON_RENDERER_URL) created.loadURL(`${process.env.ELECTRON_RENDERER_URL}/mini.html`)
  else created.loadFile(join(__dirname, '../renderer/mini.html'))
  return created
}

// Bottom center of the screen the pointer is on, just above the taskbar. Wayland desktops place windows
// themselves and ignore this; Hyprland floats the pill in the middle of the screen.
function place(target: BrowserWindow): void {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  target.setBounds({
    ...SIZE,
    x: Math.round(area.x + (area.width - SIZE.width) / 2),
    y: area.y + area.height - LIFT - PILL.height - MARGIN
  })
}

export function showMiniPlayer(): void {
  if (isMiniPlayerOpen() || pendingShow) return
  if (!win) {
    win = createWindow()
    const created = win
    place(created)
    pendingShow = true
    created.once('ready-to-show', () => {
      if (!pendingShow) return
      pendingShow = false
      created.showInactive()
      changed()
    })
    return
  }
  place(win)
  win.showInactive()
  changed()
}

export function hideMiniPlayer(): void {
  pendingShow = false
  if (!isMiniPlayerOpen()) return
  // The pointer may be on the pill as it goes, so clicks start out passing through again next time it shows.
  win!.setIgnoreMouseEvents(true, { forward: true })
  win!.hide()
  changed()
}

export function toggleMiniPlayer(): void {
  if (isMiniPlayerOpen() || pendingShow) hideMiniPlayer()
  else showMiniPlayer()
}

export function sendToMiniPlayer(now: NowPlaying | null): void {
  miniPlayerContents()?.send(Channels.nowPlayingChanged, now)
}

// Swaps the global shortcut for a new one. If another app already uses the new one, the old one stays and this
// returns false.
export function setMiniPlayerShortcut(accelerator: string): boolean {
  // Electron would claim it and say it worked, but on Wayland the keys never arrive.
  if (isWayland()) return false
  if (accelerator === claimed && !paused) return true
  if (!globalShortcut.register(accelerator, toggleMiniPlayer)) return false
  if (claimed && !paused && claimed !== accelerator) globalShortcut.unregister(claimed)
  claimed = accelerator
  paused = false
  return true
}

// While a new shortcut is recorded, the current one is let go so pressing its keys reaches the recorder too.
export function pauseMiniPlayerShortcut(pause: boolean): void {
  if (!claimed || pause === paused) return
  paused = pause
  if (pause) globalShortcut.unregister(claimed)
  else if (!globalShortcut.register(claimed, toggleMiniPlayer)) claimed = null
}

export function releaseMiniPlayerShortcut(): void {
  if (claimed && !paused) globalShortcut.unregister(claimed)
  claimed = null
  paused = false
}

interface MiniPlayerOptions {
  getMainWindow: () => BrowserWindow | null
  openEncore: () => void
  shortcut: string
  // Called whenever the mini player opens or closes, so the tray menu can show it.
  onChange: () => void
}

export function registerMiniPlayer({ getMainWindow, openEncore, shortcut, onChange }: MiniPlayerOptions): void {
  changed = onChange

  ipcMain.on(Channels.popOut, (event) => {
    const main = getMainWindow()
    if (event.sender !== main?.webContents) return
    showMiniPlayer()
    main.hide()
  })
  ipcMain.on(Channels.openEncore, (event) => {
    if (event.sender !== miniPlayerContents()) return
    hideMiniPlayer()
    openEncore()
  })
  ipcMain.on(Channels.miniInteractive, (event, interactive: unknown) => {
    if (event.sender !== miniPlayerContents() || typeof interactive !== 'boolean') return
    win!.setIgnoreMouseEvents(!interactive, { forward: true })
  })

  // Another app may already own the shortcut. The tray and the dock button still open the mini player then.
  if (isWayland()) return
  if (!setMiniPlayerShortcut(shortcut)) console.warn(`Couldn't claim ${shortcut} for the mini player; another app is using it.`)
}
