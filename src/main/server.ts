import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { coreHost } from '../core/host'
import { createLibraryBackup } from '../core/library/backup'
import { Channels, PASSWORD_LENGTH, type ServerConnection } from '../shared/api'
import { saveServer, type ServerLink } from './settings'
import { log } from './log'
import { isLinux } from './platform'
import { revealWindow } from './window'
import { currentLink, currentServer, prepareLocalLibrary, switchLibrary } from './activeLibrary'

// The desktop app showing an Encore Server's library instead of this computer's. The window sends the same messages
// either way, and in this mode the main process passes them on to the server over HTTP, the way the web app sends
// them, and passes the server's events back. Songs and covers come from the server through the same private schemes.
// The sign-in stays here in the main process, so the window never sees it.

// The server's sign-in cookie, as server/src/app.ts names it.
const SESSION_COOKIE = 'encore_session'
// How long connecting waits for a server before saying it can't be reached.
const CONNECT_TIMEOUT_MS = 10_000
// The server sends a keep-alive every 25 seconds, so an event stream quiet for longer than this has dropped without
// saying so, as when a laptop changes networks.
const EVENTS_QUIET_MS = 60_000
// Waits between tries to reopen a dropped event stream, growing up to the last. Kept short, so a server that comes
// back is noticed within seconds; one computer trying now and then is no load for it.
const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000]
// How long a message waits for the server's answer before the server counts as not answering. Scanning and identifying
// answer only when they're done, so they wait as long as they take.
const CALL_TIMEOUT_MS = 30_000
export const LONG_CALLS: ReadonlySet<string> = new Set([Channels.scanMusicFolders, Channels.identifyStart, Channels.saveToFiles])
// Bad gateway, unavailable and gateway timeout.
const PROXY_GAVE_UP = new Set([502, 503, 504])

// What the server sends back for a message. Its error is a plain-words reason.
interface CallAnswer {
  result?: unknown
  error?: string
}

// Turns what was typed into the server's address: http:// is assumed, and only the scheme, name and port are kept,
// since the server answers at its root. Null when it isn't an address at all.
export function serverAddress(typed: string): string | null {
  const text = typed.trim()
  if (!text) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}

// Finds the session token in the sign-in answer's cookies.
function sessionToken(response: Response): string | null {
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(';')
    const at = pair.indexOf('=')
    if (at > 0 && pair.slice(0, at).trim() === SESSION_COOKIE) return pair.slice(at + 1).trim() || null
  }
  return null
}

async function answerOf(response: Response): Promise<{ error?: string; [key: string]: unknown } | null> {
  const answer: unknown = await response.json().catch(() => null)
  return answer && typeof answer === 'object' ? (answer as { error?: string }) : null
}

// Checks the address really is an Encore Server that's ready, then signs in. Returns the sign-in, or the reason it
// didn't work in plain words.
export async function signIn(typedAddress: string, password: string): Promise<ServerLink | string> {
  const address = serverAddress(typedAddress)
  if (!address) return "That doesn't look like an address. Try something like 192.168.1.20:4533."
  if (password.length < PASSWORD_LENGTH.min || password.length > PASSWORD_LENGTH.max) return 'Wrong password'

  const status = await fetch(`${address}/api/status`, { signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) }).catch(() => null)
  if (!status) return `Couldn't reach Encore Server at ${address}. Check that it's running and that this computer can reach it.`
  const about = await answerOf(status)
  if (!status.ok || typeof about?.version !== 'string' || typeof about.needsSetup !== 'boolean') {
    return `There's no Encore Server at ${address}.`
  }
  if (about.needsSetup) return `This server has no password yet. Open ${address} in a browser to choose one, then connect.`

  const response = await fetch(`${address}/api/sign-in`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'Encore desktop' },
    body: JSON.stringify({ password }),
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS)
  }).catch(() => null)
  if (!response) return `Couldn't reach Encore Server at ${address}.`
  const answer = await answerOf(response)
  if (!response.ok) return answer?.error ?? "Couldn't sign in to Encore Server."
  const token = sessionToken(response)
  return token ? { address, token } : "Couldn't sign in to Encore Server."
}

