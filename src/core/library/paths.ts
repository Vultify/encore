import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { coreHost, serverMusicDir } from '../host'

// Windows paths ignore case, so two spellings of a path name the same file and lookups use a lowercased copy.
// Linux paths keep their case: Song.mp3 and song.mp3 are two different files.
const IGNORES_CASE = process.platform === 'win32'

export const locationKey = (path: string): string => (IGNORES_CASE ? path.toLowerCase() : path)

// A stored path can outlive its mount, and a watched directory can be replaced by a link.
// Reject links anywhere in the path, including the root, even when their destination is inside.
export async function checkLibraryPath(path: string, area: 'music' | 'artwork' = 'music'): Promise<void> {
  const music = serverMusicDir()
  if (music === undefined) return
  const root = area === 'music' ? music : join(coreHost().dataDir, 'artwork')
  const child = relative(root, path)
  if (isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)) throw new Error('Path outside the library')
  if (locationKey(await realpath(path)) !== locationKey(resolve(path))) {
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
    return { file, size: info.size }
  } catch (error) {
    await file.close()
    throw error
  }
}
