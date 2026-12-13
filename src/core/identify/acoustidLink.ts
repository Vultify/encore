import { SOUND_KEY, type SoundConnection } from '../../shared/api'
import { coreHost } from '../host'
import { ACOUSTID_API, APP_KEY, waitTurn } from './acoustidKeys'

// Connecting Encore to someone's AcoustID account, which identify by sound needs from 1 January 2027. Encore asks
// AcoustID for a key and a short code, the person approves the code at acoustid.org, and the key starts working.
// The key belongs to them, so it's only ever sent to AcoustID. The desktop app keeps it encrypted, and Encore Server
// keeps it in server.db beside the sign-in details.

// AcoustID shows at most this much of the device name.
const DEVICE_NAME_MAX = 100
const INVALID_USER_KEY = 6

// A request waiting for approval. Kept in memory only: if Encore closes first, connecting simply starts over.
let waiting: { key: string; code: string; url: string; expires: number } | null = null

async function ask(method: string, params: Record<string, string>): Promise<Record<string, unknown> | null> {
  const body = new URLSearchParams({ client: APP_KEY, format: 'json', ...params })
  await waitTurn()
  const response = await coreHost()
    .fetch(`${ACOUSTID_API}${method}`, { method: 'POST', body })
    .catch(() => null)
  const answer = (await response?.json().catch(() => null)) as Record<string, unknown> | null
  return answer && typeof answer === 'object' ? answer : null
}

// What AcoustID says about a key: pending, approved, declined, expired, revoked or unknown. Null if it can't be asked.
async function keyState(key: string): Promise<string | null> {
  const answer = await ask('user/link_status', { user: key })
  // AcoustID's error for a key it won't accept, in case it answers that way rather than with a state.
  if (answer?.status === 'error' && (answer.error as { code?: unknown } | undefined)?.code === INVALID_USER_KEY) return 'unknown'
  const state = (answer?.key as { state?: unknown } | undefined)?.state
  return answer?.status === 'ok' && typeof state === 'string' ? state : null
}

const off = (reason?: Extract<SoundConnection, { state: 'off' }>['reason']): SoundConnection =>
  reason ? { state: 'off', reason } : { state: 'off' }

export async function connectSound(): Promise<SoundConnection> {
  if (!coreHost().canKeepSoundKey()) return off('unsafe')
  const answer = await ask('user/request_link', { device: coreHost().deviceName.slice(0, DEVICE_NAME_MAX) })
  const user = answer?.user as { apikey?: unknown; link?: { code?: unknown; url?: unknown; expires?: unknown } } | undefined
  const { apikey: key, link } = user ?? {}
  if (answer?.status !== 'ok' || typeof key !== 'string' || !SOUND_KEY.test(key)) return off('unreachable')
  if (typeof link?.code !== 'string' || typeof link.url !== 'string' || !link.url.startsWith('https://')) return off('unreachable')
  const expires = typeof link.expires === 'string' ? Date.parse(link.expires) : NaN
  waiting = { key, code: link.code, url: link.url, expires: Number.isNaN(expires) ? Date.now() + 15 * 60_000 : expires }
  return { state: 'waiting', code: waiting.code, url: waiting.url }
}

// How the connection stands, checking with AcoustID: a request waiting for approval, or a key someone may have
// disconnected at acoustid.org since. If AcoustID can't be reached, a saved key is trusted until it's turned down.
export async function soundConnection(): Promise<SoundConnection> {
  if (waiting) {
    const request = waiting
    // Asked even after the code's time is up, since it may have been approved while nobody was checking.
    const answer = await keyState(request.key)
    const state = answer === 'approved' || Date.now() <= request.expires ? answer : 'expired'
    // Another request may have started while this one was being checked.
    if (waiting !== request) return soundConnection()
    if (state === 'approved') {
      waiting = null
      return coreHost().saveSoundKey(request.key) ? { state: 'connected' } : off('unsafe')
    }
    if (state === 'pending' || state === null) return { state: 'waiting', code: request.code, url: request.url }
    waiting = null
    return off(state === 'declined' ? 'declined' : 'expired')
  }

  const key = coreHost().soundKey()
  if (!key) return off()
  // A key handed in for testing never came from connecting, so there's nothing to ask AcoustID about.
  if (!coreHost().soundKeyFromConnecting()) return { state: 'connected' }
  const state = await keyState(key)
  if (state === null || state === 'approved' || state === 'pending') return { state: 'connected' }
  // Connected again while this was being checked, so the new key stays.
  if (coreHost().soundKey() !== key) return soundConnection()
  coreHost().saveSoundKey(null)
  return off('disconnected')
}

export function disconnectSound(): SoundConnection {
  waiting = null
  coreHost().saveSoundKey(null)
  return off()
}
