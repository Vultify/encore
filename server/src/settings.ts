import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Settings that belong to the server rather than to one browser, changed from the web app's Settings and kept in
// server.db beside the sign-in details.

export interface ServerSettings {
  identifyNewSongs: () => boolean
  setIdentifyNewSongs: (on: boolean) => void
  // Songs the server still has to look up by itself.
  identifyQueue: { load: () => number[]; save: (ids: number[]) => void }
  close: () => void
}

export function openSettings(dataDir: string): ServerSettings {
  const db = new DatabaseSync(join(dataDir, 'server.db'))
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const read = (key: string): string | null =>
    (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null
  const write = (key: string, value: string): void => {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value)
  }

  return {
    // Off until it's switched on, like the desktop app's setting.
    identifyNewSongs: () => read('identifyNewSongs') === 'true',
    setIdentifyNewSongs: (on) => write('identifyNewSongs', String(on)),
    identifyQueue: {
      load: () => {
        try {
          const ids: unknown = JSON.parse(read('identifyQueue') ?? '[]')
          return Array.isArray(ids) ? ids.filter((id): id is number => Number.isInteger(id) && id > 0) : []
        } catch {
          return []
        }
      },
      save: (ids) => write('identifyQueue', JSON.stringify(ids))
    },
    close: () => db.close()
  }
}
