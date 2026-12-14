import { ipcMain, type WebContents } from 'electron'
import { Channels } from '../shared/api'
import { coreHandlers, ONE_WAY_CHANNELS, type Handler, type Reply } from '../core/handlers'
import { LONG_CALLS, type ServerClient } from './server'
import { preferences } from './settings'
import { currentServer, trackWork } from './activeLibrary'

// Progress and results go back to the window that asked, as long as it's still open.
const replyTo =
  (sender: WebContents): Reply =>
  (channel, payload) => {
    if (!sender.isDestroyed()) sender.send(channel, payload)
  }

// Connecting to AcoustID belongs to Settings, so only the main window may do it, not the mini player.
const MAIN_WINDOW_ONLY: ReadonlySet<string> = new Set([Channels.soundConnection, Channels.connectSound, Channels.disconnectSound])

// The same messages passed on to Encore Server, whose answers and events come back from there. Adding songs by path
// is left out, since the paths are on this computer, not the server.
function serverHandler(channel: string, client: ServerClient): Handler {
  if (channel === Channels.importPaths) return () => ({ found: 0, added: [], updated: [] })
  // A one-way message that can't be delivered is simply lost, as it would be in the web app.
  if (ONE_WAY_CHANNELS.has(channel)) return (args) => void trackWork(client.call(channel, args).catch(() => {}))
  // Scanning and identifying on the server go on there whatever this computer does, so switching never waits for them.
  if (LONG_CALLS.has(channel)) return (args) => client.call(channel, args)
  return (args) => trackWork(client.call(channel, args))
}

// The library, playlist and identify messages, answered by the core, or by Encore Server when Encore shows its library.
// Which one is decided for each message, since Encore can switch libraries while it runs.
export function registerCoreHandlers(isMainWindow: (sender: WebContents) => boolean): void {
  const local = coreHandlers({ musicFolders: () => preferences().musicFolders })
  for (const [channel, handleLocally] of Object.entries(local)) {
    const handle: Handler = (args, reply) => {
      const client = currentServer()
      return client ? serverHandler(channel, client)(args, reply) : trackWork(handleLocally(args, reply))
    }
    const allowed = (sender: WebContents): boolean => !MAIN_WINDOW_ONLY.has(channel) || isMainWindow(sender)
    if (ONE_WAY_CHANNELS.has(channel)) {
      ipcMain.on(channel, (event, ...args) => {
        if (allowed(event.sender)) void handle(args, replyTo(event.sender))
      })
    } else {
      ipcMain.handle(channel, (event, ...args) => (allowed(event.sender) ? handle(args, replyTo(event.sender)) : null))
    }
  }
}
