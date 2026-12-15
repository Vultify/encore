import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from '@playwright/test'
import { createLibraryBackup, restoreLibraryBackup } from '../src/core/library/backup'
import { MIGRATIONS } from '../src/core/library/schema'

let dir: string
let db: DatabaseSync

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'encore-backup-'))
  db = new DatabaseSync(join(dir, 'library.db'))
  db.exec('PRAGMA journal_mode = WAL')
  for (const sql of MIGRATIONS) db.exec(sql)
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length};
    INSERT INTO tracks (id, location, location_key, format, title, added_at) VALUES (1,'a','a','mp3','Song',1);
    INSERT INTO playlists VALUES (1,'Mix',0,1,1);
    INSERT INTO playlist_entries VALUES (1,1,1,0,1);
    PRAGMA wal_checkpoint(TRUNCATE);
    UPDATE tracks SET liked_at = 42`)
})

test.afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

test('restore includes committed WAL changes, keeps a safety copy and never reuses newer IDs', () => {
  const snapshot = createLibraryBackup(dir)
  if (process.platform !== 'win32') expect(statSync(snapshot).mode & 0o777).toBe(0o600)
  const original = readFileSync(snapshot)
  db.exec(`DELETE FROM tracks;
    INSERT INTO tracks (id, location, location_key, format, title, added_at) VALUES (9,'b','b','mp3','New',1)`)
  const safety = restoreLibraryBackup(dir, snapshot)
  expect(db.prepare('SELECT liked_at FROM tracks').get()?.liked_at).toBe(42)
  expect(db.prepare('SELECT track_id FROM playlist_entries').get()?.track_id).toBe(1)
  expect(db.prepare("INSERT INTO tracks (location,location_key,format,title,added_at) VALUES ('c','c','mp3','C',1)").run().lastInsertRowid).toBe(10)
  expect(readFileSync(snapshot)).toEqual(original)
  restoreLibraryBackup(dir, safety)
  expect(db.prepare('SELECT title FROM tracks').all()).toEqual([{ title: 'New' }])
})

test('a restored empty library still remembers the last ID it handed out', () => {
  db.exec("DELETE FROM tracks; UPDATE sqlite_sequence SET seq = 42 WHERE name = 'tracks'")
  const snapshot = createLibraryBackup(dir)
  db.exec("DELETE FROM sqlite_sequence WHERE name = 'tracks'")
  restoreLibraryBackup(dir, snapshot)
  const added = db.prepare("INSERT INTO tracks (location,location_key,format,title,added_at) VALUES ('c','c','mp3','C',1)").run()
  expect(added.lastInsertRowid).toBe(43)
})

test('rejects live, damaged, foreign and newer databases without touching the library', () => {
  const path = join(dir, 'bad.db')
  writeFileSync(path, 'broken')
  expect(() => restoreLibraryBackup(dir, path)).toThrow()
  expect(() => restoreLibraryBackup(dir, join(dir, 'library.db'))).toThrow()
  const other = new DatabaseSync(join(dir, 'other.db'))
  other.exec(`PRAGMA user_version = ${MIGRATIONS.length}; CREATE TABLE unrelated(id)`)
  other.close()
  expect(() => restoreLibraryBackup(dir, join(dir, 'other.db'))).toThrow(/schema/)
  const backup = createLibraryBackup(dir)
  const newer = new DatabaseSync(backup)
  newer.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`)
  newer.close()
  expect(() => restoreLibraryBackup(dir, backup)).toThrow(/version/)
  expect(db.prepare('SELECT title FROM tracks').get()?.title).toBe('Song')
  expect(readdirSync(join(dir, 'backups'))).toHaveLength(1)
})

test('upgrades an older migration snapshot privately and leaves the source unchanged', () => {
  const path = join(dir, 'before-upgrade.db')
  const older = new DatabaseSync(path)
  for (const sql of MIGRATIONS.slice(0, 5)) older.exec(sql)
  older.exec("PRAGMA user_version = 5; INSERT INTO playlists VALUES (1, 'Older mix', 0, 1, 1)")
  older.close()
  const original = readFileSync(path)
  restoreLibraryBackup(dir, path)
  expect(db.prepare('SELECT name FROM playlists').get()?.name).toBe('Older mix')
  expect(readFileSync(path)).toEqual(original)
})

test('a failed safety backup prevents replacement', () => {
  const path = createLibraryBackup(dir)
  db.exec("UPDATE tracks SET title = 'Keep me'; CREATE TABLE unexpected (id)")
  expect(() => restoreLibraryBackup(dir, path)).toThrow(/schema/)
  expect(db.prepare('SELECT title FROM tracks').get()?.title).toBe('Keep me')
  expect(readdirSync(join(dir, 'backups'))).toHaveLength(1)
})

test('a link to a database with a separate journal is not a standalone backup', () => {
  const path = createLibraryBackup(dir)
  writeFileSync(path + '-wal', 'pending changes')
  const link = join(dir, 'alias.db')
  // File symlinks require special privileges on Windows. Check the direct path there too.
  expect(() => restoreLibraryBackup(dir, path)).toThrow(/standalone/)
  if (process.platform === 'win32') return
  symlinkSync(path, link)
  expect(() => restoreLibraryBackup(dir, link)).toThrow(/standalone/)
})
