import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { Channels, type PlayerCommand } from '../shared/api'
import { createMainWindow, registerWindowControls, revealWindow } from './window'
import { createTray, type EncoreTray } from './tray'
import type { TrayState } from './trayMenu'
import {
  isMiniPlayerOpen,
  miniPlayerContents,
  registerMiniPlayer,
  releaseMiniPlayerShortcut,
  MINI_PLAYER_FLAG,
  sendToMiniPlayer,
  showMiniPlayer,
  toggleMiniPlayer
} from './miniPlayer'
import { nowPlaying, onNowPlaying, registerRemote, sendCommand } from './remote'
import { flushSettings, loadSettings, preferences, registerSettingsHandlers, savedServer } from './settings'
import { refreshStartAtSignIn, registerPreferenceHandlers, STARTED_HIDDEN_FLAG, type ServerSetting } from './preferences'
import { registerServerHandlers, type ServerClient } from './server'
import { registerCoreHandlers } from './library'
import { startCore } from './coreHost'
import { handleProtocols, registerSchemes } from './protocols'
import { closeActiveLibrary, currentServer, setAsideLibraryName, startLibrary, watchMusicFolders } from './activeLibrary'
import { log, logFolder, registerLogHandlers } from './log'
import { registerUpdates, type Updates } from './updates'
import { addToLauncher } from './linuxDesktop'
import { isLinux, isWayland, useSystemKeyring } from './platform'

let mainWindow: BrowserWindow | null = null
let tray: EncoreTray | null = null
let updates: Updates | null = null
let quitting = false

// Tests point Encore at a throwaway data folder so they never touch the real library.
if (process.env.ENCORE_DATA_DIR) app.setPath('userData', process.env.ENCORE_DATA_DIR)
// The log lives in Encore's own folder, next to the library.
app.setAppLogsPath()
useSystemKeyring()

registerSchemes()

const trayState = (): TrayState => ({
  now: nowPlaying(),
  miniPlayerOpen: isMiniPlayerOpen(),
  // On Wayland the shortcut belongs to the desktop's own settings, so the menu doesn't claim one.
  shortcut: isWayland() ? null : preferences().miniPlayerShortcut,
  update: updates?.status() ?? { state: 'off' }
})
const refreshTray = (): void => tray?.update(trayState())

// Identify new songs automatically, kept on the server.
const serverSetting = (client: ServerClient): ServerSetting => ({
  get: async () => (await client.call(Channels.serverIdentifyNewSongs, [])) === true,
  set: async (on) => void (await client.call(Channels.setServerIdentifyNewSongs, [on]))
})

// Encore never stays running without a window, since launching it again would then do nothing at all.
function failToStart(message: string): void {
  dialog.showErrorBox("Encore couldn't start", `${message}\n\nDetails are in the log in ${logFolder()}`)
  app.exit(1)
}

// Only one Encore runs at a time. Launching it again brings the open one forward.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.setAppUserModelId('com.vultify.encore')

  // Launching it again with the mini player flag, like from a desktop shortcut, toggles the mini player instead.
  app.on('second-instance', (_event, argv) => {
    if (argv.includes(MINI_PLAYER_FLAG)) toggleMiniPlayer()
    else revealWindow(mainWindow)
  })
  app.on('before-quit', () => {
    quitting = true
  })
  app.on('will-quit', () => {
    releaseMiniPlayerShortcut()
    flushSettings()
    closeActiveLibrary()
  })

  app.on('child-process-gone', (_event, details) => log.error('A helper process stopped', details))

  app.whenReady().then(() => {
    log.info(`Encore ${app.getVersion()} starting`)
    loadSettings()
    startCore()
    let serverIdentifyChanged: (on: boolean) => void = () => {}
    // On a server's library, this computer's library stays closed and untouched until Encore goes back to it.
    const opened = startLibrary(savedServer(), {
      getMainWindow: () => mainWindow,
      onServerEvent: (channel, payload) => {
        if (channel !== Channels.serverIdentifyNewSongs) return false
        serverIdentifyChanged(payload === true)
        return true
      }
    })
    if (!opened) {
      const setAside = setAsideLibraryName()
      failToStart(
        setAside
          ? `Your library file was damaged and has been kept as ${setAside} in Encore's folder, but a new library couldn't be started. Your music files are fine.`
          : "Your library couldn't be opened. Your music files are fine, and the library file was left as it is."
      )
      return
    }
    ipcMain.handle(Channels.setAsideLibrary, () => setAsideLibraryName())
    registerLogHandlers(() => mainWindow)
    handleProtocols(currentServer)
    registerWindowControls(() => mainWindow)
    registerSettingsHandlers(() => currentServer() !== null)
    registerServerHandlers(() => mainWindow)
    registerRemote(() => mainWindow, miniPlayerContents)
    registerMiniPlayer({
      getMainWindow: () => mainWindow,
      openEncore: () => revealWindow(mainWindow),
      shortcut: preferences().miniPlayerShortcut,
      onChange: refreshTray
    })
    const preferenceHandlers = registerPreferenceHandlers({
      getMainWindow: () => mainWindow,
      onChange: (next) => {
        watchMusicFolders(next.musicFolders)
        updates?.setAutomatic(next.checkForUpdates)
        refreshTray()
      },
      server: () => {
        const client = currentServer()
        return client && serverSetting(client)
      }
    })
    serverIdentifyChanged = preferenceHandlers.serverIdentifyChanged
    updates = registerUpdates({ getMainWindow: () => mainWindow, onChange: refreshTray })
    updates.setAutomatic(preferences().checkForUpdates)
    registerCoreHandlers((sender) => sender === mainWindow?.webContents)
    const miniPlayerOnly = process.argv.includes(MINI_PLAYER_FLAG)
    mainWindow = createMainWindow(() => quitting, miniPlayerOnly || process.argv.includes(STARTED_HIDDEN_FLAG))
    if (miniPlayerOnly) showMiniPlayer()
    mainWindow.webContents.on('render-process-gone', (_event, details) => log.error('The window stopped', details))

    const command = (name: PlayerCommand) => () => sendCommand(mainWindow, name)
    tray = createTray({
      show: () => revealWindow(mainWindow),
      toggleMiniPlayer,
      toggle: command('toggle'),
      next: command('next'),
      previous: command('previous'),
      showUpdate: () => {
        revealWindow(mainWindow)
        mainWindow?.webContents.send(Channels.showUpdate)
      },
      installUpdate: () => updates?.install(),
      quit: () => app.quit()
    }, trayState())
    onNowPlaying((now) => {
      refreshTray()
      sendToMiniPlayer(now)
    })
    if (isLinux) {
      try {
        addToLauncher()
      } catch (error) {
        log.error('Could not add Encore to the app launcher', error)
      }
      refreshStartAtSignIn()
    }
  }).catch((error: unknown) => {
    log.error('Encore failed to start', error)
    failToStart('Something went wrong while Encore was opening.')
  })

  // The main window only truly closes while quitting, so finish the quit and clear the tray icon.
  app.on('window-all-closed', () => {
    tray?.destroy()
    app.quit()
  })
}
