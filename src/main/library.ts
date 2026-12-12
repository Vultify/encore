import { ipcMain, type WebContents } from 'electron'
import { coreHandlers, ONE_WAY_CHANNELS, type Reply } from '../core/handlers'
import { preferences } from './settings'

// Progress and results go back to the window that asked, as long as it's still open.
const replyTo =
  (sender: WebContents): Reply =>
  (channel, payload) => {
    if (!sender.isDestroyed()) sender.send(channel, payload)
  }

// The library, playlist and identify messages, answered by the core.
export function registerCoreHandlers(): void {
  const handlers = coreHandlers({ musicFolders: () => preferences().musicFolders })
  for (const [channel, handle] of Object.entries(handlers)) {
    if (ONE_WAY_CHANNELS.has(channel)) ipcMain.on(channel, (event, ...args) => void handle(args, replyTo(event.sender)))
    else ipcMain.handle(channel, (event, ...args) => handle(args, replyTo(event.sender)))
  }
}
