// All signed-in devices see the same library. Expiry alone never wakes the NAS.
const MAX_AGE_MS = 60_000

export function createMissingCheck(check: () => Promise<number[]>, now = () => performance.now()) {
  let cached: { ids: number[]; expires: number } | null = null
  let running: Promise<number[]> | null = null
  let invalidated = false
  let requested = false

  async function refresh(): Promise<number[]> {
    // Only repeat a stale pass if someone asked after the library changed. Continuous
    // watcher activity alone mustn't keep a slow check running indefinitely.
    let ids: number[]
    do {
      requested = invalidated = false
      ids = await check()
    } while (requested)
    if (!invalidated) cached = { ids, expires: now() + MAX_AGE_MS }
    return ids
  }

  return {
    read(): Promise<number[]> {
      if (cached && now() < cached.expires) return Promise.resolve(cached.ids)
      if (running && invalidated) requested = true
      running ??= refresh().finally(() => { running = null })
      return running
    },
    invalidate(): void {
      cached = null
      invalidated = true
    }
  }
}
