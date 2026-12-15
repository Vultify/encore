import type { ScanState, ServerDevice } from '@shared/api'

// Talks to Encore Server over HTTP from the web app: the setup and sign-in requests, the same messages the desktop
// app sends over IPC, and one stream of server-sent events for progress and results.

export interface ServerStatus {
  version: string
  needsSetup: boolean
  signedIn: boolean
  scan: ScanState
  // How many songs are in the library, or null when signed out.
  songs: number | null
}

// A request the server turned down, with the reason it gave in plain words.
export class ServerError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

async function send<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    // Never answered from the browser's cache, since the status changes as the server scans.
    cache: 'no-store'
  })
  const answer = (await response.json().catch(() => null)) as (T & { error?: string }) | null
  if (!response.ok) throw new ServerError(answer?.error ?? "Couldn't reach Encore Server", response.status)
  return answer as T
}

export const serverStatus = (): Promise<ServerStatus> => send('/api/status')
export const setUpPassword = (password: string, setupToken: string): Promise<unknown> => send('/api/setup', { password, setupToken })
export const signIn = (password: string): Promise<unknown> => send('/api/sign-in', { password })

// Signing out starts the page over, which brings back the sign-in screen.
async function endSession(path: string, body: unknown): Promise<void> {
  // A proxy can return 401 without forwarding the request. Only a confirmed sign-out can reload the page.
  const answer = await send<{ signedIn: boolean }>(path, body, AbortSignal.timeout(10_000))
  if (answer?.signedIn !== false) throw new Error("Couldn't confirm sign-out.")
  returnToSignIn()
}

export const signOut = (): Promise<void> => endSession('/api/sign-out', {})

export const security = {
  async devices(): Promise<ServerDevice[]> {
    const answer = await authenticated<{ devices: ServerDevice[] }>('/api/devices', undefined, AbortSignal.timeout(10_000))
    if (!Array.isArray(answer?.devices)) throw new Error("Couldn't load devices.")
    return answer.devices
  },
  async revokeDevice(id: string): Promise<void> {
    const answer = await send<{ revoked: boolean }>('/api/revoke-device', { id }, AbortSignal.timeout(10_000))
    if (answer?.revoked !== true) throw new Error("Couldn't confirm sign-out.")
  },
  signOutAll: () => endSession('/api/sign-out-all', {}),
  changePassword: (currentPassword: string, newPassword: string) => endSession('/api/change-password', { currentPassword, newPassword })
}

// Return to sign-in only once, however many requests notice the session ending together.
let leaving = false
function returnToSignIn(): void {
  if (leaving) return
  leaving = true
  location.reload()
}

async function authenticated<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  try {
    return await send<T>(path, body, signal)
  } catch (error) {
    if (error instanceof ServerError && error.status === 401) returnToSignIn()
    throw error
  }
}

// Sends one of the core's messages, from Channels in src/shared/api.ts, and returns its answer.
export async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  return (await authenticated<{ result: T }>(`/api/call/${channel}`, { args })).result
}

// Sends a message without waiting for its answer, like the desktop app's one-way IPC messages.
export function post(channel: string, ...args: unknown[]): void {
  call(channel, ...args).catch(() => {})
}

// One event stream is shared by every listener, opened with the first and closed with the last. The browser
// reconnects it by itself after a dropped connection, like a server restart.
let events: EventSource | null = null
let listeners = 0
const reconnectListeners = new Set<() => void>()

function openEvents(): EventSource {
  const source = new EventSource('/api/events')
  let opened = false
  source.addEventListener('open', () => {
    if (opened) reconnectListeners.forEach((listener) => listener())
    opened = true
  })
  // An idle tab may have no other requests to tell it another device ended its session.
  source.addEventListener('error', async () => {
    const status = await serverStatus().catch(() => null)
    if (status?.signedIn === false) returnToSignIn()
  })
  return source
}

// Called each time the event stream comes back after dropping. Whatever was sent while it was down was missed.
export function onReconnect(listener: () => void): () => void {
  reconnectListeners.add(listener)
  return () => reconnectListeners.delete(listener)
}

export function listen<T>(channel: string, listener: (payload: T) => void): () => void {
  events ??= openEvents()
  const source = events
  listeners += 1
  const handler = (event: MessageEvent<string>): void => {
    try {
      listener(JSON.parse(event.data) as T)
    } catch {
      // A message that can't be read is skipped rather than stopping the others.
    }
  }
  source.addEventListener(channel, handler)
  return () => {
    source.removeEventListener(channel, handler)
    listeners -= 1
    if (listeners === 0 && events === source) {
      source.close()
      events = null
    }
  }
}
