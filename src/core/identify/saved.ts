import { CANDIDATE_ID, type IdentifyResult } from '../../shared/api'
import { library } from '../library/database'
import { forInterface, foundCandidate, type FoundCandidate } from './candidates'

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
  // Nothing found this time replaces whatever was found before.
  if (candidates.length === 0) {
    dropSaved(result.trackId)
    return null
  }
  library()
    .prepare('INSERT OR REPLACE INTO saved_matches (track_id, candidates, found_at) VALUES (?, ?, ?)')
    .run(result.trackId, JSON.stringify(candidates), Date.now())
  return { trackId: result.trackId, candidates: candidates.map(forInterface) }
}

// A song's stored candidates, or none if the row is missing or damaged.
function storedCandidates(json: string): FoundCandidate[] {
  try {
    const parsed: unknown = JSON.parse(json)
    return Array.isArray(parsed) ? parsed.filter(looksLikeCandidate) : []
  } catch {
    return []
  }
}

// One of a song's saved candidates, for a pick made after it left the in-memory list. Only candidates saved for that
// song count, so a pick can still only ever be one Encore found itself.
export function savedCandidate(trackId: number, candidateId: string): FoundCandidate | undefined {
  const row = library().prepare('SELECT candidates FROM saved_matches WHERE track_id = ?').get(trackId) as { candidates: string } | undefined
  return row ? storedCandidates(row.candidates).find((candidate) => candidate.id === candidateId) : undefined
}

// Any song's saved candidate with this id, for its cover on the review page. Covers are fetched by candidate alone.
// A damaged row is passed over rather than breaking every cover.
export function savedCandidateById(candidateId: string): FoundCandidate | undefined {
  const row = library()
    .prepare("SELECT value FROM saved_matches, json_each(saved_matches.candidates) WHERE json_valid(saved_matches.candidates) AND json_extract(value, '$.id') = ? LIMIT 1")
    .get(candidateId) as { value: string } | undefined
  return row ? storedCandidates(`[${row.value}]`)[0] : undefined
}

// Every saved song's matches, oldest first. They're read from the library on demand (savedCandidate and
// savedCandidateById) rather than put back in the in-memory list, where a big backlog would push out the matches
// of a lookup someone is reviewing right now.
export function savedResults(): IdentifyResult[] {
  const rows = library().prepare('SELECT track_id, candidates FROM saved_matches ORDER BY found_at, track_id').all() as {
    track_id: number
    candidates: string
  }[]
  return rows.flatMap((row) => {
    const candidates = storedCandidates(row.candidates)
    if (candidates.length === 0) return []
    return [{ trackId: row.track_id, candidates: candidates.map(forInterface) }]
  })
}

export function dropSaved(trackId: number): void {
  library().prepare('DELETE FROM saved_matches WHERE track_id = ?').run(trackId)
}
