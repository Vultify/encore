import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createLibraryBackup, restoreLibraryBackup } from '../../src/core/library/backup'
import { protectServerDatabase } from './settings'

export function runLibraryCommand(dataDir: string, args: string[]): void {
  const [command, source, confirmation] = args
  if (command === 'backup' && args.length === 1) {
    console.log(createLibraryBackup(dataDir))
    return
  }
  if (command !== 'restore' || !source || confirmation !== '--confirm' || args.length !== 3) {
    throw new Error('Use backup or restore <backup.db> --confirm. Stop the server before replacing the library.')
  }

  // The running server keeps server.db open in WAL mode, even between scans.
  // Hold an exclusive lock until the library is restored so it cannot start midway.
  const settings = join(dataDir, 'server.db')
  if (!existsSync(settings)) throw new Error('Missing server.db. Follow the offline recovery steps in the server guide.')
  protectServerDatabase(settings, false)
  const lock = new DatabaseSync(settings)
  try {
    try {
      lock.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE')
    } catch {
      throw new Error('Could not lock server.db. Stop Encore Server and check data folder permissions before restoring.')
    }
    const safety = restoreLibraryBackup(dataDir, source)
    console.log(`Library restored. Previous library saved to ${safety}`)
  } finally {
    lock.close()
  }
}
