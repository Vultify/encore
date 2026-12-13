import { existsSync } from 'node:fs'
import { Channels, type IdentifyResult, type Track } from '../../src/shared/api'
import { needsIdentifying } from '../../src/shared/identify'
import type { Reply } from '../../src/core/handlers'
import { trackById } from '../../src/core/library/database'
import { identify, SONG_LOOKUP_ERROR, stopIdentify } from '../../src/core/identify/identify'
import { saveFound } from '../../src/core/identify/saved'
import type { Events } from './events'

// After a lookup service fails, like with no internet, the new songs still waiting are tried again this much later.
const RETRY_MS = 15 * 60_000
// After a song fails on its own, this long passes before the next try, so a passing problem has time to clear.
const SONG_RETRY_MS = 60_000
// A new song that keeps failing on its own is given up on after this many tries. It can still be identified from a
// browser.
const MOST_SONG_TRIES = 3

// The new songs waiting to be looked up, in order, one stored row each so a restart doesn't lose them.
export interface IdentifyQueue {
  load: () => number[]
  add: (ids: number[]) => void
  remove: (ids: number[]) => void
  moveToBack: (id: number) => void
}

export interface IdentifierOptions {
  events: Events
  // Whether the server looks up new songs by itself, read each time so switching it takes effect straight away.
  enabled: () => boolean
  queue: IdentifyQueue
  retryMs?: number
  songRetryMs?: number
}

// A lookup someone asked for from a browser.
interface Request {
  ids: number[]
  reply: Reply
  finished: (error?: unknown) => void
}

