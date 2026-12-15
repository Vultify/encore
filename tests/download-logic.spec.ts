import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mock } from 'node:test'
import { expect, test } from '@playwright/test'
import { setCoreHost } from '../src/core/host'
import { fetchImage, lookupJson } from '../src/core/identify/download'
import { testCoreHost } from './fixtures/core-host'

const apple = 'https://is1-ssl.mzstatic.com/cover.jpg'
const archive = 'https://coverartarchive.org/release-group/example/front-250'
const headers = { 'Content-Type': 'image/jpeg' }

test('artwork checks the initial URL and every redirect before making a request', async () => {
  const seen: string[] = []
  for (const target of [
    'http://is1-ssl.mzstatic.com/a', 'https://mzstatic.com.example.org/a', 'https://user@coverartarchive.org/a',
    'https://coverartarchive.org:8443/a', 'https://archive.org/download/a', 'file:///cover.jpg', 'http://127.0.0.1/a'
  ]) {
    seen.length = 0
    setCoreHost(testCoreHost(async (url, init) => {
      seen.push(String(url))
      expect(init?.redirect).toBe('manual')
      return new Response(null, { status: 307, headers: { Location: seen.length === 1 ? '/next' : target } })
    }))
    expect(await fetchImage(target)).toBeNull()
    expect(seen).toEqual([])
    expect(await fetchImage(apple)).toBeNull()
    expect(seen).toEqual([apple, new URL('/next', apple).href])
  }
})

test('archive redirects share a deadline and stop after five hops', async () => {
  const targets = [
    'https://archive.org/download/mbid-example/image.jpg',
    'https://ia800403.us.archive.org/6/items/mbid-example/image.jpg',
    'https://dn711006.ca.archive.org/0/items/mbid-example/image.jpg'
  ]
  const signals = new Set<AbortSignal>()
  const seen: string[] = []
  setCoreHost(testCoreHost(async (url, init) => {
    signals.add(init!.signal!)
    seen.push(String(url))
    const next = targets[seen.length - 1]
    return next ? Response.redirect(next, 302) : new Response('cover', { headers })
  }))
  expect((await fetchImage(archive))?.data).toEqual(new TextEncoder().encode('cover'))
  expect(seen).toEqual([archive, ...targets])
  expect(signals.size).toBe(1)

  let count = 0
  setCoreHost(testCoreHost(async () => {
    count++
    return Response.redirect(archive, 308)
  }))
  expect(await fetchImage(archive)).toBeNull()
  expect(count).toBe(6)
})

test('artwork rejects non-images, oversized headers and decoded bytes beyond the limit without waiting for EOF', async () => {
  const limit = 10 * 1024 * 1024
  for (const [type, length, bytes] of [
    ['image/svg+xml', '10', 0], ['image/png', String(limit + 1), 0], ['image/jpeg', '20', limit + 1]
  ] as const) {
    let cancelled = false
    setCoreHost(testCoreHost(async () => new Response(new ReadableStream({
      start(controller) {
        if (bytes) controller.enqueue(new Uint8Array(bytes))
      },
      cancel() { cancelled = true }
    }), { headers: { 'Content-Type': type, 'Content-Length': length } })))
    expect(await fetchImage(apple)).toBeNull()
    expect(cancelled).toBe(true)
  }
  setCoreHost(testCoreHost(async () => new Response(new Uint8Array(limit), { headers })))
  expect((await fetchImage(apple))?.data.length).toBe(limit)
})

test('a timeout interrupts a stalled body and never accepts partial JSON or artwork', async () => {
  for (const image of [true, false]) {
    const deadline = new AbortController()
    const timeout = mock.method(AbortSignal, 'timeout', () => deadline.signal)
    let cancelled = false
    try {
      setCoreHost(testCoreHost(async (_url, init) => {
        expect(init?.signal).toBe(deadline.signal)
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{}'))
            setImmediate(() => deadline.abort())
          },
          cancel() { cancelled = true }
        }), { headers })
      }))
      if (image) expect(await fetchImage(apple)).toBeNull()
      else await expect(lookupJson('https://example.org')).rejects.toThrow()
      expect(cancelled).toBe(true)
    } finally {
      timeout.mock.restore()
    }
  }
})

test('a real chunked catalog response stops at the limit and a POST redirect never reaches its destination', async () => {
  const seen: string[] = []
  let closed = false
  const service = createServer((req, res) => {
    seen.push(req.url!)
    if (req.url === '/large') {
      res.on('close', () => { closed = true })
      res.write(Buffer.alloc(4 * 1024 * 1024))
      res.write('!')
    } else if (req.url === '/redirect') res.writeHead(307, { Location: '/other' }).end()
    else res.end('{}')
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  try {
    const origin = `http://127.0.0.1:${(service.address() as AddressInfo).port}`
    setCoreHost(testCoreHost(fetch))
    await expect(lookupJson(origin + '/large')).rejects.toThrow('Download too large')
    await expect.poll(() => closed).toBe(true)
    await expect(lookupJson(origin + '/redirect', { method: 'POST', body: 'test' })).rejects.toThrow()
    expect(seen).toEqual(['/large', '/redirect'])
  } finally {
    service.close()
    service.closeAllConnections()
  }
})
