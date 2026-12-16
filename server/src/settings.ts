import { closeSync, constants, fchmodSync, fstatSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SCAN_INTERVALS, SOUND_KEY, type ScanInterval } from '../../src/shared/api'
import type { IdentifyQueue } from './identify'

// Settings that belong to the server rather than to one browser, changed from the web app's Settings and kept in
// server.db beside the sign-in details.

export interface ServerSettings {
  scanInterval: () => ScanInterval
  setScanInterval: (minutes: ScanInterval) => void
  identifyNewSongs: () => boolean
  setIdentifyNewSongs: (on: boolean) => void
  // The AcoustID key from connecting in the web app's Settings, for identifying songs by their sound.
  soundKey: () => string | null
  saveSoundKey: (key: string | null) => boolean
  // Songs the server still has to look up by itself.
  identifyQueue: IdentifyQueue
  close: () => void
}

// Run before the first SQLite connection. New journals inherit the database mode,
// but a previous run may have left readable copies of the AcoustID key in them.
export function protectServerDatabase(path: string, create: boolean): void {
  if (process.platform === 'win32') return
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const flags = constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK
    let fd: number
    try {
      fd = openSync(path + suffix, flags | (!suffix && create ? constants.O_CREAT : 0), 0o600)
    } catch (error) {
      if (suffix && (error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    try {
      const file = fstatSync(fd)
      if (file.uid !== process.geteuid?.()) throw new Error('Check server database ownership and the configured PUID.')
      if (!file.isFile() || file.nlink !== 1) throw new Error('Server database files must be regular files without hard links.')
      if (file.mode & 0o077) {
        fchmodSync(fd, 0o600)
        if (fstatSync(fd).mode & 0o077) throw new Error('Use a private data volume that supports Unix permissions.')
      }
    } finally {
      closeSync(fd)
    }
  }
}

export function openSettings(dataDir: string): ServerSettings {
  const path = join(dataDir, 'server.db')
  protectServerDatabase(path, true)
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON')
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  // The line is kept in order of position, so a song moved to the back gets the next position.
  db.exec('CREATE TABLE IF NOT EXISTS identify_queue (track_id INTEGER PRIMARY KEY, position INTEGER NOT NULL)')
  const lastPosition = (): number =>
    (db.prepare('SELECT COALESCE(MAX(position), 0) AS last FROM identify_queue').get() as { last: number }).last
  // Many songs at once are written together, rather than one write each.
  const together = (work: () => void): void => {
    db.exec('BEGIN')
    try {
      work()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const read = (key: string): string | null =>
    (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null
  const write = (key: string, value: string): void => {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value)
  }

  return {
    scanInterval: () => {
      const saved = read('scanMinutes')
      return SCAN_INTERVALS.find((minutes) => String(minutes) === saved) ?? null
    },
    setScanInterval: (minutes) => {
      if (minutes === null) db.prepare("DELETE FROM settings WHERE key = 'scanMinutes'").run()
      else write('scanMinutes', String(minutes))
    },
    // Off until it's switched on, like the desktop app's setting.
    identifyNewSongs: () => read('identifyNewSongs') === 'true',
    setIdentifyNewSongs: (on) => write('identifyNewSongs', String(on)),
    soundKey: () => {
      const key = read('acoustidKey')
      return key && SOUND_KEY.test(key) ? key : null
    },
    saveSoundKey: (key) => {
      if (key === null) db.prepare("DELETE FROM settings WHERE key = 'acoustidKey'").run()
      else write('acoustidKey', key)
      // A reader can delay truncation, so disconnecting cannot guarantee erasure.
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      return true
    },
    identifyQueue: {
      load: () => (db.prepare('SELECT track_id FROM identify_queue ORDER BY position').all() as { track_id: number }[]).map((row) => row.track_id),
      add: (ids) =>
        together(() => {
          const insert = db.prepare('INSERT OR IGNORE INTO identify_queue (track_id, position) VALUES (?, ?)')
          let position = lastPosition()
          for (const id of ids) insert.run(id, ++position)
        }),
      remove: (ids) =>
        together(() => {
          const remove = db.prepare('DELETE FROM identify_queue WHERE track_id = ?')
          for (const id of ids) remove.run(id)
        }),
      moveToBack: (id) => {
        db.prepare('UPDATE identify_queue SET position = ? WHERE track_id = ?').run(lastPosition() + 1, id)
      }
    },
    close: () => db.close()
  }
}
