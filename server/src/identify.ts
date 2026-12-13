import { Channels, type Track } from '../../src/shared/api'
import { needsIdentifying } from '../../src/shared/identify'
import { trackById } from '../../src/core/library/database'
import { identify, identifying, stopIdentify } from '../../src/core/identify/identify'
import { saveFound } from '../../src/core/identify/saved'
import type { Events } from './events'

// After a lookup fails, like with no internet, the songs still waiting are tried again this much later.
const RETRY_MS = 15 * 60_000

export interface AutoIdentifyOptions {
  events: Events
  // The server setting, read each time so switching it on or off takes effect straight away.
  enabled: () => boolean
  // Where the songs waiting to be looked up are kept, so a restart doesn't lose them.
  queue: { load: () => number[]; save: (ids: number[]) => void }
  retryMs?: number
}

// With "Identify new songs automatically" on, Encore Server looks up new songs missing an album or cover by itself,
// even with no browser open. Their matches are saved for review rather than applied, and sent to any browser
// that's open. A lookup someone starts from a browser goes first: the server's own run stops after the song it's on
// and carries on once that lookup ends.
export function createAutoIdentify({ events, enabled, queue, retryMs = RETRY_MS }: AutoIdentifyOptions) {
  const waiting = new Set<number>(queue.load())
  const remember = (): void => queue.save([...waiting])
  // The last failure logged, so a long outage is logged once rather than on every retry.
  let lastFailure: string | null = null
  let running: Promise<void> | null = null
  // How many lookups from browsers are going on, which the server waits for.
  let givingWay = 0
  // Counts Stop presses, so a browser lookup stopped while it waited its turn never starts.
  let stops = 0
  let retry: ReturnType<typeof setTimeout> | null = null

  // Songs can change while they wait, like when a browser lookup gets to them first, so each run starts with only
  // the ones that still need it.
  function stillNeeded(): number[] {
    const tracks = [...waiting].flatMap((id) => trackById(id) ?? [])
    const needed = needsIdentifying(tracks)
    waiting.clear()
    needed.forEach((id) => waiting.add(id))
    remember()
    return needed
  }

  function next(): void {
    if (running || givingWay > 0 || identifying() || !enabled()) return
    const ids = stillNeeded()
    if (ids.length === 0) return
    let failure: string | null = null
    running = identify(ids, {
      onResult: (result) => {
        waiting.delete(result.trackId)
        remember()
        lastFailure = null
        try {
          const saved = saveFound(result)
          if (saved) events.send(Channels.identifyFound, saved)
        } catch (error) {
          // A song removed from the library mid-lookup can't be saved, which only matters for that song.
          console.error('Saving a match failed:', error instanceof Error ? error.message : error)
        }
      },
      onProgress: ({ error }) => {
        if (error) failure = error
      }
    })
      .catch((error: unknown) => {
        failure = error instanceof Error ? error.message : String(error)
      })
      .finally(() => {
        running = null
        if (failure !== null) failed(ids, failure)
        else next()
      })
  }

  // A run stops at the first song it can't look up. Every lookup error is about the service rather than the song (no
  // internet, Apple not answering, a broken AcoustID key), so nothing is given up on. That song goes to the back of
  // the line, so one that needs a broken service doesn't hold up the others, and everything is tried again later.
  function failed(ids: number[], reason: string): void {
    const stuck = ids.find((id) => waiting.has(id))
    if (stuck !== undefined) {
      waiting.delete(stuck)
      waiting.add(stuck)
      remember()
    }
    if (reason !== lastFailure) console.error(`Identifying new songs failed, trying again later: ${reason}`)
    lastFailure = reason
    if (waiting.size > 0) {
      retry ??= setTimeout(() => {
        retry = null
        next()
      }, retryMs)
    }
  }

  return {
    // Songs just added to the library. Only ones missing an album or cover are looked up.
    add(tracks: Track[]): void {
      if (!enabled()) return
      needsIdentifying(tracks).forEach((id) => waiting.add(id))
      remember()
      next()
    },
    // Switching the setting off drops the songs still waiting and stops after the current one.
    turnedOff(): void {
      waiting.clear()
      remember()
      if (running) stopIdentify()
    },
    // Picks up songs a restart left waiting.
    resume(): void {
      next()
    },
    // A browser's lookup, run once the server's own has stopped. Returns nothing if Stop was pressed meanwhile.
    async giveWay<T>(work: () => Promise<T>): Promise<T | undefined> {
      givingWay += 1
      const stopsBefore = stops
      try {
        if (running) {
          stopIdentify()
          await running
        }
        if (stops !== stopsBefore) return undefined
        return await work()
      } finally {
        givingWay -= 1
        next()
      }
    },
    // Stop from a browser, which also covers a lookup still waiting its turn.
    stop(): void {
      stops += 1
      stopIdentify()
    },
    // The waiting songs stay saved for the next start.
    close(): void {
      if (retry) clearTimeout(retry)
      retry = null
      if (running) stopIdentify()
    }
  }
}

export type AutoIdentify = ReturnType<typeof createAutoIdentify>