// Every song lookup on Encore Server goes through one line, worked through one at a time. Lookups asked for from a
// browser go first. New songs, with "Identify new songs automatically" on, are looked up after them, even with no
// browser open. Every match found is saved in the library until it's picked or skipped, so it waits for review in
// any browser, after a reload or a restart too.
export function createIdentifier({ events, enabled, queue, retryMs = RETRY_MS, songRetryMs = SONG_RETRY_MS }: IdentifierOptions) {
  const requests: Request[] = []
  const newSongs = new Set<number>(queue.load())
  // Failed tries per song, kept in memory only, so a restart gives a failing song a few more tries.
  const songTries = new Map<number, number>()
  // What's being looked up right now, so a browser's request can cut in and Stop only ends a browser's lookup.
  let current: 'request' | 'new songs' | null = null
  let working = false
  let closed = false
  // Set while waiting out a lookup service that's down. New songs wait for it, and requests from browsers don't.
  let retry: ReturnType<typeof setTimeout> | null = null
  // The last failure logged, so a long outage is logged once rather than on every retry.
  let lastFailure: string | null = null

  const forget = (ids: number[]): void => {
    ids.forEach((id) => newSongs.delete(id))
    if (ids.length > 0) queue.remove(ids)
  }

  // Keeps a match and returns what the browser is sent. Saving can only fail for a song removed mid-lookup.
  function keep(result: IdentifyResult): IdentifyResult | null {
    try {
      return saveFound(result)
    } catch (error) {
      console.error('Saving a match failed:', error instanceof Error ? error.message : error)
      return null
    }
  }

  function start(): void {
    if (!working && !closed) void work()
  }

  async function work(): Promise<void> {
    working = true
    try {
      while (!closed) {
        const request = requests.shift()
        if (request) await lookUp(request)
        // A browser's request that came in while the last new song was failing still goes ahead now.
        else if (!(await lookUpNewSongs()) && requests.length === 0) break
      }
    } catch (error) {
      // Something like a database error outside a lookup. The new songs wait for the next scan or restart, and
      // browsers waiting their turn are answered rather than left hanging.
      console.error('Identifying songs stopped:', error instanceof Error ? error.message : error)
      requests.splice(0).forEach((request) => request.finished(error))
    } finally {
      working = false
    }
  }

  async function lookUp(request: Request): Promise<void> {
    current = 'request'
    try {
      await identify(request.ids, {
        onResult: (result) => {
          // A new song looked up for a browser doesn't need looking up again.
          if (newSongs.has(result.trackId)) forget([result.trackId])
          songTries.delete(result.trackId)
          keep(result)
          request.reply(Channels.identifyResult, result)
        },
        onProgress: (progress) => request.reply(Channels.identifyProgress, progress)
      })
      request.finished()
    } catch (error) {
      request.finished(error)
    } finally {
      current = null
    }
  }

  // Looks up the new songs waiting, until a browser's request cuts in. Returns whether there's more to do now.
  async function lookUpNewSongs(): Promise<boolean> {
    if (!enabled() || retry) return false
    // Songs can change while they wait, like when someone identifies them from a browser first, or their file goes.
    const tracks = [...newSongs].flatMap((id) => trackById(id) ?? [])
    const gone = new Set(tracks.filter((track) => !existsSync(track.path)).map((track) => track.id))
    const needed = new Set(needsIdentifying(tracks, gone))
    forget([...newSongs].filter((id) => !needed.has(id)))
    const ids = [...newSongs]
    if (ids.length === 0) return false

    let failure: string | null = null
    current = 'new songs'
    try {
      await identify(ids, {
        onResult: (result) => {
          forget([result.trackId])
          songTries.delete(result.trackId)
          lastFailure = null
          // Switched off while this song was being looked up.
          if (!enabled()) return
          const saved = keep(result)
          if (saved) events.send(Channels.identifyFound, saved)
        },
        onProgress: ({ error }) => {
          if (error) failure = error
        }
      })
    } catch (error) {
      // Anything thrown, rather than reported as a lookup service failing, counts against the song.
      console.error('Identifying a new song failed:', error instanceof Error ? error.message : error)
      failure = SONG_LOOKUP_ERROR
    } finally {
      current = null
    }
    return failure === null || failed(ids, failure)
  }

  // A run stops at the first song it can't look up, which goes to the back of the line, so the others are looked up
  // before it's tried again. A lookup service being down (no internet, Apple not answering, a broken AcoustID key) is waited out
  // however long it takes. Any other error may come from the song itself, so it's tried again a minute later and given
  // up on after a few tries. Returns whether to carry on now.
  function failed(ids: number[], reason: string): boolean {
    const songError = reason === SONG_LOOKUP_ERROR
    const stuck = ids.find((id) => newSongs.has(id))
    if (stuck !== undefined) {
      // An outage isn't the song's fault, so it doesn't count toward giving up, or wipe out tries that did.
      const tries = (songTries.get(stuck) ?? 0) + (songError ? 1 : 0)
      if (songError && tries === 1) console.error(`Identifying song ${stuck} failed, trying it again in a minute.`)
      if (tries >= MOST_SONG_TRIES) {
        songTries.delete(stuck)
        forget([stuck])
        console.error(`Gave up identifying song ${stuck} after ${tries} tries.`)
      } else {
        songTries.set(stuck, tries)
        newSongs.delete(stuck)
        newSongs.add(stuck)
        queue.moveToBack(stuck)
      }
    }
    // Switched off while the run was finishing, so there's nothing to wait for.
    if (!enabled() || newSongs.size === 0) return false
    if (!songError) {
      if (reason !== lastFailure) console.error(`Identifying new songs failed, trying again later: ${reason}`)
      lastFailure = reason
    }
    retry = setTimeout(
      () => {
        retry = null
        start()
      },
      songError ? songRetryMs : retryMs
    )
    return false
  }

  return {
    // Looks songs up for a browser, ahead of the new songs. Answers once they're done, or straight away if stopped.
    request(ids: number[], reply: Reply): Promise<void> {
      // Shutting down, so it's answered as stopped.
      if (closed) return Promise.resolve()
      return new Promise((resolve, reject) => {
        requests.push({ ids, reply, finished: (error) => (error === undefined ? resolve() : reject(error)) })
        // The new songs' run stops after the song it's on and picks up again after.
        if (current === 'new songs') stopIdentify()
        start()
      })
    },
    // Stop from a browser ends the lookups browsers asked for. The server's own carry on.
    stopRequests(): void {
      requests.splice(0).forEach((request) => request.finished())
      if (current === 'request') stopIdentify()
    },
    // Songs just added to the library. Only ones missing an album or cover are looked up.
    add(tracks: Track[]): void {
      if (!enabled()) return
      const ids = needsIdentifying(tracks).filter((id) => !newSongs.has(id))
      ids.forEach((id) => newSongs.add(id))
      if (ids.length > 0) queue.add(ids)
      start()
    },
    // Switching the setting off drops the new songs still waiting and stops after the current one.
    turnedOff(): void {
      forget([...newSongs])
      songTries.clear()
      // A wait for an outage starts over too, so songs added once it's back on aren't held up by an old one.
      if (retry) clearTimeout(retry)
      retry = null
      lastFailure = null
      if (current === 'new songs') stopIdentify()
    },
    // Picks up new songs a restart left waiting.
    resume: start,
    // The new songs waiting stay saved for the next start.
    close(): void {
      closed = true
      requests.splice(0).forEach((request) => request.finished())
      if (retry) clearTimeout(retry)
      retry = null
      if (current) stopIdentify()
    }
  }
}
