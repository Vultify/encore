import { Channels, type Track } from '../../src/shared/api'
import { needsIdentifying } from '../../src/shared/identify'
import { identify, identifying, stopIdentify } from '../../src/core/identify/identify'
import { saveFound } from '../../src/core/identify/saved'
import type { Events } from './events'

// After a lookup fails, like with no internet, the songs still waiting are tried again this much later.
const RETRY_MS = 15 * 60_000

export interface AutoIdentifyOptions {
  events: Events
  // The server setting, read each time so switching it on or off takes effect straight away.
  enabled: () => boolean
  retryMs?: number
}

// With "Identify new songs automatically" on, Encore Server looks up new songs missing an album or cover by itself,
// even with no browser open. Their matches are saved for review rather than applied, and sent to any browser
// that's open. A lookup someone starts from a browser goes first: the server's own run stops after the song it's on
// and carries on once that lookup ends.
export function createAutoIdentify({ events, enabled, retryMs = RETRY_MS }: AutoIdentifyOptions) {
  const waiting = new Set<number>()
  let running: Promise<void> | null = null
  // How many lookups from browsers are going on, which the server waits for.
  let givingWay = 0
  let retry: ReturnType<typeof setTimeout> | null = null

  function next(): void {
    if (running || givingWay > 0 || waiting.size === 0 || identifying() || !enabled()) return
    let failed = false
    running = identify([...waiting], {
      onResult: (result) => {
        waiting.delete(result.trackId)
        try {
          const saved = saveFound(result)
          if (saved) events.send(Channels.identifyFound, saved)
        } catch (error) {
          // A song removed from the library mid-lookup can't be saved, which only matters for that song.
          console.error('Saving a match failed:', error instanceof Error ? error.message : error)
        }
      },
      onProgress: ({ error }) => {
        if (error) failed = true
      }
    })
      .catch(() => {
        failed = true
      })
      .finally(() => {
        running = null
        if (failed && waiting.size > 0) {
          retry ??= setTimeout(() => {
            retry = null
            next()
          }, retryMs)
        } else next()
      })
  }

  return {
    // Songs just added to the library. Only ones missing an album or cover are looked up.
    add(tracks: Track[]): void {
      if (!enabled()) return
      needsIdentifying(tracks).forEach((id) => waiting.add(id))
      next()
    },
    // Switching the setting off drops the songs still waiting and stops after the current one.
    turnedOff(): void {
      waiting.clear()
      if (running) stopIdentify()
    },
    async giveWay<T>(work: () => Promise<T>): Promise<T> {
      givingWay += 1
      try {
        if (running) {
          stopIdentify()
          await running
        }
        return await work()
      } finally {
        givingWay -= 1
        next()
      }
    },
    close(): void {
      if (retry) clearTimeout(retry)
      retry = null
      waiting.clear()
      if (running) stopIdentify()
    }
  }
}

export type AutoIdentify = ReturnType<typeof createAutoIdentify>
