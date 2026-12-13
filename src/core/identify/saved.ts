import { CANDIDATE_ID, type IdentifyResult } from '../../shared/api'
import { library } from '../library/database'
import { forInterface, foundCandidate, remember, type FoundCandidate } from './candidates'

// Matches Encore Server finds on its own for new songs, kept in the library until each song is picked or skipped,
// so they wait for whoever opens the web app next, even after a restart.

// A stored candidate is only trusted as far as the fields a pick and the review page read.
const looksLikeCandidate = (value: unknown): value is FoundCandidate => {
  const candidate = value as FoundCandidate | null
  return (
    !!candidate &&
    typeof candidate === 'object' &&
    typeof candidate.id === 'string' &&
    CANDIDATE_ID.test(candidate.id) &&
    typeof candidate.title === 'string' &&
    typeof candidate.score === 'number'
  )
}

// Keeps a song's matches, as long as Encore found them itself. Returns what the interface is sent.
export function saveFound(result: IdentifyResult): IdentifyResult | null {
  const candidates = result.candidates.flatMap((candidate) => foundCandidate(candidate.id) ?? [])
  if (candidates.length === 0) return null
  library()
    .prepare('INSERT OR REPLACE INTO saved_matches (track_id, candidates, found_at) VALUES (?, ?, ?)')
    .run(result.trackId, JSON.stringify(candidates), Date.now())
  return { trackId: result.trackId, candidates: candidates.map(forInterface) }
}

// Every saved song's matches, oldest first. Their candidates are remembered again, so a pick works after a restart.
export function savedResults(): IdentifyResult[] {
  const rows = library().prepare('SELECT track_id, candidates FROM saved_matches ORDER BY found_at, track_id').all() as {
    track_id: number
    candidates: string
  }[]
  return rows.flatMap((row) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(row.candidates)
    } catch {
      return []
    }
    const candidates = Array.isArray(parsed) ? parsed.filter(looksLikeCandidate) : []
    if (candidates.length === 0) return []
    candidates.forEach(remember)
    return [{ trackId: row.track_id, candidates: candidates.map(forInterface) }]
  })
}

export function dropSaved(trackId: number): void {
  library().prepare('DELETE FROM saved_matches WHERE track_id = ?').run(trackId)
}
