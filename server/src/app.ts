import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { streamSSE } from 'hono/streaming'
import type { HttpBindings } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import { serveStatic } from '@hono/node-server/serve-static'
import { ARTWORK_SCHEME, Channels, MEDIA_SCHEME, SERVER_BUSY } from '../../src/shared/api'
import { InvalidRequest, type Handler } from '../../src/core/handlers'
import { serveMedia } from '../../src/core/library/media'
import { serveArtwork, serveThumbnail } from '../../src/core/library/artwork'
import { servePreview } from '../../src/core/identify/identify'
import { trackCount } from '../../src/core/library/database'
import { createSignInLimiter, isPassword, PASSWORD_MAX, PASSWORD_MIN, SESSION_IDLE_MS, type Auth } from './auth'
import type { Events } from './events'
import type { Scanner } from './scan'

export const SESSION_COOKIE = 'encore_session'
// Song id lists can be long, but nothing the interface sends comes close to this.
const MAX_BODY_BYTES = 2 * 1024 * 1024
// A comment line keeps quiet event streams open through proxies that drop idle connections.
const KEEP_ALIVE_MS = 25_000
const MAX_QUEUED_EVENTS = 1000
// The web app's page, as server/web.vite.config.ts builds it.
const WEB_PAGE = 'web.html'

// These calls can walk a library, write files, decode an image or wait on an outside service.
// Playback, status and stopping an identify run stay available even when every slot is in use.
const EXPENSIVE_CALLS: ReadonlySet<string> = new Set([
  Channels.scanMusicFolders,
  Channels.findMissing,
  Channels.saveToFiles,
  Channels.identifyStart,
  Channels.identifyApply,
  Channels.connectSound,
  Channels.soundConnection,
  Channels.accentColor
])

// These reads can hold a whole library in memory until the client finishes downloading it.
const BULK_READS: ReadonlySet<string> = new Set([
  Channels.getTracks,
  Channels.listPlaylists,
  Channels.identifySaved,
  Channels.listeningStats
])

// Bound work across all devices. A disconnected browser can leave the operation running,
// so keep counting it until the handler finishes, including when it throws.
function concurrencyLimit(max: number): MiddlewareHandler {
  let active = 0
  return async (c, next) => {
    if (active >= max) return c.json({ error: SERVER_BUSY }, 429, { 'Retry-After': '1' })
    active++
    try {
      await next()
    } finally {
      // Hono returns before the Node adapter finishes sending a response body.
      // A slow reader still holds an image buffer or a thumbnail file handle.
      const outgoing = (c.env as HttpBindings).outgoing
      if (outgoing.closed || outgoing.writableFinished) active--
      else outgoing.once('close', () => { active-- })
    }
  }
}

export interface AppOptions {
  version: string
  // Set when a reverse proxy sits in front of the server, so its X-Forwarded-For header is believed.
  trustProxy: boolean
  auth: Auth
  events: Events
  scanner: Scanner
  onMissingFile: () => void
  // The core's messages this server answers, by channel.
  handlers: Record<string, Handler>
  // The built web app (server/dist/web), or null when it isn't there, which leaves only the API.
  webDir: string | null
}

// Where a request came from, for counting password tries. Behind a reverse proxy every request arrives from the
// proxy, so with trustProxy the address the proxy adds last to X-Forwarded-For is used instead. Without it, a
// stranger's wrong passwords would lock out the owner too.
function clientAddress(c: Context, trustProxy: boolean): string {
  const forwarded = trustProxy ? c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() : undefined
  return forwarded || getConnInfo(c).remote.address || 'unknown'
}

const sessionCookie = (c: Context, token: string): void =>
  setCookie(c, SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'Strict',
    secure: overHttps(c),
    maxAge: SESSION_IDLE_MS / 1000
  })

// Cookies only get the Secure flag over HTTPS, since browsers drop Secure cookies sent over plain HTTP, which is how
// most people reach a server at home or over Tailscale.
const overHttps = (c: Context): boolean => new URL(c.req.url).protocol === 'https:' || c.req.header('x-forwarded-proto') === 'https'

// Reads a JSON body. Requiring the JSON content type means another site can't send these requests from a plain form.
async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) throw new InvalidRequest('Expected JSON')
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InvalidRequest('Expected a JSON object')
  return body as Record<string, unknown>
}

// The core's file handlers read their id from a URL in the desktop app's private schemes, so requests are passed on
// in that form, with only the Range header a player sends for seeking.
function coreRequest(c: Context, url: string): Request {
  const range = c.req.header('range')
  return new Request(url, { method: c.req.method, headers: range ? { Range: range } : {} })
}

