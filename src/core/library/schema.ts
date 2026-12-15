// Each entry upgrades the database by one version. Add new ones to the end, never edit old ones.
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE tracks (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL DEFAULT 'local',
    location TEXT NOT NULL,
    location_key TEXT NOT NULL,
    format TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT,
    album TEXT,
    album_artist TEXT,
    track_number INTEGER,
    disc_number INTEGER,
    year INTEGER,
    duration REAL,
    artwork_id TEXT,
    file_size INTEGER,
    file_modified INTEGER,
    added_at INTEGER NOT NULL,
    UNIQUE (source, location_key)
  )`,
  `ALTER TABLE tracks ADD COLUMN liked_at INTEGER;
  CREATE TABLE playlists (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE playlist_entries (
    id INTEGER PRIMARY KEY,
    playlist_id INTEGER NOT NULL REFERENCES playlists (id) ON DELETE CASCADE,
    track_id INTEGER NOT NULL REFERENCES tracks (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    added_at INTEGER NOT NULL
  );
  CREATE INDEX playlist_entries_in_order ON playlist_entries (playlist_id, position);`,
  `CREATE TABLE track_matches (
    track_id INTEGER PRIMARY KEY REFERENCES tracks (id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT,
    album TEXT,
    album_artist TEXT,
    track_number INTEGER,
    disc_number INTEGER,
    year INTEGER,
    artwork_id TEXT,
    matched_at INTEGER NOT NULL
  )`,
  `CREATE TABLE plays (
    id INTEGER PRIMARY KEY,
    track_id INTEGER NOT NULL REFERENCES tracks (id) ON DELETE CASCADE,
    source_key TEXT,
    played_at INTEGER NOT NULL
  )`,
  // Each listen keeps how long it lasted, and whether that was long enough to count as a play.
  `ALTER TABLE plays ADD COLUMN listened_seconds REAL NOT NULL DEFAULT 0;
  ALTER TABLE plays ADD COLUMN counted INTEGER NOT NULL DEFAULT 1;
  CREATE INDEX plays_by_time ON plays (played_at);`,
  // Songs taken out of the library, so music folder scans don't add them straight back.
  `CREATE TABLE removed_tracks (
    source TEXT NOT NULL DEFAULT 'local',
    location_key TEXT NOT NULL,
    removed_at INTEGER NOT NULL,
    PRIMARY KEY (source, location_key)
  )`,
  // Matches Encore Server found on its own for new songs, kept until they're picked or skipped. Each row holds the
  // song's candidates as JSON, cover links included, so a pick still works after a restart.
  `CREATE TABLE saved_matches (
    track_id INTEGER PRIMARY KEY REFERENCES tracks (id) ON DELETE CASCADE,
    candidates TEXT NOT NULL,
    found_at INTEGER NOT NULL
  )`,
  // Preserve IDs and let SQLite remember the highest one even after the library is emptied.
  `CREATE TABLE new_tracks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL DEFAULT 'local',
    location TEXT NOT NULL,
    location_key TEXT NOT NULL,
    format TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT,
    album TEXT,
    album_artist TEXT,
    track_number INTEGER,
    disc_number INTEGER,
    year INTEGER,
    duration REAL,
    artwork_id TEXT,
    file_size INTEGER,
    file_modified INTEGER,
    added_at INTEGER NOT NULL,
    liked_at INTEGER,
    UNIQUE (source, location_key)
  );
  INSERT INTO new_tracks SELECT * FROM tracks;
  DROP TABLE tracks;
  ALTER TABLE new_tracks RENAME TO tracks;

  -- Older versions recorded removed paths but not their IDs. Leave the old 32-bit
  -- range behind in those libraries so stale queues cannot pick up the next song.
  UPDATE sqlite_sequence SET seq = max(seq, 4294967295)
    WHERE name = 'tracks' AND EXISTS (SELECT 1 FROM removed_tracks);

  CREATE INDEX plays_by_track ON plays (track_id);
  CREATE INDEX playlist_entries_by_track ON playlist_entries (track_id);`
]
