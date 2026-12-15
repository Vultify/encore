import { lstatSync, realpathSync, watch, type FSWatcher } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { AUDIO_FORMATS, type AudioFormat } from '../../shared/api'
import { serverMusicDir } from '../host'
import { musicStat, pathComponents } from './paths'
import { isSavingCopy, isSystemFolder } from './scan'

// A song being downloaded or copied fires many changes in a row, so files are only read once things go quiet.
const SETTLE_MS = 2000
// A watcher that hits an error tries again after this long, in case the folder or drive comes back.
const RETRY_MS = 60_000

const isSong = (path: string): boolean => AUDIO_FORMATS.includes(extname(path).slice(1).toLowerCase() as AudioFormat)

// When a whole album folder is moved in at once, only the folder shows up as a change, not the songs inside it.
// So changed folders are handed over too, and the import looks inside them.
async function songsOrFolders(paths: string[]): Promise<string[]> {
  const kept = await Promise.all(
    paths.map(async (path) => {
      // Renames can report both names. The old one disappearing is expected.
      const info = await musicStat(path).catch(() => null)
      return info?.isDirectory() || (info?.isFile() && isSong(path)) ? path : null
    })
  )
  return kept.filter((path): path is string => path !== null)
}

export interface FolderWatcher {
  // Watches exactly these folders, starting new ones and stopping ones no longer listed.
  watch: (folders: string[]) => void
  // Starts every watched folder over. A folder that was deleted and made again, or a drive that dropped out and came
  // back, can leave its watcher quietly listening to nothing, without an error to say so.
  restart: () => void
  close: () => void
}

// Watches music folders, subfolders included, and hands over the song files and folders that appear or change in them.
export function createFolderWatcher(onSongs: (paths: string[]) => void): FolderWatcher {
  const watchers = new Map<string, FSWatcher>()
  const retries = new Map<string, NodeJS.Timeout>()
  let wanted: string[] = []
  const changed = new Set<string>()
  let timer: NodeJS.Timeout | null = null

  const settle = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(async () => {
      timer = null
      const batch = [...changed]
      changed.clear()
      const paths = await songsOrFolders(batch)
      if (paths.length > 0) onSongs(paths)
    }, SETTLE_MS)
  }

  const stop = (folder: string): void => {
    watchers.get(folder)?.close()
    watchers.delete(folder)
    clearTimeout(retries.get(folder))
    retries.delete(folder)
  }

  // Tries a folder again a little later, for as long as it's still one to watch.
  const retryLater = (folder: string): void => {
    retries.set(
      folder,
      setTimeout(() => {
        retries.delete(folder)
        if (!wanted.includes(folder) || watchers.has(folder)) return
        start(folder)
        // Songs added while it wasn't watched are read in once it's back.
        if (watchers.has(folder)) {
          changed.add(folder)
          settle()
        }
      }, RETRY_MS)
    )
  }

  const start = (folder: string): void => {
    try {
      const root = serverMusicDir()
      if (root !== undefined) {
        const linked = process.platform === 'win32'
          ? [...pathComponents(root)].some((part) => lstatSync(part).isSymbolicLink())
          : realpathSync.native(root) !== resolve(root)
        if (folder !== root || linked) return retryLater(folder)
      }
      const watcher = watch(folder, { recursive: true }, (_event, name) => {
        // A song deleted on a watched drive lands in its Recycle Bin, which isn't music to add.
        if (!name || isSavingCopy(name) || name.split(/[\\/]/).some(isSystemFolder)) return
        changed.add(join(folder, name))
        settle()
      })
      // A folder that's deleted or on a drive that's unplugged is tried again until it's back. An error from a
      // watcher that was already replaced is left alone.
      watcher.on('error', () => {
        if (watchers.get(folder) !== watcher) return
        stop(folder)
        retryLater(folder)
      })
      watchers.set(folder, watcher)
    } catch {
      // The folder isn't there right now.
      retryLater(folder)
    }
  }

  return {
    watch(folders) {
      wanted = [...folders]
      for (const folder of [...watchers.keys(), ...retries.keys()]) if (!folders.includes(folder)) stop(folder)
      for (const folder of folders) if (!watchers.has(folder) && !retries.has(folder)) start(folder)
    },
    restart() {
      for (const folder of wanted) {
        stop(folder)
        start(folder)
      }
    },
    close() {
      wanted = []
      for (const folder of [...watchers.keys(), ...retries.keys()]) stop(folder)
      if (timer) clearTimeout(timer)
    }
  }
}
