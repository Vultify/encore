import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from '@playwright/test'
import { startServer } from './fixtures/server'
import { openSettings, protectServerDatabase } from '../server/src/settings'
import { coreHost, setCoreHost } from '../src/core/host'
import { allTracks, closeLibrary, library, openLibrary } from '../src/core/library/database'
import { MIGRATIONS } from '../src/core/library/schema'
import { allPlaylists } from '../src/core/library/playlists'
import { listeningStats } from '../src/core/library/history'

let dir: string
let path: string
let backups: string
let snapshot: string

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'encore-upgrade-'))
  path = join(dir, 'library.db')
  backups = join(dir, 'backups')
  snapshot = join(backups, `library-v5-before-v${MIGRATIONS.length}.db`)
  setCoreHost({
    dataDir: dir, fetch, openImage: async () => null, soundKey: () => null, soundKeyFromConnecting: () => false,
    canKeepSoundKey: () => false, saveSoundKey: () => false, deviceName: 'test', fpcalcPath: 'fpcalc'
  })
})

test.afterEach(() => {
  closeLibrary()
  rmSync(dir, { recursive: true, force: true })
})

// Start two or more migrations behind. Leave a connection open so a committed
// change can still be in the WAL while Encore takes the backup.
function olderLibrary(): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  for (const sql of MIGRATIONS.slice(0, 5)) db.exec(sql)
  db.exec(`PRAGMA user_version = 5;
    INSERT INTO tracks (id, location, location_key, format, title, added_at) VALUES (42, 'song.mp3', 'song.mp3', 'mp3', 'Song', 1);
    INSERT INTO playlists VALUES (1, 'Mix', 0, 1, 1);
    INSERT INTO playlist_entries VALUES (1, 1, 42, 0, 1);
    INSERT INTO plays (track_id, played_at, listened_seconds) VALUES (42, 1, 30);
    PRAGMA wal_checkpoint(TRUNCATE);
    UPDATE tracks SET liked_at = 123 WHERE id = 42;`)
  return db
}

function checkOriginal(file: string): void {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(5)
    expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'removed_tracks'").get()).toBeUndefined()
    expect(db.prepare('SELECT liked_at FROM tracks WHERE id = 42').get()?.liked_at).toBe(123)
  } finally {
    db.close()
  }
}

function checkUpgraded(): void {
  expect(library().prepare('PRAGMA user_version').get()?.user_version).toBe(MIGRATIONS.length)
  expect(allTracks()).toMatchObject([{ id: 42, title: 'Song', likedAt: 123 }])
  expect(allPlaylists()).toMatchObject([{ name: 'Mix', entries: [{ trackId: 42 }] }])
  expect(listeningStats(0, 'day').totalSeconds).toBe(30)
}

test('new and current libraries need no backup', () => {
  openLibrary()
  closeLibrary()
  openLibrary()
  expect(existsSync(backups)).toBe(false)
})

test('one standalone backup includes WAL changes and can be restored and upgraded', () => {
  const previous = olderLibrary()
  try {
    openLibrary()
    checkUpgraded()
  } finally {
    previous.close()
  }
  closeLibrary()
  expect(readdirSync(backups)).toHaveLength(1)
  checkOriginal(snapshot)
  if (process.platform !== 'win32') expect(statSync(snapshot).mode & 0o777).toBe(0o600)
  // Exercise recovery in a separate directory without any original journal files.
  const restored = join(dir, 'restored')
  mkdirSync(restored)
  copyFileSync(snapshot, join(restored, 'library.db'))
  setCoreHost({ ...coreHost(), dataDir: restored })
  openLibrary()
  checkUpgraded()
})

test('a damaged data page stops the upgrade with recovery advice and preserves the file', () => {
  const db = olderLibrary()
  const pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size)
  const root = Number(db.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'tracks'").get()?.rootpage)
  db.close()
  // Leave the schema readable so the damage is first encountered during the backup.
  const bytes = readFileSync(path)
  bytes.fill(0x41, (root - 1) * pageSize, root * pageSize)
  writeFileSync(path, bytes)
  expect(openLibrary).toThrow(/appears damaged.*left the original in place/)
  expect(readFileSync(path).equals(bytes)).toBe(true)
  expect(readdirSync(backups)).toEqual([])
})

test('a blocked backup stops the upgrade and allows a retry', () => {
  olderLibrary().close()
  writeFileSync(backups, 'blocked')
  expect(openLibrary).toThrow(/Could not back up/)
  checkOriginal(path)
  rmSync(backups)
  openLibrary()
  checkUpgraded()
  checkOriginal(snapshot)
})

test('a failed rename cleans up the temporary copy and leaves the original intact', () => {
  olderLibrary().close()
  mkdirSync(snapshot, { recursive: true })
  expect(openLibrary).toThrow(/Could not back up/)
  expect(readdirSync(backups)).toHaveLength(1)
  expect(readdirSync(snapshot)).toEqual([])
  checkOriginal(path)
})

