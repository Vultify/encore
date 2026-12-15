import { CANDIDATE_ID, type IdentifyProgress, type IdentifyResult, type Track } from '../../shared/api'
import { saveMatch, trackById } from '../library/database'
import { saveArtwork } from '../library/artwork'
import { fetchImage } from './download'
import { forInterface, foundCandidate, LookupError, type FoundCandidate } from './candidates'
import { dropSaved, savedCandidate, savedCandidateById } from './saved'
import { artistSongs, findArtistId, searchSongs } from './itunes'
import { matchBySound } from './acoustid'
import { creditedArtists, needsDeeperLook, preferLocalSpelling, rankCandidates, sameArtist, searchTerm, sharedWithOthers, type SongClues } from './match'
import { normalize } from '../../shared/text'

// The run in progress, if any. Only one runs at a time, and stopping it ends it after the current song.
let current: { stopped: boolean } | null = null

// An artist's songs, fetched once per run however many of their songs are being identified. Null when Apple
// has no artist by that name.
type ArtistCatalogs = Map<string, Promise<FoundCandidate[] | null>>

function artistCatalog(name: string, searched: FoundCandidate[], catalogs: ArtistCatalogs): Promise<FoundCandidate[] | null> {
  // Same key for the same artist however it's spelled, like "Beyoncé" and "Beyonce".
  const key = normalize(name) || name
  if (!catalogs.has(key)) {
    catalogs.set(
      key,
      (async () => {
        const artistId =
          searched.find((candidate) => candidate.artistId && sameArtist(name, candidate.artist))?.artistId ??
          (await findArtistId(name, (found) => sameArtist(name, found)))
        return artistId ? artistSongs(artistId) : null
      })()
    )
  }
  return catalogs.get(key)!
}

// Searches by artist and title. If that turns up only compilations or nothing quite right, also checks
// the artist's own song list, where albums the search skips still show up. When the whole credit isn't an artist
// Apple has songs for, like "Rarin & Lil Story", each artist in it is checked instead.
async function findByName(clues: SongClues, catalogs: ArtistCatalogs): Promise<FoundCandidate[]> {
  const searched = await searchSongs(searchTerm(clues))
  const ranked = rankCandidates(clues, searched)
  if (!clues.artist?.trim() || !needsDeeperLook(ranked)) return ranked

  const found = [...searched]
  const add = (catalog: FoundCandidate[] | null): void => {
    const known = new Set(found.map((candidate) => candidate.id))
    found.push(...(catalog ?? []).filter((candidate) => !known.has(candidate.id)))
  }
  const [credit, ...artists] = creditedArtists(clues.artist)
  const whole = await artistCatalog(credit, searched, catalogs)
  add(whole)
  // Only when Apple has no songs under the whole credit. A band with a join in its name, like "AC/DC", has its own
  // list, and splitting it would search for made-up artists like "AC".
  if (!whole?.length) {
    // One artist at a time, so requests to Apple keep their gap.
    for (const name of artists) {
      const others = artists.filter((other) => other !== name)
      add((await artistCatalog(name, searched, catalogs))?.filter((candidate) => sharedWithOthers(candidate, others)) ?? null)
    }
  }
  return rankCandidates(clues, found)
}

// Searches by name first. When the name gives nothing to go on, like a file called "track01" with no artist,
// or the search finds nothing, Encore listens to the song and matches it by sound instead.
async function findMatches(path: string, clues: SongClues, catalogs: ArtistCatalogs): Promise<FoundCandidate[]> {
  const byName = await findByName(clues, catalogs)
  if (byName.length > 0 && clues.artist) return byName
  const bySound = await matchBySound(path, clues.duration)
  return bySound.length > 0 ? bySound : byName
}

// What a run reports for an error that isn't a lookup service failing, which can come from the song itself.
export const SONG_LOOKUP_ERROR = "Couldn't look songs up."

// Where a run sends each song's matches and how far along it is.
export interface IdentifyListener {
  onResult: (result: IdentifyResult) => void
  onProgress: (progress: IdentifyProgress) => void
}

// Ends the run in progress after the song it's on.
export function stopIdentify(): void {
  if (current) current.stopped = true
}

// Looks each song up in turn, sending its best matches as soon as they're ready.
export async function identify(trackIds: number[], { onResult, onProgress }: IdentifyListener): Promise<void> {
  if (current) throw new Error('Songs are already being identified')
  const run = { stopped: false }
  current = run

  const total = trackIds.length
  const catalogs: ArtistCatalogs = new Map()
  let done = 0
  try {
    for (const trackId of trackIds) {
      if (run.stopped) break
      const track = trackById(trackId)
      let candidates: FoundCandidate[] = []
      if (track) {
        try {
          candidates = await findMatches(track.path, { title: track.title, artist: track.artist, duration: track.duration }, catalogs)
        } catch (error) {
          onProgress({ done, total, error: error instanceof LookupError ? error.message : SONG_LOOKUP_ERROR })
          return
        }
      }
      // A song already looked up when the run was stopped still sends its matches, rather than wasting the lookup.
      done += 1
      onResult({ trackId, candidates: candidates.map(forInterface) })
      onProgress({ done, total })
    }
  } finally {
    if (current === run) current = null
  }
}

// Saves a picked match with its cover. The album artist falls back to the artist so songs from one album
// group together even when they sit in different folders.
export async function applyMatch(trackId: number, candidateId: string): Promise<Track | null> {
  // A match the server saved a while ago may have left the in-memory list, so the song's saved matches are checked too.
  const candidate = foundCandidate(candidateId) ?? savedCandidate(trackId, candidateId)
  const track = trackById(trackId)
  if (!candidate || !track) return null

  const image = candidate.coverUrl ? await fetchImage(candidate.coverUrl) : null
  const artworkId = image ? await saveArtwork(image.data, image.type) : null
  const artist = preferLocalSpelling(track.artist, candidate.artist)

  const saved = saveMatch(trackId, {
    source: 'itunes',
    sourceId: candidate.id,
    title: candidate.title,
    artist,
    album: candidate.album,
    albumArtist: candidate.albumArtist ? preferLocalSpelling(track.artist, candidate.albumArtist) : artist,
    trackNumber: candidate.trackNumber,
    discNumber: candidate.discNumber,
    year: candidate.year,
    artworkId
  })
  // A picked song no longer waits for review anywhere.
  if (saved) dropSaved(trackId)
  return saved
}

// Serves encore-art://preview/<candidate id>: a match's cover, fetched here so the page never loads outside images.
export async function servePreview(request: Request): Promise<Response> {
  const id = new URL(request.url).pathname.slice(1)
  const candidate = CANDIDATE_ID.test(id) ? (foundCandidate(id) ?? savedCandidateById(id)) : undefined
  const image = candidate?.thumbnailUrl ? await fetchImage(candidate.thumbnailUrl) : null
  if (!image) return new Response(null, { status: 404 })
  return new Response(image.data, { headers: { 'Content-Type': image.type, 'Cache-Control': 'max-age=86400' } })
}
