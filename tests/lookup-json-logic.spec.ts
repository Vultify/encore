import { expect, test } from '@playwright/test'
import { setCoreHost } from '../src/core/host'
import { soundConnection } from '../src/core/identify/acoustidLink'
import { LookupError } from '../src/core/identify/candidates'
import { searchSongs } from '../src/core/identify/itunes'
import { testCoreHost } from './fixtures/core-host'

test('a truncated catalog reply reports a lookup failure instead of marking the search complete', async () => {
  setCoreHost(testCoreHost(async () => new Response('{"results":[')))
  await expect(searchSongs('Numb')).rejects.toBeInstanceOf(LookupError)
})

test('an interrupted AcoustID reply keeps the key until the service explicitly rejects it', async () => {
  let key: string | null = 'test-key'
  let interrupted = true
  setCoreHost({
    ...testCoreHost(async () => {
      if (interrupted) return new Response(new ReadableStream({ start: (controller) => controller.error(new Error('Connection lost')) }))
      return Response.json({ status: 'error', error: { code: 6 } }, { status: 403 })
    }),
    soundKey: () => key,
    soundKeyFromConnecting: () => true,
    saveSoundKey: (value) => {
      key = value
      return true
    }
  })
  expect(await soundConnection()).toEqual({ state: 'connected' })
  expect(key).toBe('test-key')
  interrupted = false
  expect(await soundConnection()).toEqual({ state: 'off', reason: 'disconnected' })
  expect(key).toBeNull()
})
