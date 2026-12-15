import type { MatchCandidate } from '../../shared/api'

const REMEMBERED_CANDIDATES = 4000

// A candidate plus where its cover lives and, for Apple's catalog, who made it. These never reach the interface.
export interface FoundCandidate extends MatchCandidate {
  coverUrl: string | null
  thumbnailUrl: string | null
  artistId: number | null
}

export class LookupError extends Error {}

// Every candidate handed to the interface is remembered here, so a pick can only ever be one Encore found itself.
const found = new Map<string, FoundCandidate>()

// The interface only needs what it shows. Cover links and catalog numbers stay here.
export const forInterface = ({ coverUrl: _cover, thumbnailUrl: _thumbnail, artistId: _artist, ...candidate }: FoundCandidate): MatchCandidate =>
  candidate

export const foundCandidate = (id: string): FoundCandidate | undefined => found.get(id)

export function remember(candidate: FoundCandidate): void {
  found.delete(candidate.id)
  found.set(candidate.id, candidate)
  if (found.size > REMEMBERED_CANDIDATES) found.delete(found.keys().next().value!)
}