async function signOut(link: ServerLink): Promise<boolean> {
  const response = await fetch(`${link.address}/api/sign-out`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE}=${link.token}` },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS)
  }).catch(() => null)
  return !!response?.ok && (await answerOf(response))?.signedIn === false
}

// Thrown for a message the server couldn't answer, with the reason in plain words.
export class ServerRequestFailed extends Error {}

export interface ServerClient {
  address: string
  status: () => ServerConnection
  onStatus: (listener: (status: ServerConnection) => void) => void
  // Sends one of the core's messages and returns its answer.
  call: (channel: string, args: unknown[]) => Promise<unknown>
  // Fetches a song or cover from the server, passing on the player's Range header for seeking.
  file: (path: string, request: Request) => Promise<Response>
  // Opens the server's event stream and keeps it open, passing each event on. Called again whenever it comes back
  // after dropping.
  listen: (onEvent: (channel: string, payload: unknown) => void, onReconnect: () => void) => void
  close: () => void
}

// The headers passed on with a song or cover. The player reads songs through the equalizer, which only hears sound
// the page is allowed to read, so every answer is opened to the page like the desktop app's own.
const FILE_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified']

export function createServerClient(link: ServerLink): ServerClient {
  const cookie = `${SESSION_COOKIE}=${link.token}`
  let state: ServerConnection['state'] = 'connected'
  const statusListeners = new Set<(status: ServerConnection) => void>()
  let closed = false
  let stopEvents: AbortController | null = null

  const status = (): ServerConnection => ({ state, address: link.address })
  const setState = (next: ServerConnection['state']): void => {
    if (next === state) return
    state = next
    log.info(`Encore Server is now ${next}`)
    statusListeners.forEach((listener) => listener(status()))
  }

  // Every request carries the sign-in, and every answer says how the connection stands.
  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response
    try {
      response = await fetch(`${link.address}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), Cookie: cookie } })
    } catch (error) {
      // Stopping on purpose isn't the server's fault, but running out of time waiting for it is.
      const gaveUp = (init.signal?.reason as Error | undefined)?.name === 'TimeoutError'
      if (!init.signal?.aborted || gaveUp) setState('unreachable')
      throw error
    }
    // A proxy in front of a stopped server, like tailscale serve, answers for it with one of these.
    setState(response.status === 401 ? 'signedOut' : PROXY_GAVE_UP.has(response.status) ? 'unreachable' : 'connected')
    return response
  }

  async function call(channel: string, args: unknown[]): Promise<unknown> {
    const response = await request(`/api/call/${encodeURIComponent(channel)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ args }),
      signal: LONG_CALLS.has(channel) ? undefined : AbortSignal.timeout(CALL_TIMEOUT_MS)
    }).catch(() => {
      throw new ServerRequestFailed("Couldn't reach Encore Server")
    })
    const answer = (await response.json().catch(() => null)) as CallAnswer | null
    if (!response.ok) throw new ServerRequestFailed(answer?.error ?? "Couldn't reach Encore Server")
    return answer?.result ?? null
  }

  async function file(path: string, incoming: Request): Promise<Response> {
    const range = incoming.headers.get('Range')
    // Asked for as they are, since a proxy that compressed them would leave the length passed on below wrong.
    const headers = { 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) }
    const response = await request(path, { headers, signal: incoming.signal }).catch((error: unknown) => {
      // The player stopping a request it no longer needs, as when seeking, isn't a failure.
      if (!incoming.signal.aborted) log.warn(`Couldn't fetch ${path} from Encore Server`, error)
      return null
    })
    const answer = new Headers({ 'Access-Control-Allow-Origin': '*' })
    if (!response) return new Response(null, { status: 502, headers: answer })
    // A song or cover the server turned down is logged, so a song that won't play can be explained.
    if (!response.ok) log.warn(`Encore Server answered ${response.status} for ${path}${range ? ` (${range})` : ''}`)
    for (const name of FILE_HEADERS) {
      const value = response.headers.get(name)
      if (value) answer.set(name, value)
    }
    return new Response(response.body, { status: response.status, headers: answer })
  }

  // Reads server-sent events: blocks split by a blank line, each with an event name and its data.
  async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (channel: string, payload: unknown) => void, quiet: () => void) {
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      quiet()
      buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n?/g, '\n')
      let end: number
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        let event = 'message'
        const data: string[] = []
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
        }
        if (data.length === 0) continue
        try {
          onEvent(event, JSON.parse(data.join('\n')))
        } catch {
          // An event that can't be read is skipped rather than stopping the others.
        }
      }
    }
  }

  function listen(onEvent: (channel: string, payload: unknown) => void, onReconnect: () => void): void {
    let opened = false
    let failures = 0
    const run = async (): Promise<void> => {
      while (!closed) {
        const controller = new AbortController()
        stopEvents = controller
        let timer: NodeJS.Timeout | undefined
        const quiet = (): void => {
          clearTimeout(timer)
          timer = setTimeout(() => controller.abort(), EVENTS_QUIET_MS)
        }
        try {
          quiet()
          const response = await request('/api/events', { headers: { Accept: 'text/event-stream' }, signal: controller.signal })
          if (response.ok && response.body) {
            // Back after dropping, or open at last after the server was off as Encore started: either way the library
            // may be out of date or never loaded.
            if (opened || failures > 0) onReconnect()
            failures = 0
            opened = true
            await readEvents(response.body, onEvent, quiet)
          } else {
            await response.body?.cancel()
          }
        } catch {
          // Dropped or not answered. Tried again below.
        } finally {
          clearTimeout(timer)
        }
        // A stream that ended because the server went quiet means the server may be gone.
        if (controller.signal.aborted && !closed) setState('unreachable')
        if (closed) return
        await new Promise((wait) => setTimeout(wait, RECONNECT_MS[Math.min(failures, RECONNECT_MS.length - 1)]))
        failures += 1
      }
    }
    void run()
  }

  return {
    address: link.address,
    status,
    onStatus: (listener) => void statusListeners.add(listener),
    call,
    file,
    listen,
    close: () => {
      closed = true
      stopEvents?.abort()
    }
  }
}

