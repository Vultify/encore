import { EventEmitter, once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

// A song as Apple's search returns it, minus the fields Encore ignores.
export interface CatalogSong {
  trackId: number
  trackName: string
  artistId?: number
  artistName: string
  collectionName: string
  collectionArtistName?: string
  trackNumber: number
  discNumber?: number
  releaseDate: string
  trackTimeMillis: number
}

// An artist's full song list, which Apple returns from a lookup by artist number.
export interface CatalogArtist {
  artistId: number
  artistName: string
  songs: CatalogSong[]
}

export interface LookupServer {
  url: string
  // Where the AcoustID and Cover Art Archive stand-ins answer.
  acoustidUrl: string
  coverArtUrl: string
  // Every song search term Encore sent, in order.
  terms: string[]
  nextSearchReply: () => Promise<void>
  // Every artist number Encore looked up, in order.
  artistLookups: number[]
  // Every sound lookup Encore sent to AcoustID, exactly as received, with the person's key from its header as user.
  soundLookups: Record<string, string>[]
  nextSoundReply: () => Promise<void>
  // Connecting to AcoustID: every key handed out, its state, which tests change to approve or turn it down, and the
  // device names Encore sent.
  links: { key: string; state: string; device: string }[]
  close: () => Promise<void>
}

// Stands in for Apple's catalog, AcoustID, and the Cover Art Archive. A song search returns every song listed under
// a key found in the term. An artist search finds artists by name, and a lookup returns an artist's songs.
// A sound lookup answers with the given AcoustID answer, an invalid application key error for the app key "bad-app",
// or an invalid user key error for a person's key "bad-key" or one that isn't approved. Asking to connect hands
// out a key and code, and the key's state is whatever the test sets.
// Any /art/ or /release-group/ path returns a cover.
export async function startLookupServer(
  catalog: Record<string, CatalogSong[]>,
  artists: CatalogArtist[] = [],
  soundAnswer: object = { status: 'ok', results: [] }
): Promise<LookupServer> {
  const cover = readFileSync('resources/icon.png')
  const terms: string[] = []
  const artistLookups: number[] = []
  const replies = new EventEmitter()
  const soundLookups: Record<string, string>[] = []
  const links: { key: string; state: string; device: string }[] = []
  const readBody = (request: import('node:http').IncomingMessage): Promise<Record<string, string>> =>
    new Promise((resolve) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => resolve(Object.fromEntries(new URLSearchParams(body))))
    })
  const approved = (key: string | undefined): boolean =>
    !!key && key !== 'bad-key' && (links.find((link) => link.key === key)?.state ?? 'approved') === 'approved'
  let origin = ''

  const asResults = (songs: object[]): string => JSON.stringify({ resultCount: songs.length, results: songs })
  const withArtwork = (song: CatalogSong): object => ({
    wrapperType: 'track',
    kind: 'song',
    ...song,
    artworkUrl100: `${origin}/art/${song.trackId}/100x100bb.png`
  })

  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', origin)
    const json = { 'Content-Type': 'text/javascript; charset=utf-8' }

    if (url.pathname.startsWith('/release-group/')) {
      // The Cover Art Archive redirects to the actual image.
      response.writeHead(307, { Location: '/art/cover.png' }).end()
    } else if (url.pathname.startsWith('/art/')) {
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(cover)
    } else if (url.pathname === '/v2/lookup' && request.method === 'POST') {
      void readBody(request).then((sent) => {
        const user = request.headers['acoustid-user-key'] as string | undefined
        soundLookups.push({ ...sent, ...(user && { user }) })
        const answer =
          sent.client === 'bad-app'
            ? { status: 'error', error: { code: 4, message: 'invalid API key' } }
            : !approved(user)
              ? { status: 'error', error: { code: 6, message: 'invalid user API key' } }
              : soundAnswer
        response.once('finish', () => replies.emit('sound'))
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer))
      })
    } else if (url.pathname === '/v2/user/request_link' && request.method === 'POST') {
      void readBody(request).then((sent) => {
        const key = `Linked${links.length + 1}Key`
        const code = `CODE-${links.length + 1}`
        links.push({ key, state: 'pending', device: sent.device ?? '' })
        const expires = new Date(Date.now() + 15 * 60_000).toISOString()
        const link = { code, url: `https://acoustid.org/link?code=${code}`, expires }
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'ok', user: { apikey: key, link } }))
      })
    } else if (url.pathname === '/v2/user/link_status' && request.method === 'POST') {
      void readBody(request).then((sent) => {
        const state = links.find((link) => link.key === sent.user)?.state ?? 'unknown'
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'ok', key: { state } }))
      })
    } else if (url.pathname === '/lookup') {
      const id = Number(url.searchParams.get('id'))
      artistLookups.push(id)
      const artist = artists.find((candidate) => candidate.artistId === id)
      const found = artist ? [{ wrapperType: 'artist', artistId: id, artistName: artist.artistName }, ...artist.songs.map(withArtwork)] : []
      response.writeHead(200, json).end(asResults(found))
    } else if (url.pathname === '/search' && url.searchParams.get('entity') === 'musicArtist') {
      const term = (url.searchParams.get('term') ?? '').toLowerCase()
      const found = artists
        .filter((artist) => term.includes(artist.artistName.toLowerCase()))
        .map(({ artistId, artistName }) => ({ wrapperType: 'artist', artistId, artistName }))
      response.writeHead(200, json).end(asResults(found))
    } else if (url.pathname === '/search') {
      const term = url.searchParams.get('term') ?? ''
      terms.push(term)
      const found = Object.entries(catalog)
        .filter(([key]) => term.toLowerCase().includes(key))
        .flatMap(([, songs]) => songs.map(withArtwork))
      response.once('finish', () => replies.emit('search'))
      response.writeHead(200, json).end(asResults(found))
    } else {
      response.writeHead(404).end()
    }
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url: `${origin}/search`,
    acoustidUrl: `${origin}/v2/lookup`,
    coverArtUrl: origin,
    terms,
    nextSearchReply: async () => {
      await once(replies, 'search')
    },
    artistLookups,
    soundLookups,
    nextSoundReply: async () => {
      await once(replies, 'sound')
    },
    links,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  }
}
