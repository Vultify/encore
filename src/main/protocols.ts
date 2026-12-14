import { protocol } from 'electron'
import { ARTWORK_SCHEME, MEDIA_SCHEME } from '../shared/api'
import { serveArtwork, serveThumbnail } from '../core/library/artwork'
import { serveMedia } from '../core/library/media'
import { servePreview } from '../core/identify/identify'
import type { ServerClient } from './server'

// Electron only takes this list once, before the app is ready, so every private scheme is declared here.
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: ARTWORK_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
  ])
}

const COVER_KINDS = new Set(['local', 'thumb', 'preview'])
// One name after the slash, like a cover's file name or a match's id.
const SINGLE_NAME = /^\/[A-Za-z0-9._-]+$/

// encore-art://local/<id> is saved cover art and encore-art://thumb/<id> a small copy of it.
// encore-art://preview/<id> is a match's cover while reviewing. On an Encore Server's library, each is fetched from
// the same place on the server: /art/local/<id>, /art/thumb/<id>, /art/preview/<id> and /media/track/<id>. Which
// library answers is decided for each request, since Encore can switch libraries while it runs.
export function handleProtocols(currentServer: () => ServerClient | null): void {
  // Only the shapes the interface asks for are passed on to a server, so a made-up address can't reach anything else.
  const notFound = (): Response => new Response(null, { status: 404 })
  protocol.handle(ARTWORK_SCHEME, (request) => {
    const { host, pathname } = new URL(request.url)
    const client = currentServer()
    if (client) return COVER_KINDS.has(host) && SINGLE_NAME.test(pathname) ? client.file(`/art/${host}${pathname}`, request) : notFound()
    if (host === 'preview') return servePreview(request)
    if (host === 'thumb') return serveThumbnail(request)
    return serveArtwork(request)
  })
  protocol.handle(MEDIA_SCHEME, (request) => {
    const client = currentServer()
    if (!client) return serveMedia(request)
    const { host, pathname } = new URL(request.url)
    return host === 'track' && /^\/\d+$/.test(pathname) ? client.file(`/media/track${pathname}`, request) : notFound()
  })
}
