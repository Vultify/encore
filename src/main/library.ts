import { ipcMain, type WebContents } from 'electron'
import { Channels } from '../shared/api'
import { coreHandlers, ONE_WAY_CHANNELS, type Handler, type Reply } from '../core/handlers'
import type { ServerClient } from './server'
import { preferences } from './settings'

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
function serverHandlers(client: ServerClient): Record<string, Handler> {
  const channels = Object.keys(coreHandlers({ musicFolders: () => [] })).filter((channel) => channel !== Channels.importPaths)
  const handlers: Record<string, Handler> = Object.fromEntries(channels.map((channel) => [channel, (args) => client.call(channel, args)]))
  handlers[Channels.importPaths] = () => ({ found: 0, added: [], updated: [] })
  // A one-way message that can't be delivered is simply lost, as it would be in the web app.
  for (const channel of ONE_WAY_CHANNELS) handlers[channel] = (args) => void client.call(channel, args).catch(() => {})
  return handlers
}

// The library, playlist and identify messages, answered by the core, or by Encore Server when Encore shows its library.
export function registerCoreHandlers(isMainWindow: (sender: WebContents) => boolean, client: ServerClient | null): void {
  const handlers = client ? serverHandlers(client) : coreHandlers({ musicFolders: () => preferences().musicFolders })
  for (const [channel, handle] of Object.entries(handlers)) {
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
