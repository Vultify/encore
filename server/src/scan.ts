import { Channels, type ImportResult } from '../../src/shared/api'
import { importMusic } from '../../src/core/library/import'
import type { Events } from './events'

export interface ScanState {
  scanning: boolean
  done: number
  total: number
}

// Reads the music folder into the library, showing its progress to anyone listening. A scan asked for while one
// is running joins that one instead of starting another. Songs it adds or changes are sent to open browsers the same
// way as songs the folder watcher finds, so a library already on screen picks them up. Each scan first calls
// beforeScan, which the server uses to start the folder watcher over in case it stopped hearing changes, and hands
// what it found to afterScan.
export interface ScanHooks {
  beforeScan?: () => void
  afterScan?: (result: ImportResult) => void
}

export function createScanner(musicDir: string, events: Events, { beforeScan = () => {}, afterScan = () => {} }: ScanHooks = {}) {
  let state: ScanState = { scanning: false, done: 0, total: 0 }
  let running: Promise<ImportResult> | null = null

  return {
    state: (): ScanState => state,
    scan(): Promise<ImportResult> {
      if (running) return running
      beforeScan()
      state = { scanning: true, done: 0, total: 0 }
      running = importMusic([musicDir], {
        automatic: true,
        onProgress: (progress) => {
          state = { scanning: true, ...progress }
          events.send(Channels.importProgress, progress)
        }
      })
        .then((result) => {
          if (result.added.length > 0 || result.updated.length > 0) events.send(Channels.folderImport, result)
          afterScan(result)
          return result
        })
        .finally(() => {
          state = { ...state, scanning: false }
          running = null
        })
      return running
    }
  }
}

export type Scanner = ReturnType<typeof createScanner>
