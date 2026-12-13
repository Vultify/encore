import { Channels, type Track } from '../../src/shared/api'
import { needsIdentifying } from '../../src/shared/identify'
import { trackById } from '../../src/core/library/database'
import { identify, identifying, stopIdentify } from '../../src/core/identify/identify'
import { saveFound } from '../../src/core/identify/saved'
import type { Events } from './events'

// After a lookup fails, like with no internet, the songs still waiting are tried again this much later.
const RETRY_MS = 15 * 60_000
// What the core reports for an error that isn't about a lookup service, which can come from the song itself.
const SONG_ERROR = "Couldn't look songs up."
// A song that keeps failing on its own is given up on after this many tries. It can still be identified from a browser.
const MOST_SONG_TRIES = 3

// The waiting songs in order, one stored row each, so finishing a song in a big batch only removes its own row.
export interface IdentifyQueue {
  load: () => number[]
  add: (ids: number[]) => void
  remove: (ids: number[]) => void
  moveToBack: (id: number) => void
}

export interface AutoIdentifyOptions {
  events: Events
  // The server setting, read each time so switching it on or off takes effect straight away.
  enabled: () => boolean
  // Where the songs waiting to be looked up are kept, so a restart doesn't lose them.
  queue: IdentifyQueue
  retryMs?: number
}

// With "Identify new songs automatically" on, Encore Server looks up new songs missing an album or cover by itself,
// even with no browser open. Their matches are saved for review rather than applied, and sent to any browser
// that's open. A lookup someone starts from a browser goes first: the server's own run stops after the song it's on
// and carries on once that lookup ends.
export function createAutoIdentify({ events, enabled, queue, retryMs = RETRY_MS }: AutoIdentifyOptions) {
  const waiting = new Set<number>(queue.load())
  const songTries = new Map<number, number>()
  const forget = (ids: number[]): void => {
    ids.forEach((id) => waiting.delete(id))
    if (ids.length > 0) queue.remove(ids)
  }
  // The last failure logged, so a long outage is logged once rather than on every retry.
  let lastFailure: string | null = null
  let running: Promise<void> | null = null
  // How many lookups from browsers are going on, which the server waits for.
  let givingWay = 0
  // How many browser lookups are running right now, and a count of Stop presses that came while none was, so a
  // browser lookup stopped while it waited its turn never starts.
  let browserRuns = 0
  let stops = 0
  let retry: ReturnType<typeof setTimeout> | null = null

  // Songs can change while they wait, like when a browser lookup gets to them first, so each run starts with only
  // the ones that still need it.
  function stillNeeded(): number[] {
    const tracks = [...waiting].flatMap((id) => trackById(id) ?? [])
    const needed = new Set(needsIdentifying(tracks))
    forget([...waiting].filter((id) => !needed.has(id)))
    return [...waiting]
  }

  function next(): void {
    if (running || givingWay > 0 || identifying() || !enabled()) return
    const ids = stillNeeded()
    if (ids.length === 0) return
    let failure: string | null = null
    running = identify(ids, {
      onResult: (result) => {
        forget([result.trackId])
        songTries.delete(result.trackId)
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

  // A run stops at the first song it can't look up. That song goes to the back of the line, so it can't hold up the
  // others, and everything is tried again later. A lookup service being down (no internet, Apple not answering, a
  // broken AcoustID key) is waited out however long it takes. Any other error may come from the song itself, so after
  // a few of those the song is given up on.
  function failed(ids: number[], reason: string): void {
    const stuck = ids.find((id) => waiting.has(id))
    if (stuck !== undefined) {
      const tries = reason === SONG_ERROR ? (songTries.get(stuck) ?? 0) + 1 : 0
      if (tries >= MOST_SONG_TRIES) {
        songTries.delete(stuck)
        forget([stuck])
        console.error(`Gave up identifying song ${stuck} after ${tries} tries.`)
      } else {
        songTries.set(stuck, tries)
        waiting.delete(stuck)
        waiting.add(stuck)
        queue.moveToBack(stuck)
      }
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
      const ids = needsIdentifying(tracks).filter((id) => !waiting.has(id))
      ids.forEach((id) => waiting.add(id))
      if (ids.length > 0) queue.add(ids)
      next()
    },
    // Switching the setting off drops the songs still waiting and stops after the current one.
    turnedOff(): void {
      forget([...waiting])
      songTries.clear()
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
        browserRuns += 1
        try {
          return await work()
        } finally {
          browserRuns -= 1
        }
      } finally {
        givingWay -= 1
        next()
      }
    },
    // Stop from a browser ends the lookup running now. Only when none is running does it cancel one still waiting its
    // turn, since that's the lookup the Stop was meant for.
    stop(): void {
      if (browserRuns === 0) stops += 1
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
