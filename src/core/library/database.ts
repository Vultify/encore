import { renameSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { coreHost } from '../host'
import type { AudioFormat, NewTrack, Track } from '../../shared/api'
import { locationKey } from './paths'
import { MIGRATIONS } from './schema'
import { backupBeforeMigration } from './migrationBackup'

// The file details used to tell whether a song changed since it was last read.
export interface FileStamp {
  size: number
  modified: number
}

interface TrackRow {
  id: number
  location: string
  format: string
  title: string
  artist: string | null
  album: string | null
  album_artist: string | null
  track_number: number | null
  disc_number: number | null
  year: number | null
  duration: number | null
  artwork_id: string | null
  file_size: number | null
  file_modified: number | null
  added_at: number
  liked_at: number | null
  // From track_matches, when the song was identified. Null otherwise.
  match_source: string | null
  match_title: string | null
  match_artist: string | null
  match_album: string | null
  match_album_artist: string | null
  match_track_number: number | null
  match_disc_number: number | null
  match_year: number | null
  match_artwork_id: string | null
}

// Every song read goes through here, so an identified song always shows its match on top of the file's own tags.
const SELECT_TRACKS = `
  SELECT t.*, m.source AS match_source, m.title AS match_title, m.artist AS match_artist, m.album AS match_album,
    m.album_artist AS match_album_artist, m.track_number AS match_track_number, m.disc_number AS match_disc_number,
    m.year AS match_year, m.artwork_id AS match_artwork_id
  FROM tracks t LEFT JOIN track_matches m ON m.track_id = t.id
  WHERE t.source = 'local'`

// A match replaces the file's tags as a set, so an album never mixes the file's track number with the match's.
const toTrack = (row: TrackRow): Track => {
  const matched = row.match_source !== null
  return {
    id: row.id,
    path: row.location,
    format: row.format as AudioFormat,
    title: matched ? row.match_title! : row.title,
    artist: matched ? row.match_artist : row.artist,
    album: matched ? row.match_album : row.album,
    albumArtist: matched ? row.match_album_artist : row.album_artist,
    trackNumber: matched ? row.match_track_number : row.track_number,
    discNumber: matched ? row.match_disc_number : row.disc_number,
    year: matched ? row.match_year : row.year,
    duration: row.duration,
    artworkId: (matched ? row.match_artwork_id : null) ?? row.artwork_id,
    addedAt: row.added_at,
    likedAt: row.liked_at,
    identified: matched
  }
}

let db: DatabaseSync | null = null

function migrate(database: DatabaseSync): void {
  const { user_version: version } = database.prepare('PRAGMA user_version').get() as { user_version: number }
  if (version === MIGRATIONS.length) return
  if (version < 0 || version > MIGRATIONS.length) {
    throw new Error(`Unsupported library version ${version}. This version of Encore supports up to ${MIGRATIONS.length}.`)
  }

  // New databases have no data to preserve. Also protect unversioned files that already contain tables.
  if (version > 0 || database.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
    backupBeforeMigration(database, coreHost().dataDir, version, MIGRATIONS.length)
  }

  applyMigrations(database, version)
}

// Restore upgrades a private copy and has no need for a second migration backup.
export function applyMigrations(database: DatabaseSync, version: number): void {
  // A skipped release can mean several pending steps. Commit them together so a
  // failed or interrupted upgrade always leaves the previous version usable.
  // Dropping the old tracks table during the rebuild would cascade into its
  // children. SQLite only allows changing foreign_keys outside a transaction.
  database.exec('PRAGMA foreign_keys = OFF')
  try {
    transaction(() => {
      for (let next = version; next < MIGRATIONS.length; next++) database.exec(MIGRATIONS[next])
      if (database.prepare('PRAGMA foreign_key_check').get()) {
        throw new Error('Library upgrade failed because a linked record is missing.')
      }
      database.exec(`PRAGMA user_version = ${MIGRATIONS.length}`)
    }, database)
  } finally {
    database.exec('PRAGMA foreign_keys = ON')
  }
}

const libraryPath = (): string => join(coreHost().dataDir, 'library.db')

// Opens library.db in Encore's data folder, creating or upgrading it as needed.
export function openLibrary(): void {
  try {
    db = new DatabaseSync(libraryPath())
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA foreign_keys = ON')
    migrate(db)
  } catch (error) {
    closeLibrary()
    throw error
  }
}

// SQLite's words for a file that isn't a readable database anymore. A locked or busy file, or a schema an older
// Encore can't read, doesn't count, since that library is still fine.
export const isDamagedLibrary = (error: unknown): boolean =>
  error instanceof Error && /file is not a database|database disk image is malformed/i.test(error.message)

// Moves a damaged library out of the way, along with its journal files, so a new one can start. Returns the name the
// old file was kept under. If the library itself can't be moved, nothing is, so the file and its journal stay together.
export function setAsideLibrary(): string {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const kept = `library.damaged-${stamp}.db`
  const keptPath = join(coreHost().dataDir, kept)
  renameSync(libraryPath(), keptPath)
  for (const suffix of ['-wal', '-shm']) {
    try {
      renameSync(`${libraryPath()}${suffix}`, `${keptPath}${suffix}`)
    } catch {
      // The journal files only exist sometimes.
    }
  }
  return kept
}

export function closeLibrary(): void {
  db?.close()
  db = null
}

export function library(): DatabaseSync {
  if (!db) throw new Error('The library database is not open')
  return db
}

// Runs a group of changes as one unit: all of them land, or none do.
export function transaction<T>(work: () => T, database: DatabaseSync = library()): T {
  database.exec('BEGIN')
  try {
    const result = work()
    database.exec('COMMIT')
    return result
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

export function allTracks(): Track[] {
  const rows = library().prepare(`${SELECT_TRACKS} ORDER BY t.id`).all() as unknown as TrackRow[]
  return rows.map(toTrack)
}

export function trackCount(): number {
  return (library().prepare('SELECT COUNT(*) AS count FROM tracks').get() as { count: number }).count
}

// Keep the prepared statement local to one operation. Switching libraries closes its connection.
function trackLookup(): (id: number) => Track | null {
  const statement = library().prepare(`${SELECT_TRACKS} AND t.id = ?`)
  return (id) => {
    const row = statement.get(id) as TrackRow | undefined
    return row ? toTrack(row) : null
  }
}

export function trackById(id: number): Track | null {
  return trackLookup()(id)
}

// The file behind a library song, or null for an unknown id.
export function trackFile(id: number): { path: string; format: AudioFormat } | null {
  const row = library().prepare("SELECT location, format FROM tracks WHERE source = 'local' AND id = ?").get(id) as
    | { location: string; format: AudioFormat }
    | undefined
  return row ? { path: row.location, format: row.format } : null
}

// A rescan only needs the file details, even when a song has an identified match.
export function storedStamps(paths: string[]): Map<string, FileStamp> {
  const statement = library().prepare("SELECT file_size, file_modified FROM tracks WHERE source = 'local' AND location_key = ?")
  // One read transaction for the batch avoids reacquiring the WAL lock for every path.
  return transaction(() => {
    const found = new Map<string, FileStamp>()
    for (const path of paths) {
      const key = locationKey(path)
      const row = statement.get(key) as Pick<TrackRow, 'file_size' | 'file_modified'> | undefined
      if (row) found.set(key, { size: row.file_size ?? -1, modified: row.file_modified ?? -1 })
    }
    return found
  })
}

// Inserts new songs and refreshes changed ones in one transaction, then returns them with their ids.
export function saveTracks(entries: { track: NewTrack; stamp: FileStamp }[]): Track[] {
  if (!entries.length) return []
  const database = library()
  const lookup = trackLookup()
  const upsert = database.prepare(`
    INSERT INTO tracks (location, location_key, format, title, artist, album, album_artist, track_number,
      disc_number, year, duration, artwork_id, file_size, file_modified, added_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (source, location_key) DO UPDATE SET
      location = excluded.location, format = excluded.format, title = excluded.title, artist = excluded.artist,
      album = excluded.album, album_artist = excluded.album_artist, track_number = excluded.track_number,
      disc_number = excluded.disc_number, year = excluded.year, duration = excluded.duration,
      artwork_id = excluded.artwork_id, file_size = excluded.file_size, file_modified = excluded.file_modified
    RETURNING id
  `)

  const now = Date.now()
  return transaction(() =>
    entries.flatMap(({ track: t, stamp }) => {
      const { id } = upsert.get(
        t.path, locationKey(t.path), t.format, t.title, t.artist, t.album, t.albumArtist, t.trackNumber,
        t.discNumber, t.year, t.duration, t.artworkId, stamp.size, stamp.modified, now
      ) as { id: number }
      return lookup(id) ?? []
    })
  )
}

// Takes songs out of the library, along with their spots in playlists. The files are never touched, and each one is
// remembered so the music folders don't bring it back.
export function removeTracks(trackIds: number[]): number[] {
  const database = library()
  const remove = database.prepare("DELETE FROM tracks WHERE source = 'local' AND id = ? RETURNING id, location_key")
  const remember = database.prepare('INSERT OR REPLACE INTO removed_tracks (location_key, removed_at) VALUES (?, ?)')
  const now = Date.now()
  return transaction(() =>
    trackIds.flatMap((id) => {
      const row = remove.get(id) as { id: number; location_key: string } | undefined
      if (!row) return []
      remember.run(row.location_key, now)
      return row.id
    })
  )
}

// Which of these paths belong to songs taken out of the library.
export function removedLocations(paths: string[]): Set<string> {
  const statement = library().prepare("SELECT 1 FROM removed_tracks WHERE source = 'local' AND location_key = ?")
  return transaction(() => new Set(paths.map(locationKey).filter((key) => statement.get(key))))
}

// Songs added again by hand are welcome back, so the music folders keep them from then on.
export function forgetRemoved(paths: string[]): void {
  const forget = library().prepare("DELETE FROM removed_tracks WHERE source = 'local' AND location_key = ?")
  transaction(() => paths.forEach((path) => forget.run(locationKey(path))))
}

// Every song's id and file path, for checking which files still exist.
export function trackLocations(): { id: number; location: string }[] {
  return library().prepare("SELECT id, location FROM tracks WHERE source = 'local'").all() as unknown as { id: number; location: string }[]
}

// Likes or unlikes songs and returns them as they are now.
export function setLiked(trackIds: number[], liked: boolean): Track[] {
  const lookup = trackLookup()
  const update = library().prepare(
    "UPDATE tracks SET liked_at = CASE WHEN ? THEN coalesce(liked_at, ?) ELSE NULL END WHERE source = 'local' AND id = ? RETURNING id"
  )
  const now = Date.now()
  return transaction(() =>
    trackIds.flatMap((id) => {
      const row = update.get(liked ? 1 : 0, now, id) as { id: number } | undefined
      return (row && lookup(row.id)) ?? []
    })
  )
}

export interface MatchInfo {
  source: string
  sourceId: string
  title: string
  artist: string | null
  album: string | null
  albumArtist: string | null
  trackNumber: number | null
  discNumber: number | null
  year: number | null
  artworkId: string | null
}

// Saves what a song was identified as. The file's own tags stay untouched underneath.
export function saveMatch(trackId: number, match: MatchInfo): Track | null {
  library()
    .prepare(
      `INSERT OR REPLACE INTO track_matches (track_id, source, source_id, title, artist, album, album_artist,
        track_number, disc_number, year, artwork_id, matched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      trackId, match.source, match.sourceId, match.title, match.artist, match.album, match.albumArtist,
      match.trackNumber, match.discNumber, match.year, match.artworkId, Date.now()
    )
  return trackById(trackId)
}

// Forgets a match, so the song shows its file's own tags again.
export function clearMatch(trackId: number): Track | null {
  library().prepare('DELETE FROM track_matches WHERE track_id = ?').run(trackId)
  return trackById(trackId)
}
