import { expect, test } from '@playwright/test'
import { createMissingCheck } from '../server/src/missing'

test('devices share a slow check and reuse it for a minute after it completes', async () => {
  let time = 0
  let calls = 0
  const missing = createMissingCheck(async () => [++calls], () => time)
  const first = missing.read()
  time = 90_000
  expect(await Promise.all([first, missing.read()])).toEqual([[1], [1]])
  time += 59_999
  expect(await missing.read()).toEqual([1])
  time++
  expect(await missing.read()).toEqual([2])
})

test('a scan during a file check replaces the stale result for all waiting devices', async () => {
  let calls = 0
  const missing = createMissingCheck(async () => [++calls])
  const first = missing.read()
  missing.invalidate()
  const second = missing.read()
  expect(calls).toBe(1)
  expect(await Promise.all([first, second])).toEqual([[2], [2]])
  expect(await missing.read()).toEqual([2])
})

test('a failed check can be retried immediately', async () => {
  let calls = 0
  const missing = createMissingCheck(async () => {
    if (++calls === 1) throw new Error('Check failed')
    return []
  })
  await expect(missing.read()).rejects.toThrow('Check failed')
  expect(await missing.read()).toEqual([])
})

test('a watcher change alone never starts another pass or leaves the stale result cached', async () => {
  let calls = 0
  const missing = createMissingCheck(async () => [++calls])
  const first = missing.read()
  missing.invalidate()
  expect(await first).toEqual([1])
  expect(await missing.read()).toEqual([2])
})
