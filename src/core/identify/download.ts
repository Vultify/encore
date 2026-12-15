import { coreHost } from '../host'

const LOOKUP_TIMEOUT_MS = 15_000
const MAX_JSON_BYTES = 4 * 1024 * 1024
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_REDIRECTS = 5
const IMAGE_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'])
const REDIRECTS = new Set([301, 302, 303, 307, 308])

// Count decoded bytes. A compressed response can be much larger than Content-Length,
// and a chunked response need not give a length at all.
async function readLimited(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) throw new Error('Missing response body')
  const reader = response.body.getReader()
  const cancel = (): void => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    if (Number(response.headers.get('content-length')) > limit) throw new Error('Download too large')
    let data = new Uint8Array(0)
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return data.subarray(0, size)
      const next = size + value.byteLength
      if (next > limit) throw new Error('Download too large')
      if (next > data.length) {
        const larger = new Uint8Array(Math.min(limit, Math.max(next, data.length * 2)))
        larger.set(data)
        data = larger
      }
      data.set(value, size)
      size = next
    }
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

// Never forward an AcoustID key or approval request through a redirect. Error replies
// can still contain useful JSON, including a key revocation or an instruction to retry.
export async function lookupJson(url: string, init?: RequestInit) {
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
  const response = await coreHost().fetch(url, { ...init, redirect: 'error', signal })
  const data = await readLimited(response, MAX_JSON_BYTES, signal)
  let body: unknown = null
  try {
    body = JSON.parse(new TextDecoder().decode(data))
  } catch (error) {
    if (response.ok) throw error
  }
  return { status: response.status, ok: response.ok, body }
}

const testOrigins = [process.env.ENCORE_LOOKUP_URL, process.env.ENCORE_ACOUSTID_URL, process.env.ENCORE_COVERART_URL]
  .filter((url): url is string => typeof url === 'string' && URL.canParse(url))
  .map((url) => new URL(url).origin)

function allowed(target: URL, archive: boolean): boolean {
  if (target.username || target.password || !['http:', 'https:'].includes(target.protocol)) return false
  if (testOrigins.includes(target.origin)) return true
  if (target.protocol !== 'https:' || target.port) return false
  if (target.hostname.endsWith('.mzstatic.com') || target.hostname === 'coverartarchive.org') return true
  // Cover Art Archive sends covers through archive.org and its storage nodes.
  return archive && (target.hostname === 'archive.org' || /^(?:ia|dn)\d+\.[a-z]+\.archive\.org$/.test(target.hostname))
}

export async function fetchImage(url: string): Promise<{ data: Uint8Array<ArrayBuffer>; type: string } | null> {
  try {
    let target = new URL(url)
    const archive = target.hostname === 'coverartarchive.org'
    const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!allowed(target, archive && hop > 0)) return null
      const response = await coreHost().fetch(target.href, { redirect: 'manual', signal, credentials: 'omit' })
      if (REDIRECTS.has(response.status)) {
        void response.body?.cancel().catch(() => {})
        const location = response.headers.get('location')
        if (!location) return null
        target = new URL(location, target)
        continue
      }
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      if (response.status !== 200 || !type || !IMAGE_TYPES.has(type)) {
        void response.body?.cancel().catch(() => {})
        return null
      }
      const data = await readLimited(response, MAX_IMAGE_BYTES, signal)
      return data.length ? { data, type } : null
    }
  } catch {
    // Artwork is optional. A missing or interrupted cover must not lose a song match.
  }
  return null
}
