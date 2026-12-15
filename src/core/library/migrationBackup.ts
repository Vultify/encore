import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export class MigrationBackupError extends Error {}

// SQLite includes committed changes still in the write-ahead log. A plain copy
// of library.db can miss them. Only publish a complete, readable snapshot.
export function publishBackup(database: DatabaseSync, destination: string, verify: (copy: DatabaseSync) => void): void {
  const folder = dirname(destination)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const temporary = join(folder, `${randomUUID()}.tmp`)
  // VACUUM INTO accepts an empty file. Reserve it privately, even in an existing shared folder.
  closeSync(openSync(temporary, 'wx', 0o600))
  try {
    database.prepare('VACUUM INTO ?').run(temporary)
    const copy = new DatabaseSync(temporary, { readOnly: true })
    try {
      verify(copy)
    } finally {
      copy.close()
    }
    renameSync(temporary, destination)
  } catch (cause) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // Keep the original error if the folder became inaccessible.
    }
    throw cause
  }
}

export function backupBeforeMigration(database: DatabaseSync, dataDir: string, from: number, to: number): void {
  const destination = join(dataDir, 'backups', `library-v${from}-before-v${to}.db`)
  try {
    publishBackup(database, destination, (copy) => {
      const version = copy.prepare('PRAGMA user_version').get()?.user_version
      const check = copy.prepare('PRAGMA quick_check').get()?.quick_check
      if (version !== from || check !== 'ok') {
        throw new MigrationBackupError('The library backup failed verification. The upgrade stopped. Keep the original library and check its integrity before retrying.')
      }
    })
  } catch (cause) {
    // Keep backup errors separate from the desktop's damaged-library recovery.
    if (cause instanceof MigrationBackupError) throw cause
    // SQLite may first encounter a damaged data page while copying the library.
    if (cause instanceof Error && 'errcode' in cause && (cause.errcode === 11 || cause.errcode === 26)) {
      throw new MigrationBackupError(
        'The library appears damaged. Encore stopped the upgrade and left the original in place. Keep a copy before restoring a known good backup.',
        { cause }
      )
    }
    throw new MigrationBackupError(`Could not back up the library to ${destination}. Check free space and write permissions before retrying.`, { cause })
  }
}