// Connecting and disconnecting, which only the main window's Settings may do. Each switches libraries in place.
export function registerServerHandlers(getMainWindow: () => BrowserWindow | null): void {
  const fromMainWindow = (sender: Electron.WebContents): boolean => sender === getMainWindow()?.webContents
  // Set while connecting or disconnecting, so only one switch happens at a time.
  let busy = false

  // Restoring reloads the library too. Keep the same lock while the native
  // dialogs are open so a sign-in cannot change which library is showing.
  ipcMain.handle(Channels.backupLibrary, (event) => {
    if (!fromMainWindow(event.sender) || currentServer() || busy) return null
    return createLibraryBackup(coreHost().dataDir)
  })

  ipcMain.handle(Channels.restoreLibrary, async (event) => {
    const win = getMainWindow()
    if (!win || !fromMainWindow(event.sender) || currentServer() || busy) return null
    busy = true
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, {
        title: 'Choose an Encore backup',
        defaultPath: join(coreHost().dataDir, 'backups'),
        properties: ['openFile'],
        filters: [{ name: 'Encore library', extensions: ['db'] }]
      })
      const source = filePaths[0]
      if (canceled || !source) return null
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: 'Replace this computer’s library?',
        detail: `Only restore a backup you trust. Encore will save your current library first, stop playback and reload. Changes since this backup will only be in the safety copy. Your music files stay in place.\n\n${source}`,
        buttons: ['Cancel', 'Restore library'],
        defaultId: 0,
        cancelId: 0
      })
      if (response === 1) await switchLibrary(null, source)
      return null
    } finally {
      busy = false
    }
  })

  ipcMain.on(Channels.serverAddress, (event) => {
    event.returnValue = currentLink()?.address ?? null
  })
  ipcMain.handle(Channels.serverStatus, () => currentServer()?.status() ?? null)

  ipcMain.handle(Channels.connectServer, async (event, address: unknown, password: unknown) => {
    if (!fromMainWindow(event.sender) || typeof address !== 'string' || typeof password !== 'string') return "Couldn't connect."
    if (busy) return 'Encore is already switching libraries.'
    busy = true
    try {
      return await connect(address, password)
    } finally {
      busy = false
    }
  })

  // Start revocation immediately. Only the warnings queue up, so a slow server never blocks library work.
  let warnings = Promise.resolve()
  function endSession(link: ServerLink): void {
    const ended = link.token ? signOut(link) : Promise.resolve(false)
    warnings = warnings.then(async () => {
      if (!(await ended)) await warnAboutSession(link)
    }).catch(() => log.warn("Couldn't show the sign-out warning."))
  }

  async function warnAboutSession(link: ServerLink): Promise<void> {
    do {
      const win = getMainWindow()
      if (!win || win.isDestroyed()) return
      if (!win.isVisible() || win.isMinimized()) revealWindow(win)
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: link.token ? "Couldn't confirm sign-out" : 'An older sign-in may still be active',
        detail: link.token
          ? `The session on ${link.address} may still be active. Check your connection and retry, or continue without signing out.`
          : `Encore couldn't unlock the saved sign-in. The session on ${link.address} may still be active.`,
        buttons: link.token ? ['Retry', 'Continue'] : ['Continue'],
        defaultId: 0,
        cancelId: link.token ? 1 : 0
      })
      if (!link.token || response !== 0) return
    } while (!(await signOut(link)))
  }

  // Signing in takes a moment, so a Disconnect pressed meanwhile is turned away rather than racing it.
  async function connect(address: string, password: string): Promise<string> {
    const signedIn = await signIn(address, password)
    if (typeof signedIn === 'string') return signedIn
    const previous = currentLink()
    if (!saveServer(signedIn)) {
      endSession(signedIn)
      return isLinux
        ? "There's no keyring to lock the sign-in away safely, so Encore didn't keep it. Start a keyring like GNOME Keyring and try again."
        : "Windows couldn't lock the sign-in away safely, so Encore didn't keep it. Try again after restarting Encore."
    }
    await switchLibrary(signedIn)
    // Signing in again replaces this computer's old sign-in on the same server.
    if (previous) endSession(previous)
    // The window has reloaded on the new library, so there's no one left to answer.
    return ''
  }

  ipcMain.handle(Channels.disconnectServer, async (event) => {
    const previous = currentLink()
    if (!fromMainWindow(event.sender) || !previous) return null
    if (busy) return 'Encore is already switching libraries.'
    busy = true
    try {
      const problem = prepareLocalLibrary()
      if (problem) return problem
      // Unloading the player sends its final listening updates using the current session.
      await switchLibrary(null)
      saveServer(null)
      endSession(previous)
      return null
    } finally {
      busy = false
    }
  })
}
