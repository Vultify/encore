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
import { flushSettings, forgetPlayerSession, loadSettings, preferences, registerSettingsHandlers, savedServer } from './settings'
import { refreshStartAtSignIn, registerPreferenceHandlers, STARTED_HIDDEN_FLAG, type ServerSetting } from './preferences'
import { createServerClient, registerServerHandlers, type ServerClient } from './server'
import { registerCoreHandlers } from './library'
import { importMusic } from '../core/library/import'
import { createFolderWatcher, type FolderWatcher } from '../core/library/watch'
import { startCore } from './coreHost'
import { handleProtocols, registerSchemes } from './protocols'
import { closeLibrary, isDamagedLibrary, openLibrary, setAsideLibrary } from '../core/library/database'
import { log, logFolder, registerLogHandlers } from './log'
import { registerUpdates, type Updates } from './updates'
import { addToLauncher } from './linuxDesktop'
import { isLinux, isWayland, useSystemKeyring } from './platform'

let mainWindow: BrowserWindow | null = null
let tray: EncoreTray | null = null
let folderWatcher: FolderWatcher | null = null
let updates: Updates | null = null
// Set when Encore shows an Encore Server's library instead of this computer's.
let server: ServerClient | null = null
let quitting = false
// The name a damaged library was kept under when Encore had to start a new one this launch.
let setAsideLibraryName: string | null = null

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

// Reads songs that appeared in a music folder while Encore is open, and hands any new or changed ones to the window.
async function importFromFolders(paths: string[]): Promise<void> {
  const result = await importMusic(paths, { automatic: true }).catch(() => null)
  if (result && (result.added.length > 0 || result.updated.length > 0)) mainWindow?.webContents.send(Channels.folderImport, result)
}

// Told when Identify new songs automatically is changed on the server from somewhere else.
let serverIdentifyChanged: ((on: boolean) => void) | null = null

// Identify new songs automatically, kept on the server.
const serverSetting = (client: ServerClient): ServerSetting => ({
  get: async () => (await client.call(Channels.serverIdentifyNewSongs, [])) === true,
  set: async (on) => void (await client.call(Channels.setServerIdentifyNewSongs, [on])),
  onChange: (listener) => (serverIdentifyChanged = listener)
})

// A damaged library file is set aside so Encore can start with a new one. Anything else, like a locked file or an
// upgrade that failed, leaves the file alone and returns false, so a fixed version can still open it.
function openLibraryOrRecover(): boolean {
  try {
    openLibrary()
    return true
  } catch (error) {
    log.error('Could not open the library', error)
    if (!isDamagedLibrary(error)) return false
  }
  try {
    setAsideLibraryName = setAsideLibrary()
    // The saved spot points at songs in the old library, whose numbers the new one will hand out again.
    forgetPlayerSession()
    openLibrary()
    log.warn(`Started a new library. The damaged one was kept as ${setAsideLibraryName}`)
    return true
  } catch (error) {
    log.error('Could not start a new library', error)
    return false
  }
}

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
    server?.close()
    folderWatcher?.close()
    releaseMiniPlayerShortcut()
    flushSettings()
    closeLibrary()
  })

  app.on('child-process-gone', (_event, details) => log.error('A helper process stopped', details))

  app.whenReady().then(() => {
    log.info(`Encore ${app.getVersion()} starting`)
    loadSettings()
    startCore()
    // On a server's library, this computer's library stays closed and untouched until Encore goes back to it.
    const link = savedServer()
    if (link) {
      server = createServerClient(link)
      log.info(`Showing the library on Encore Server at ${link.address}`)
    } else if (!openLibraryOrRecover()) {
      failToStart(
        setAsideLibraryName
          ? `Your library file was damaged and has been kept as ${setAsideLibraryName} in Encore's folder, but a new library couldn't be started. Your music files are fine.`
          : "Your library couldn't be opened. Your music files are fine, and the library file was left as it is."
      )
      return
    }
    ipcMain.handle(Channels.setAsideLibrary, () => setAsideLibraryName)
    registerLogHandlers(() => mainWindow)
    handleProtocols(server)
    registerWindowControls(() => mainWindow)
    registerSettingsHandlers(server !== null)
    registerServerHandlers({ getMainWindow: () => mainWindow, link, client: server })
    registerRemote(() => mainWindow, miniPlayerContents)
    registerMiniPlayer({
      getMainWindow: () => mainWindow,
      openEncore: () => revealWindow(mainWindow),
      shortcut: preferences().miniPlayerShortcut,
      onChange: refreshTray
    })
    registerPreferenceHandlers({
      getMainWindow: () => mainWindow,
      onChange: (next) => {
        folderWatcher?.watch(next.musicFolders)
        updates?.setAutomatic(next.checkForUpdates)
        refreshTray()
      },
      server: server && serverSetting(server)
    })
    updates = registerUpdates({ getMainWindow: () => mainWindow, onChange: refreshTray })
    updates.setAutomatic(preferences().checkForUpdates)
    registerCoreHandlers((sender) => sender === mainWindow?.webContents, server)
    const miniPlayerOnly = process.argv.includes(MINI_PLAYER_FLAG)
    mainWindow = createMainWindow(() => quitting, miniPlayerOnly || process.argv.includes(STARTED_HIDDEN_FLAG))
    if (miniPlayerOnly) showMiniPlayer()
    mainWindow.webContents.on('render-process-gone', (_event, details) => log.error('The window stopped', details))
    if (server) {
      // The server's events go to the main window, as the core's progress and results would.
      server.listen(
        (channel, payload) => {
          if (channel === Channels.serverIdentifyNewSongs) serverIdentifyChanged?.(payload === true)
          else mainWindow?.webContents.send(channel, payload)
        },
        () => mainWindow?.webContents.send(Channels.serverReconnected)
      )
    } else {
      folderWatcher = createFolderWatcher(importFromFolders)
      folderWatcher.watch(preferences().musicFolders)
    }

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