test('a later migration failure rolls back earlier steps and preserves the backup', () => {
  const previous = olderLibrary()
  previous.exec('CREATE TABLE saved_matches (unexpected TEXT)')
  previous.close()
  expect(openLibrary).toThrow(/saved_matches/)
  checkOriginal(path)
  checkOriginal(snapshot)
  const repair = new DatabaseSync(path)
  repair.exec('DROP TABLE saved_matches')
  repair.close()
  openLibrary()
  checkUpgraded()
  checkOriginal(snapshot)
})

// Simulate losing the server process after a write, before SQLite commits it.
function interruptAfter(statement: string, ...args: string[]): void {
  const script = `
    const { DatabaseSync } = require('node:sqlite')
    const exec = DatabaseSync.prototype.exec
    DatabaseSync.prototype.exec = function(sql) {
      const result = exec.call(this, sql)
      if (sql.includes(${JSON.stringify(statement)})) process.exit(73)
      return result
    }
    import('./server/dist/index.mjs')
  `
  const child = spawnSync(process.execPath, ['-e', script, 'server', ...args], {
    env: { ...process.env, ENCORE_DATA_DIR: dir, ENCORE_MUSIC_DIR: join(dir, 'music') },
    timeout: 10_000, encoding: 'utf8'
  })
  expect(child.status, child.stderr).toBe(73)
}

test('an abrupt server exit between schema steps leaves a recoverable library', () => {
  olderLibrary().close()
  interruptAfter('CREATE TABLE removed_tracks')
  checkOriginal(path)
  checkOriginal(snapshot)
  openLibrary()
  checkUpgraded()
})

test('an interrupted restore rolls back replaced tracks and leaves a readable safety copy', () => {
  olderLibrary().close()
  openLibrary()
  library().exec('UPDATE tracks SET liked_at = 456 WHERE id = 42')
  closeLibrary()
  new DatabaseSync(join(dir, 'server.db')).close()

  interruptAfter('INSERT INTO main."tracks"', 'restore', snapshot, '--confirm')
  const copies = readdirSync(backups).filter((name) => name.endsWith('.db') && join(backups, name) !== snapshot)
  expect(copies).toHaveLength(1)
  for (const file of [path, join(backups, copies[0])]) {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      expect(db.prepare('SELECT liked_at FROM tracks WHERE id = 42').get()?.liked_at).toBe(456)
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
    } finally {
      db.close()
    }
  }
  checkOriginal(snapshot)
})

test('an older app refuses a future schema without changing its version', () => {
  const db = olderLibrary()
  db.exec('PRAGMA user_version = 9999')
  db.close()
  expect(openLibrary).toThrow(/Unsupported library version/)
  expect(existsSync(backups)).toBe(false)
  const untouched = new DatabaseSync(path, { readOnly: true })
  expect(untouched.prepare('PRAGMA user_version').get()?.user_version).toBe(9999)
  untouched.close()
})

test('upgrading v7 preserves linked records and uses both track indexes for removals', () => {
  const previous = olderLibrary()
  for (const sql of MIGRATIONS.slice(5, 7)) previous.exec(sql)
  previous.exec(`PRAGMA user_version = 7;
    INSERT INTO track_matches (track_id, source, source_id, title, matched_at) VALUES (42, 'test', 'abc', 'Matched', 2);
    INSERT INTO saved_matches VALUES (42, '[]', 3);
    INSERT INTO removed_tracks VALUES ('local', 'gone.mp3', 4);`)
  previous.close()

  openLibrary()
  const db = library()
  expect(allTracks()).toMatchObject([{ id: 42, title: 'Matched', likedAt: 123 }])
  expect(db.prepare('SELECT * FROM saved_matches').get()).toMatchObject({ track_id: 42, candidates: '[]', found_at: 3 })
  expect(allPlaylists()[0].entries).toMatchObject([{ trackId: 42 }])
  expect(listeningStats(0, 'day').totalSeconds).toBe(30)
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  const plan = db.prepare('EXPLAIN QUERY PLAN DELETE FROM tracks WHERE id = 42').all().map((row) => row.detail)
  for (const index of ['plays_by_track', 'playlist_entries_by_track']) {
    expect(plan).toContainEqual(expect.stringContaining(index))
  }

  // ID 43 could have belonged to gone.mp3 before the upgrade.
  const added = db.prepare("INSERT INTO tracks (location, location_key, format, title, added_at) VALUES ('new', 'new', 'mp3', 'New', 5)").run()
  expect(added.lastInsertRowid).toBeGreaterThan(43)
  db.exec('DELETE FROM tracks WHERE id = 42')
  for (const table of ['playlist_entries', 'plays', 'track_matches', 'saved_matches']) {
    expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([])
  }
})

test('a broken reference rolls back the tracks rebuild and leaves the backup intact', () => {
  const previous = olderLibrary()
  previous.exec('PRAGMA foreign_keys = OFF; INSERT INTO playlist_entries VALUES (2, 1, 99, 1, 1)')
  previous.close()
  expect(openLibrary).toThrow(/linked record is missing/)
  checkOriginal(path)
  checkOriginal(snapshot)
})

