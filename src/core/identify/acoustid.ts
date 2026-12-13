import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { LookupError, remember, type FoundCandidate } from './candidates'
import { candidatesFromAcoustId, type AcoustIdAnswer } from './soundMatch'
import { coreHost } from '../host'
import { ACOUSTID_LOOKUP_URL, APP_KEY } from './acoustidKeys'

const run = promisify(execFile)

// Tests point this at a stand-in so they never depend on the Cover Art Archive.
const COVER_ART_URL = process.env.ENCORE_COVERART_URL ?? 'https://coverartarchive.org'
// AcoustID allows three lookups a second.
const REQUEST_GAP_MS = 400
// Two minutes of a song is plenty to recognize it, and keeps fingerprinting quick.
const LISTEN_SECONDS = 120
const FINGERPRINT_TIMEOUT_MS = 30_000
// AcoustID's error codes for Encore's own key, and for the person's key being wrong, disconnected, or missing.
const INVALID_APP_KEY = 4
const INVALID_USER_KEY = 6
const USER_KEY_REQUIRED = 21

let lastRequest = 0
async function waitTurn(): Promise<void> {
  const wait = lastRequest + REQUEST_GAP_MS - Date.now()
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  lastRequest = Date.now()
}

// Listens to the song with Chromaprint and returns its fingerprint. Nothing leaves the computer here.
async function fingerprint(path: string): Promise<{ duration: number; fingerprint: string } | null> {
  try {
    const { stdout } = await run(coreHost().fpcalcPath, ['-json', '-length', String(LISTEN_SECONDS), path], {
      timeout: FINGERPRINT_TIMEOUT_MS,
      windowsHide: true
    })
    const print = JSON.parse(stdout) as { duration?: number; fingerprint?: string }
    return print.fingerprint && print.duration ? { duration: print.duration, fingerprint: print.fingerprint } : null
  } catch {
    return null
  }
}

// Recognizes a song by its sound: makes its fingerprint, sends only that to AcoustID, and ranks the releases
// it's on. Returns nothing when Encore isn't connected to AcoustID, the song can't be fingerprinted, or AcoustID doesn't
// know it.
export async function matchBySound(path: string, songLength: number | null): Promise<FoundCandidate[]> {
  // Read once, so disconnecting while a song is fingerprinted can't send an empty key.
  const user = coreHost().soundKey()
  if (!user) return []
  const print = await fingerprint(path)
  if (!print) return []

  await waitTurn()
  const body = new URLSearchParams({
    client: APP_KEY,
    duration: String(Math.round(print.duration)),
    fingerprint: print.fingerprint,
    meta: 'recordings releasegroups releases tracks',
    format: 'json'
  })
  // Listening is only a backup, so if AcoustID can't be reached this song just gets no sound matches.
  // The person's key goes in a header, which AcoustID prefers since addresses end up in logs.
  const response = await coreHost()
    .fetch(ACOUSTID_LOOKUP_URL, { method: 'POST', body, headers: { 'Acoustid-User-Key': user } })
    .catch(() => null)
  if (!response) return []

  const answer = (await response.json().catch(() => ({}))) as AcoustIdAnswer & { error?: { code?: number } }
  if (answer.status !== 'ok') {
    const code = answer.error?.code
    if (code === INVALID_USER_KEY || code === USER_KEY_REQUIRED) {
      // Disconnected at acoustid.org, or the key stopped working, so Settings offers to connect again. Only this key
      // is forgotten, not a new one connected while this song was being looked up.
      if (coreHost().soundKey() === user && coreHost().soundKeyFromConnecting()) coreHost().saveSoundKey(null)
      throw new LookupError('Encore is no longer connected to AcoustID. Connect it again under Music in Settings.')
    }
    if (code === INVALID_APP_KEY) throw new LookupError("AcoustID isn't accepting this version of Encore. Updating Encore should fix it.")
    return []
  }

  const candidates = candidatesFromAcoustId(answer, songLength ?? print.duration, COVER_ART_URL)
  candidates.forEach(remember)
  return candidates
}
