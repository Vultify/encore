import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS } from './schema'

function version(db: DatabaseSync): number {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version)
}

function schema(db: DatabaseSync): string {
  return JSON.stringify(db.prepare("SELECT name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all())
}

// Build the expected schema from Encore's own migrations. A valid SQLite file
// with a matching version number alone need not be an Encore library.
function verify(db: DatabaseSync, currentOnly: boolean): number {
  db.exec('PRAGMA trusted_schema = OFF')
  const from = version(db)
  if (from < 1 || from > MIGRATIONS.length || (currentOnly && from !== MIGRATIONS.length)) {
    throw new Error('Unsupported library version.')
  }
  const expected = new DatabaseSync(':memory:')
  try {
    for (const sql of MIGRATIONS.slice(0, from)) expected.exec(sql)
    if (schema(db) !== schema(expected)) throw new Error('Unexpected library schema.')
  } finally {
    expected.close()
  }
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('The library failed verification.')
  }
  return from
}

function backupFolder(dataDir: string): string {
  const folder = join(dataDir, 'backups')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  return folder
}

export function createLibraryBackup(dataDir: string): string {
  const folder = backupFolder(dataDir)
  const stamp = new Date().toISOString().replace(/:/g, '-')
  const destination = join(folder, `library-${stamp}-${randomUUID()}.db`)
  const temporary = destination + '.tmp'
  const db = new DatabaseSync(join(dataDir, 'library.db'), { readOnly: true })
  try {
    db.prepare('VACUUM INTO ?').run(temporary)
    chmodSync(temporary, 0o600)
    const copy = new DatabaseSync(temporary, { readOnly: true })
    try {
      verify(copy, true)
    } finally {
      copy.close()
    }
    renameSync(temporary, destination)
    return destination
  } finally {
    db.close()
    rmSync(temporary, { force: true })
  }
}

// Only operate on a private copy. The original stays usable even if its
// upgrade fails, and a file swap after verification cannot change the input.
export function restoreLibraryBackup(dataDir: string, selected: string): string {
  const source = realpathSync(selected)
  const live = join(dataDir, 'library.db')
  const file = statSync(source)
  const current = statSync(live)
  if (!file.isFile() || (file.dev === current.dev && file.ino === current.ino) ||
      ['-wal', '-journal'].some((suffix) => existsSync(source + suffix))) {
    throw new Error('Choose a standalone library backup.')
  }
  const folder = mkdtempSync(join(backupFolder(dataDir), 'restore-'))
  const staged = join(folder, 'snapshot.db')
  try {
    copyFileSync(source, staged)
    chmodSync(staged, 0o600)
    const copy = new DatabaseSync(staged)
    try {
      const from = verify(copy, false)
      copy.exec('PRAGMA foreign_keys = OFF')
      for (const sql of MIGRATIONS.slice(from)) copy.exec(sql)
      copy.exec(`PRAGMA user_version = ${MIGRATIONS.length}`)
      if (from !== MIGRATIONS.length) verify(copy, true)
    } finally {
      copy.close()
    }
    return replaceContents(dataDir, live, staged)
  } finally {
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      // A file held open on Windows must not turn a committed restore into a failure.
      console.warn('Could not clean up the temporary restore folder in backups.')
    }
  }
}

function replaceContents(dataDir: string, live: string, staged: string): string {
  const db = new DatabaseSync(live)
  try {
    // Reserve the writer before taking the safety copy. Closing without
    // committing rolls everything back, including on an interrupted restore.
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE')
    const safety = createLibraryBackup(dataDir)
    db.prepare('ATTACH DATABASE ? AS snapshot').run(staged)
    const tables = db.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*'").all()
    for (const { name } of tables) {
      if (typeof name !== 'string' || !/^[a-z_]+$/.test(name)) throw new Error('Unexpected library table.')
      db.exec(`DELETE FROM main."${name}"; INSERT INTO main."${name}" SELECT * FROM snapshot."${name}"`)
    }
    // Never hand out a track ID that either library has already used.
    db.exec(`INSERT INTO main.sqlite_sequence (name, seq)
      SELECT name, seq FROM snapshot.sqlite_sequence WHERE name = 'tracks'
      AND NOT EXISTS (SELECT 1 FROM main.sqlite_sequence WHERE name = 'tracks');
      UPDATE main.sqlite_sequence SET seq = max(seq, coalesce(
        (SELECT seq FROM snapshot.sqlite_sequence WHERE name = 'tracks'), 0)) WHERE name = 'tracks'`)
    if (db.prepare('PRAGMA main.foreign_key_check').get()) throw new Error('Missing linked record.')
    db.exec('COMMIT')
    return safety
  } finally {
    db.close()
  }
}