function libraryCommand(...args: string[]) {
  return spawnSync(process.execPath, ['server/dist/index.mjs', ...args], {
    env: { ...process.env, ENCORE_DATA_DIR: dir, ENCORE_MUSIC_DIR: join(dir, 'music') },
    timeout: 10_000, encoding: 'utf8'
  })
}

test('server backs up online and requires a confirmed offline restore', async () => {
  olderLibrary().close()
  const server = await startServer(dir, undefined, { ENCORE_DATA_DIR: dir })
  let file: string
  try {
    const backup = libraryCommand('backup')
    expect(backup.status, backup.stderr).toBe(0)
    file = backup.stdout.trim()
    expect(existsSync(file)).toBe(true)
    const busy = libraryCommand('restore', file, '--confirm')
    expect(busy.status).toBe(1)
    expect(busy.stderr).toContain('Stop Encore Server')
  } finally {
    await server.stop()
  }

  openLibrary()
  checkUpgraded()
  library().exec('UPDATE tracks SET liked_at = 456 WHERE id = 42')
  closeLibrary()
  const unconfirmed = libraryCommand('restore', file)
  expect(unconfirmed.status).toBe(1)
  expect(unconfirmed.stderr).toContain('--confirm')
  const invalid = libraryCommand('restore', join(dir, 'server.db'), '--confirm')
  expect(invalid.status).toBe(1)
  const restored = libraryCommand('restore', file, '--confirm')
  expect(restored.status, restored.stderr).toBe(0)
  const safety = restored.stdout.trim().split('Previous library saved to ')[1]
  const previous = new DatabaseSync(safety, { readOnly: true })
  try {
    expect(previous.prepare('SELECT liked_at FROM tracks WHERE id = 42').get()?.liked_at).toBe(456)
  } finally {
    previous.close()
  }
  openLibrary()
  checkUpgraded()
})

test('restore refuses to run without the server settings database to lock', () => {
  openLibrary()
  closeLibrary()
  const file = libraryCommand('backup').stdout.trim()
  const result = libraryCommand('restore', file, '--confirm')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('Missing server.db')
  expect(existsSync(join(dir, 'server.db'))).toBe(false)
})

test('server sign-in and AcoustID files are owner-only on first start and upgrade', async () => {
  test.skip(process.platform === 'win32', 'Windows uses ACLs instead of Unix file modes')
  mkdirSync(join(dir, 'music'))
  const file = join(dir, 'data', 'server.db')
  for (const upgrade of [false, true]) {
    if (upgrade) {
      const db = new DatabaseSync(file)
      db.exec("INSERT INTO settings VALUES ('acoustidKey', 'testUserKey')")
      db.close()
      chmodSync(file, 0o644)
    }
    const server = await startServer(dir)
    try {
      for (const suffix of ['', '-wal', '-shm']) expect(statSync(file + suffix).mode & 0o777).toBe(0o600)
    } finally {
      await server.stop()
    }
  }
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    expect(db.prepare("SELECT value FROM settings WHERE key = 'acoustidKey'").get()?.value).toBe('testUserKey')
  } finally {
    db.close()
  }
})

test('leftover SQLite files are private and links cannot change unrelated permissions', () => {
  test.skip(process.platform === 'win32', 'Windows uses ACLs instead of Unix file modes')
  const file = join(dir, 'server.db')
  const files = ['', '-wal', '-shm', '-journal'].map((suffix) => file + suffix)
  for (const name of files) {
    writeFileSync(name, '')
    chmodSync(name, 0o644)
  }
  protectServerDatabase(file, false)
  for (const name of files) expect(statSync(name).mode & 0o777).toBe(0o600)

  const other = join(dir, 'other')
  writeFileSync(other, '')
  chmodSync(other, 0o644)
  symlinkSync(other, path + '-wal')
  expect(() => protectServerDatabase(path, true)).toThrow()
  expect(statSync(other).mode & 0o777).toBe(0o644)
})

test('private permissions cannot leave another account owning the server database', () => {
  test.skip(!process.geteuid, 'Requires Unix ownership')
  const file = join(dir, 'server.db')
  writeFileSync(file, '', { mode: 0o600 })
  const owner = statSync(file).uid
  const original = process.geteuid
  try {
    process.geteuid = () => owner + 1
    expect(() => protectServerDatabase(file, false)).toThrow(/owner/)
  } finally {
    process.geteuid = original
  }
})

test('disconnect clears the AcoustID key from the database and idle journal', () => {
  const settings = openSettings(dir)
  const file = join(dir, 'server.db')
  const key = 'testDisconnectKey'
  try {
    settings.saveSoundKey(key)
    expect(readFileSync(file).includes(key)).toBe(true)
    settings.setIdentifyNewSongs(true)
    expect(readFileSync(file + '-wal').includes(key)).toBe(true)
    settings.saveSoundKey(null)
    expect(settings.soundKey()).toBeNull()
    expect(readFileSync(file + '-wal').includes(key)).toBe(false)
  } finally {
    settings.close()
  }
  expect(readFileSync(file).includes(key)).toBe(false)
})