export function createApp({ version, trustProxy, auth, events, scanner, onMissingFile, handlers, webDir }: AppOptions): Hono {
  const app = new Hono()
  const limiter = createSignInLimiter()
  // Checks the request's session, and sends the cookie again now and then so a device in use stays signed in.
  const signedIn = (c: Context): boolean => {
    const token = getCookie(c, SESSION_COOKIE)
    const { signedIn, renew } = auth.checkSession(token)
    if (renew && token) sessionCookie(c, token)
    return signedIn
  }

  app.use(async (c, next) => {
    await next()
    c.res.headers.set('X-Content-Type-Options', 'nosniff')
    c.res.headers.set('Referrer-Policy', 'no-referrer')
    c.res.headers.set('X-Frame-Options', 'DENY')
    // The desktop app's handlers open songs and covers to any page, which its own window needs. A server only
    // serves its own pages, so that's taken off again.
    c.res.headers.delete('Access-Control-Allow-Origin')
  })
  app.use('/api/*', bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'Request too large' }, 413) }))

  app.onError((error, c) => {
    if (error instanceof InvalidRequest) return c.json({ error: error.message }, 400)
    // Only where it happened is logged, never what was sent, since that can hold a password.
    console.error(`Request to ${c.req.path} failed:`, error instanceof Error ? error.message : error)
    return c.json({ error: 'Something went wrong' }, 500)
  })

  // Open to anyone, so the setup screen can show whether a password is needed and how the first scan is going.
  app.get('/api/status', (c) => {
    const isSignedIn = signedIn(c)
    return c.json({
      version,
      needsSetup: auth.needsSetup(),
      signedIn: isSignedIn,
      scan: scanner.state(isSignedIn),
      songs: isSignedIn ? trackCount() : null
    })
  })

  // A password check that was queued or in progress before a global sign-out must not create a session.
  let generation = 0
  const signedOut = (c: Context): Response => {
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ signedIn: false })
  }

  // Every password try counts toward the limit, before the slow check starts, and only a right one clears it.
  const limited = async (c: Context, action: 'setup' | 'sign-in' | 'change', check: () => Promise<boolean>): Promise<Response> => {
    const address = clientAddress(c, trustProxy)
    const started = generation
    const accepted = await limiter.run(address, check)
    if (typeof accepted === 'number') {
      return c.json({ error: 'Too many tries. Wait a few minutes and try again.' }, 429, { 'Retry-After': String(accepted) })
    }
    if (accepted === null) return c.json({ error: SERVER_BUSY }, 429, { 'Retry-After': '1' })
    if (started !== generation) return c.json({ error: 'Please sign in again.' }, 401)
    if (!accepted) {
      if (action === 'change') return c.json({ error: 'Wrong current password' }, 403)
      const setup = action === 'setup'
      // Another device can finish setup while this request is hashing the password.
      if (setup && !auth.needsSetup()) return c.json({ error: 'A password is already set' }, 409)
      return c.json({ error: setup ? 'Wrong setup token' : 'Wrong password' }, 401)
    }
    limiter.succeeded(address)
    if (action === 'change') {
      generation++
      return signedOut(c)
    }
    sessionCookie(c, auth.startSession(c.req.header('user-agent')))
    return c.json({ signedIn: true })
  }

  app.post('/api/setup', async (c) => {
    if (!auth.needsSetup()) return c.json({ error: 'A password is already set' }, 409)
    const { password, setupToken } = await jsonBody(c)
    if (!isPassword(password)) throw new InvalidRequest(`The password needs ${PASSWORD_MIN} to ${PASSWORD_MAX} characters`)
    return limited(c, 'setup', () => auth.setUp(password, setupToken))
  })
  app.post('/api/sign-in', async (c) => {
    const { password } = await jsonBody(c)
    return limited(c, 'sign-in', async () => isPassword(password) && (await auth.checkPassword(password)))
  })
  app.post('/api/sign-out', (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    if (token) auth.endSession(token)
    return signedOut(c)
  })

  // Everything below needs a signed-in device.
  for (const path of ['/api/*', '/media/*', '/art/*']) {
    app.use(path, async (c, next) => {
      const token = getCookie(c, SESSION_COOKIE)
      const session = auth.checkSession(token)
      if (!session.signedIn) return c.json({ error: 'Not signed in' }, 401)
      await next()
      // Media and artwork handlers return their own Response. Renew on the final response,
      // without overwriting a cookie cleared by a password change or sign-out.
      if (session.renew && token && !c.res.headers.has('Set-Cookie')) sessionCookie(c, token)
    })
  }

  app.get('/api/devices', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ devices: auth.devices(getCookie(c, SESSION_COOKIE)!) })
  })
  app.post('/api/revoke-device', async (c) => {
    const { id } = await jsonBody(c)
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new InvalidRequest('Invalid device ID')
    if (!signedIn(c)) return c.json({ error: 'Not signed in' }, 401)
    if (!auth.revokeDevice(getCookie(c, SESSION_COOKIE)!, id)) return c.json({ error: 'Device not found' }, 404)
    return c.json({ revoked: true })
  })
  app.post('/api/sign-out-all', async (c) => {
    await jsonBody(c)
    if (!signedIn(c)) return c.json({ error: 'Not signed in' }, 401)
    auth.endAll()
    generation++
    return signedOut(c)
  })
  app.post('/api/change-password', async (c) => {
    const { currentPassword, newPassword } = await jsonBody(c)
    if (!isPassword(newPassword)) throw new InvalidRequest(`The password needs ${PASSWORD_MIN} to ${PASSWORD_MAX} characters`)
    if (currentPassword === newPassword) throw new InvalidRequest('Choose a different password.')
    const token = getCookie(c, SESSION_COOKIE)!
    return limited(c, 'change', async () => isPassword(currentPassword) && (await auth.changePassword(token, currentPassword, newPassword)))
  })

  const library = concurrencyLimit(4)
  const reads = concurrencyLimit(4)
  app.use('/api/call/:channel', (c, next) => {
    const channel = c.req.param('channel')
    if (BULK_READS.has(channel)) return reads(c, next)
    return EXPENSIVE_CALLS.has(channel) ? library(c, next) : next()
  })

  // The same messages the desktop app sends over IPC, as POST /api/call/<channel> with { "args": [...] }.
  app.post('/api/call/:channel', async (c) => {
    const handle = Object.hasOwn(handlers, c.req.param('channel')) ? handlers[c.req.param('channel')] : undefined
    if (!handle) return c.json({ error: 'Unknown message' }, 404)
    const { args = [] } = await jsonBody(c)
    if (!Array.isArray(args)) throw new InvalidRequest('args must be a list')
    const result = await handle(args, events.send)
    return c.json({ result: result ?? null })
  })

  app.get('/api/events', (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    // The stream outlives the request that opened it, so the session is checked again before anything is sent.
    const stillSignedIn = (): boolean => auth.checkSession(token, false).signedIn
    return streamSSE(c, async (stream) => {
      const queue: { event: string; data: string }[] = []
      let wake: (() => void) | null = null
      const stop = events.listen((channel, payload) => {
        // A browser that stopped reading without closing loses its oldest events rather than filling the memory.
        if (queue.length >= MAX_QUEUED_EVENTS) queue.shift()
        queue.push({ event: channel, data: JSON.stringify(payload ?? null) })
        wake?.()
      })
      // The keep-alive also ends the stream of a device that signed out while nothing was happening.
      const keepAlive = setInterval(() => {
        if (stillSignedIn()) stream.write(': keep-alive\n\n').catch(() => {})
        else wake?.()
      }, KEEP_ALIVE_MS)
      stream.onAbort(() => wake?.())
      try {
        while (!stream.aborted && stillSignedIn()) {
          const next = queue.shift()
          if (next) await stream.writeSSE(next)
          else await new Promise<void>((resolve) => (wake = resolve))
        }
      } finally {
        clearInterval(keepAlive)
        stop()
      }
    })
  })

  app.get('/media/track/:id', async (c) => {
    const response = await serveMedia(coreRequest(c, `${MEDIA_SCHEME}://track/${encodeURIComponent(c.req.param('id'))}`))
    // A cached list from before playback failed could clear the player's missing-file warning.
    if (response.status === 404) onMissingFile()
    return response
  })
  const coverKinds: Record<string, (request: Request) => Promise<Response>> = {
    local: serveArtwork,
    thumb: serveThumbnail,
    preview: servePreview
  }
  // Remote previews hold a full download in memory. Local thumbnails are generated one at
  // a time and mostly served from disk, so allow a whole grid to request them together.
  const previews = concurrencyLimit(8)
  const thumbnails = concurrencyLimit(128)
  app.use('/art/:kind/:id', (c, next) => {
    const kind = c.req.param('kind')
    if (kind === 'preview') return previews(c, next)
    if (kind === 'thumb') return thumbnails(c, next)
    return next()
  })
  app.get('/art/:kind/:id', async (c) => {
    const kind = c.req.param('kind')
    if (!Object.hasOwn(coverKinds, kind)) return new Response(null, { status: 404 })
    return coverKinds[kind](coreRequest(c, `${ARTWORK_SCHEME}://${kind}/${encodeURIComponent(c.req.param('id'))}`))
  })

  // The web app is open to anyone, since it's the page that signs in. Its scripts, styles and fonts have a hash of
  // their contents in their names, so browsers keep them for good. The page itself is always checked again, so an
  // updated server's page is picked up straight away.
  if (webDir) {
    app.get(
      '/assets/*',
      serveStatic({ root: webDir, onFound: (_path, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable') })
    )
    app.get('/', serveStatic({ root: webDir, path: WEB_PAGE, onFound: (_path, c) => c.header('Cache-Control', 'no-cache') }))
    // The icons and manifest a phone uses for a home screen shortcut keep their names, so they're checked daily.
    const daily = { onFound: (_path: string, c: Context) => c.header('Cache-Control', 'public, max-age=86400') }
    app.get('/icons/*', serveStatic({ root: webDir, ...daily }))
    app.get('/manifest.webmanifest', serveStatic({ root: webDir, ...daily }))
  }

  app.notFound((c) => c.json({ error: 'Not found' }, 404))
  return app
}
