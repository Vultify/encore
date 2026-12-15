import { BrowserWindow, dialog } from 'electron'
import { coreHost } from '../core/host'
import { restoreLibraryBackup } from '../core/library/backup'
import { Channels } from '../shared/api'
import { importMusic } from '../core/library/import'
import { createFolderWatcher, type FolderWatcher } from '../core/library/watch'
import { closeLibrary, isDamagedLibrary, openLibrary, setAsideLibrary } from '../core/library/database'
import { MigrationBackupError } from '../core/library/migrationBackup'
import { stopIdentify } from '../core/identify/identify'
import { createServerClient, type ServerClient } from './server'
import { forgetPlayerSession, preferences, type ServerLink } from './settings'
import { clearNowPlaying } from './remote'
import { loadApp } from './window'
import { log } from './log'

// Which library Encore shows: this computer's own, or an Encore Server's. Switching swaps it in place and reloads
// the window, so Encore never has to restart. This computer's library is closed and left untouched while a server's
// is shown.

let getMainWindow: () => BrowserWindow | null = () => null
let onServerEvent: (channel: string, payload: unknown) => void = () => {}
let link: ServerLink | null = null
let client: ServerClient | null = null
let folderWatcher: FolderWatcher | null = null
let localOpen = false
// The name a damaged library was kept under when Encore had to start a new one.
let setAsideName: string | null = null
// Library work still going on, like an import, an identify run or a message on its way to the server. Switching
// waits for it, so nothing lands in the wrong library or in one that's already closed.
const pending = new Set<Promise<unknown>>()

export const currentServer = (): ServerClient | null => client
export const currentLink = (): ServerLink | null => link
export const setAsideLibraryName = (): string | null => setAsideName

export function trackWork<T>(work: T): T {
  if (work instanceof Promise) {
    pending.add(work)
    void work.catch(() => {}).finally(() => pending.delete(work))
  }
  return work
}

async function workDone(): Promise<void> {
  while (pending.size > 0) await Promise.allSettled([...pending])
}

const toAllWindows = (channel: string, payload?: unknown): void => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, payload)
}

// Reads songs that appeared in a music folder while Encore is open, and hands any new or changed ones to the window.
async function importFromFolders(paths: string[]): Promise<void> {
  const result = await trackWork(importMusic(paths, { automatic: true })).catch(() => null)
  if (result && (result.issue || result.added.length || result.updated.length)) {
    getMainWindow()?.webContents.send(Channels.folderImport, result)
  }
}

export function watchMusicFolders(folders: string[]): void {
  folderWatcher?.watch(folders)
}

// Opens this computer's library. A damaged library file is set aside so Encore can start with a new one. Anything
// else, like a locked file or an upgrade that failed, leaves the file alone and returns a message, so a fixed version
// can still open it.
function openLocal(fallback: string): string | null {
  if (localOpen) return null
  try {
    openLibrary()
    localOpen = true
    return null
  } catch (error) {
    log.error('Could not open the library', error)
    if (error instanceof MigrationBackupError) return error.message
    if (!isDamagedLibrary(error)) return fallback
  }
  try {
    setAsideName = setAsideLibrary()
    // The saved spot points at songs in the old library, whose numbers the new one will hand out again.
    forgetPlayerSession()
    openLibrary()
    localOpen = true
    log.warn(`Started a new library. The damaged one was kept as ${setAsideName}`)
    return null
  } catch (error) {
    log.error('Could not start a new library', error)
    return setAsideName
      ? `Your library file was damaged and has been kept as ${setAsideName} in Encore's folder, but a new library couldn't be started. Your music files are fine.`
      : fallback
  }
}

function startLocal(): void {
  folderWatcher = createFolderWatcher((paths) => void importFromFolders(paths))
  folderWatcher.watch(preferences().musicFolders)
}

function startServer(next: ServerLink): void {
  link = next
  client = createServerClient(next)
  client.onStatus((status) => toAllWindows(Channels.serverStatusChanged, status))
  // The server's events go to the main window, as the core's progress and results would.
  client.listen(onServerEvent, () => getMainWindow()?.webContents.send(Channels.serverReconnected))
  log.info(`Showing the library on Encore Server at ${next.address}`)
}

interface LibraryOptions {
  getMainWindow: () => BrowserWindow | null
  // Events from the server that the main process handles itself go here first. The rest go to the main window.
  onServerEvent: (channel: string, payload: unknown) => boolean
}

// Opens the library Encore last showed. Returns a message when this computer's library can't be opened.
export function startLibrary(saved: ServerLink | null, options: LibraryOptions): string | null {
  getMainWindow = options.getMainWindow
  onServerEvent = (channel, payload) => {
    if (!options.onServerEvent(channel, payload)) getMainWindow()?.webContents.send(channel, payload)
  }
  if (saved) {
    startServer(saved)
    return null
  }
  const error = openLocal("Your library couldn't be opened. Your music files are fine, and the library file was left as it is.")
  if (!error) startLocal()
  return error
}

// Opens this computer's library ahead of switching back to it, so a library that can't be opened leaves Encore on
// the server instead of with nothing. Returns the reason in plain words when it can't.
export function prepareLocalLibrary(): string | null {
  return openLocal("This computer's library couldn't be opened, so Encore stayed connected. Your music files are fine, and details are in the log.")
}

// Shows another library: an Encore Server's, or this computer's with null. This computer's must already be open,
// through prepareLocalLibrary. The window always comes back, even if the switch fails partway.
export async function switchLibrary(next: ServerLink | null, restoreFrom?: string): Promise<void> {
  const win = getMainWindow()
  try {
    // An identify run on this computer's library could go on for many minutes, so it's stopped after the song it's
    // on, and the folder watcher stops bringing in new work.
    if (!client) {
      folderWatcher?.close()
      folderWatcher = null
      stopIdentify()
    }
    // The page closes first, so where listening left off and the last listen are saved to the library they belong to.
    if (win && !win.isDestroyed()) await win.loadURL('about:blank').catch(() => {})
    clearNowPlaying()
    await workDone()

    if (client) {
      client.close()
      client = null
      link = null
    }
    if (next) {
      if (localOpen) {
        closeLibrary()
        localOpen = false
      }
      startServer(next)
    } else {
      if (restoreFrom && win) {
        try {
          const safety = restoreLibraryBackup(coreHost().dataDir, restoreFrom)
          forgetPlayerSession()
          setAsideName = null
          dialog.showMessageBoxSync(win, {
            message: 'Library restored',
            detail: `Your previous library is saved at ${safety}`
          })
        } catch (error) {
          log.error('Could not restore the library', error)
          dialog.showMessageBoxSync(win, {
            type: 'error',
            message: "Couldn't restore the library",
            detail: 'Choose a valid Encore backup and check free space and write permissions.'
          })
        }
      }
      log.info("Showing this computer's library")
      startLocal()
    }
  } finally {
    if (win && !win.isDestroyed()) void loadApp(win)
  }
}

// Closes everything as Encore quits.
export function closeActiveLibrary(): void {
  client?.close()
  folderWatcher?.close()
  closeLibrary()
}
