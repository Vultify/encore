import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// SQLite includes committed changes still in the write-ahead log. A plain copy
// of library.db can miss them. Only publish a complete, readable snapshot.
export function backupBeforeMigration(database: DatabaseSync, dataDir: string, from: number, to: number): void {
  const folder = join(dataDir, 'backups')
  const destination = join(folder, `library-v${from}-before-v${to}.db`)
  const temporary = join(folder, `${randomUUID()}.tmp`)
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    database.prepare('VACUUM INTO ?').run(temporary)
    const copy = new DatabaseSync(temporary, { readOnly: true })
    try {
      const version = copy.prepare('PRAGMA user_version').get()?.user_version
      const check = copy.prepare('PRAGMA quick_check').get()?.quick_check
      if (version !== from || check !== 'ok') {
        throw new Error('The library backup failed verification.')
      }
    } finally {
      copy.close()
    }
    // A retry replaces the previous snapshot for this upgrade only after verification.
    renameSync(temporary, destination)
  } catch (cause) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // The backup folder itself may be inaccessible. Keep the original error.
    }
    // Keep backup errors separate from the desktop's damaged-library recovery.
    throw new Error(`Could not back up the library to ${destination}. Check free space and write permissions before retrying.`, { cause })
  }
}
