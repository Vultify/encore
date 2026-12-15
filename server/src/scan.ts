import { Channels, type ImportResult, type ScanState } from '../../src/shared/api'
import { importMusic } from '../../src/core/library/import'
import type { Events } from './events'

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

  // A watcher batch can report a problem, but only a full scan confirms the folder recovered.
  let issue: ImportResult['issue']
  function publish(result: ImportResult, fullScan: boolean): void {
    const recovered = fullScan && issue && !result.issue
    if (fullScan || result.issue) issue = result.issue
    if (recovered || result.issue || result.added.length || result.updated.length) {
      events.send(Channels.folderImport, { ...result, issue })
    }
    afterScan(result)
  }

  return {
    state: (signedIn: boolean): ScanState => signedIn ? { ...state, issue } : state,
    fromWatcher: (result: ImportResult): void => publish(result, false),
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
          publish(result, true)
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
