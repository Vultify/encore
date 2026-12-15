import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, rm, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { coreHost, serverMusicDir } from '../host'

// Windows paths ignore case, so two spellings of a path name the same file and lookups use a lowercased copy.
// Linux paths keep their case: Song.mp3 and song.mp3 are two different files.
const IGNORES_CASE = process.platform === 'win32'

export const locationKey = (path: string): string => (IGNORES_CASE ? path.toLowerCase() : path)

// Include ancestors above the configured folder, where a junction can redirect the entire tree.
export function* pathComponents(path: string): Generator<string> {
  const full = resolve(path)
  let current = parse(full).root
  for (const part of full.slice(current.length).split(sep)) {
    current = join(current, part)
    yield current
  }
}

// A stored path can outlive its mount, and a watched directory can be replaced by a link.
// Reject links anywhere in the path, including the root, even when their destination is inside.
export async function checkLibraryPath(path: string, area: 'music' | 'artwork' = 'music'): Promise<void> {
  const music = serverMusicDir()
  if (music === undefined) return
  const root = area === 'music' ? music : join(coreHost().dataDir, 'artwork')
  const child = relative(root, path)
  if (isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)) throw new Error('Path outside the library')
  // Windows expands short names and mapped drives in realpath. Check the actual
  // entries along the path instead of comparing their spellings.
  if (IGNORES_CASE) {
    for (const component of pathComponents(path)) {
      if ((await lstat(component)).isSymbolicLink()) throw new Error('Path outside the library')
    }
    return
  }
  if ((await realpath(path)) !== resolve(path)) {
    throw new Error('Path outside the library')
  }
}

export async function musicStat(path: string) {
  await checkLibraryPath(path)
  return stat(path)
}

// Stream from the same handle we checked. On Linux verify the opened file as well, in
// case a parent directory was switched between resolving the path and opening it.
export async function openLibraryFile(path: string, area: 'music' | 'artwork') {
  await checkLibraryPath(path, area)
  const server = serverMusicDir() !== undefined
  // A named pipe in place of a song must not block a worker waiting for a writer.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (server ? constants.O_NOFOLLOW : 0))
  try {
    if (server && process.platform === 'linux' && (await realpath(`/proc/self/fd/${file.fd}`)) !== resolve(path)) {
      throw new Error('Library file changed')
    }
    const info = await file.stat()
    if (!info.isFile()) throw new Error('Expected a regular file')
    return { file, size: info.size, info }
  } catch (error) {
    await file.close()
    throw error
  }
}

// Some readers (notably fpcalc) take a filename and reopen it themselves. Keep the
// checked descriptor alive for the reader, including a child process. Without procfs
// give it a private snapshot, never the mutable name on the share.
export async function withMusicInput<T>(path: string, read: (input: string) => Promise<T>): Promise<T> {
  if (serverMusicDir() === undefined) return read(path)
  const { file } = await openLibraryFile(path, 'music')
  try {
    if (process.platform === 'linux') return await read(`/proc/${process.pid}/fd/${file.fd}`)
    const snapshot = join(coreHost().dataDir, `.encore-input-${randomUUID()}${extname(path)}`)
    const target = await open(snapshot, 'wx', 0o600)
    try {
      await target.writeFile(file.createReadStream())
      return await read(snapshot)
    } finally {
      await target.close()
      await rm(snapshot, { force: true })
    }
  } finally {
    await file.close()
  }
}
