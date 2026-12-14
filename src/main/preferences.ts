import { app, BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { Channels, isAccentChoice, isMixSize, isMotionChoice, type PreferenceChanges, type Preferences } from '../shared/api'
import { isAllowedShortcut } from '../shared/shortcut'
import { miniPlayerCommand, pauseMiniPlayerShortcut, setMiniPlayerShortcut } from './miniPlayer'
import { preferences, savePreferences } from './settings'
import { locationKey } from '../core/library/paths'
import { refreshStartAtSignIn as refreshSignInEntry, setStartAtSignIn } from './linuxDesktop'
import { isLinux, isWindows } from './platform'
import { log } from './log'

// How long the preferences wait for the server's setting before going on without it.
const SERVER_WAIT_MS = 3000

// Passed when Encore starts at sign-in, so Encore opens quietly in the tray.
export const STARTED_HIDDEN_FLAG = '--hidden'

const sameFolder = (a: string, b: string): boolean => locationKey(a) === locationKey(b)

// Starting at sign-in is only set up in the installed app, so trying Encore out while developing it never
// leaves a startup entry behind.
const canStartAtSignIn = (): boolean => app.isPackaged && (isWindows || isLinux)

function applyStartAtSignIn(on: boolean): void {
  if (!canStartAtSignIn()) return
  if (isWindows) {
    app.setLoginItemSettings({ openAtLogin: on, args: [STARTED_HIDDEN_FLAG] })
    return
  }
  try {
    setStartAtSignIn(on, STARTED_HIDDEN_FLAG)
  } catch (error) {
    log.error('Could not change starting at sign-in', error)
  }
}

// An AppImage can be moved, so its sign-in entry is pointed at wherever it is now each time Encore opens.
export function refreshStartAtSignIn(): void {
  if (!isLinux || !canStartAtSignIn() || !preferences().startWithWindows) return
  try {
    refreshSignInEntry(STARTED_HIDDEN_FLAG)
  } catch (error) {
    log.error('Could not update starting at sign-in', error)
  }
}

// On an Encore Server's library, Identify new songs automatically is the server's own setting, since the server does
// the identifying, even with Encore closed.
export interface ServerSetting {
  get: () => Promise<boolean>
  set: (on: boolean) => Promise<void>
  // Called when it's changed from somewhere else, like the web app.
  onChange: (listener: (on: boolean) => void) => void
}

interface PreferenceOptions {
  getMainWindow: () => BrowserWindow | null
  // Called after every change, so the rest of the app can follow it.
  onChange: (preferences: Preferences) => void
  server: ServerSetting | null
}

export function registerPreferenceHandlers({ getMainWindow, onChange, server }: PreferenceOptions): void {
  const fromMainWindow = (sender: WebContents): boolean => sender === getMainWindow()?.webContents

  // The server's setting as last heard, kept when the server can't be asked so a dropped request doesn't flip it.
  let serverIdentify = false
  const withServer = (local: Preferences): Preferences => (server ? { ...local, identifyNewSongs: serverIdentify } : local)
  // The look and the rest are this computer's, so a slow server never holds them up: after a moment, the server's
  // setting as last heard is used.
  const current = async (): Promise<Preferences> => {
    if (server) {
      const late = new Promise<boolean>((done) => setTimeout(() => done(serverIdentify), SERVER_WAIT_MS))
      serverIdentify = await Promise.race([server.get().catch(() => serverIdentify), late])
    }
    return withServer(preferences())
  }

  const announce = (next: Preferences): void => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(Channels.preferencesChanged, next)
    onChange(next)
  }

  const change = (next: Preferences): Preferences => {
    savePreferences(next)
    const shown = withServer(next)
    announce(shown)
    return shown
  }

  server?.onChange((on) => {
    serverIdentify = on
    announce(withServer(preferences()))
  })

  ipcMain.handle(Channels.getPreferences, current)
  ipcMain.handle(Channels.canStartAtSignIn, () => canStartAtSignIn())
  ipcMain.handle(Channels.miniPlayerCommand, () => miniPlayerCommand())

  ipcMain.handle(Channels.updatePreferences, async (event, value: unknown) => {
    if (!fromMainWindow(event.sender) || !value || typeof value !== 'object') return current()
    const changes = value as PreferenceChanges
    const next = preferences()
    if (isAccentChoice(changes.accent)) next.accent = changes.accent
    if (isMotionChoice(changes.motion)) next.motion = changes.motion
    if (typeof changes.identifyNewSongs === 'boolean') {
      // If the server can't be told, the switch goes back to what the server has.
      if (server) serverIdentify = await server.set(changes.identifyNewSongs).then(() => server.get()).catch(() => serverIdentify)
      else next.identifyNewSongs = changes.identifyNewSongs
    }
    if (typeof changes.checkForUpdates === 'boolean') next.checkForUpdates = changes.checkForUpdates
    if (isMixSize(changes.topMixSize)) next.topMixSize = changes.topMixSize
    if (typeof changes.startWithWindows === 'boolean') {
      next.startWithWindows = changes.startWithWindows
      applyStartAtSignIn(next.startWithWindows)
    }
    return change(next)
  })

  ipcMain.handle(Channels.setMiniPlayerShortcut, (event, accelerator: unknown) => {
    if (!fromMainWindow(event.sender) || typeof accelerator !== 'string' || !isAllowedShortcut(accelerator)) return false
    if (!setMiniPlayerShortcut(accelerator)) return false
    change({ ...preferences(), miniPlayerShortcut: accelerator })
    return true
  })

  ipcMain.on(Channels.pauseMiniPlayerShortcut, (event, pause: unknown) => {
    if (fromMainWindow(event.sender) && typeof pause === 'boolean') pauseMiniPlayerShortcut(pause)
  })

  ipcMain.handle(Channels.addMusicFolder, async (event) => {
    const win = getMainWindow()
    if (!win || !fromMainWindow(event.sender)) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: 'Pick a music folder', properties: ['openDirectory'] })
    const folder = filePaths[0]
    if (canceled || !folder) return null
    const current = preferences()
    if (!current.musicFolders.some((saved) => sameFolder(saved, folder))) {
      change({ ...current, musicFolders: [...current.musicFolders, folder] })
    }
    return folder
  })

  ipcMain.handle(Channels.removeMusicFolder, (event, folder: unknown) => {
    if (!fromMainWindow(event.sender) || typeof folder !== 'string') return
    const current = preferences()
    change({ ...current, musicFolders: current.musicFolders.filter((saved) => !sameFolder(saved, folder)) })
  })
}
