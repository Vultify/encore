import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, rename, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { ARTWORK_ID } from '../../shared/api'
import { coreHost } from '../host'
import { checkLibraryPath, openLibraryFile } from './paths'

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp'
}

// The other way round, for serving a saved cover with its type.
const CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp'
}

// Images already on disk this session, so every song on an album doesn't rewrite the same cover.
const saved = new Set<string>()

const artworkDir = (): string => join(coreHost().dataDir, 'artwork')

// Where a saved cover lives on disk, for writing it into a song file.
export function artworkPath(id: string): string {
  if (!ARTWORK_ID.test(id)) throw new Error('Invalid artwork ID')
  return join(artworkDir(), id)
}

// Serves encore-art://local/<id> from the artwork folder. Anything that isn't a valid id gets a 404.
// The interface may read the image itself, not just show it, so it can hand the cover to the Windows media overlay.
export async function serveArtwork(request: Request): Promise<Response> {
  const id = new URL(request.url).pathname.slice(1)
  if (!ARTWORK_ID.test(id)) return new Response(null, { status: 404 })
  return serveFile(request, artworkPath(id), { 'Access-Control-Allow-Origin': '*' })
}

// Streams an image file from disk, or a 404 when it isn't there. The file is opened once and both its size and its
// bytes come from that open file, so a cover replaced or removed meanwhile can't send a size that doesn't match.
async function serveFile(request: Request, path: string, headers: Record<string, string> = {}): Promise<Response> {
  const opened = await openLibraryFile(path, 'artwork').catch(() => null)
  if (!opened) return new Response(null, { status: 404, headers })
  const { file, size } = opened
  const head = request.method === 'HEAD'
  if (head) await file.close()
  const body = head ? null : Readable.toWeb(file.createReadStream()) as ReadableStream
  const type = CONTENT_TYPES[extname(path).slice(1).toLowerCase()] ?? 'application/octet-stream'
  return new Response(body, { headers: { ...headers, 'Content-Type': type, 'Content-Length': String(size) } })
}

// Small copies are this wide, enough for a 150 px tile on a high-DPI screen.
const THUMBNAIL_WIDTH = 320
const thumbnailDir = (): string => join(artworkDir(), 'thumbs')
// The file each cover's small copy is served from, worked out once per cover per session.
const thumbnails = new Map<string, Promise<string>>()
// PNG covers stay PNG, so a see-through cover doesn't turn black. Everything else becomes a JPEG.
const thumbnailPath = (id: string): string => join(thumbnailDir(), id.endsWith('.png') ? id : id.replace(/\.\w+$/, '.jpg'))

// Resizing blocks the main process, which also streams the music, so copies are made one at a time with a breath
// in between rather than all at once when a grid of covers first opens.
let makingCopies: Promise<unknown> = Promise.resolve()
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = makingCopies.then(() => new Promise((resolve) => setImmediate(resolve))).then(work)
  makingCopies = run.catch(() => {})
  return run
}

// Makes the small copy of a cover and keeps it on disk. Covers already small, or in a format that can't be resized here,
// are served as they are.
async function makeThumbnail(id: string): Promise<string> {
  const original = artworkPath(id)
  const thumbnail = thumbnailPath(id)
  try {
    await checkLibraryPath(original, 'artwork')
    const image = await coreHost().openImage(original)
    if (!image || image.width <= THUMBNAIL_WIDTH) return original
    const small = await image.resized(THUMBNAIL_WIDTH, id.endsWith('.png') ? 'png' : 'jpeg')
    await mkdir(thumbnailDir(), { recursive: true })
    await checkLibraryPath(thumbnailDir(), 'artwork')
    const temporary = `${thumbnail}.${randomUUID()}.tmp`
    await writeFile(temporary, small, { flag: 'wx' })
    await rename(temporary, thumbnail)
    return thumbnail
  } catch {
    return original
  }
}

async function getThumbnail(id: string): Promise<string> {
  const kept = thumbnailPath(id)
  try {
    await checkLibraryPath(thumbnailDir(), 'artwork')
    await lstat(kept)
    return kept
  } catch {
    return inTurn(() => makeThumbnail(id))
  }
}

export async function serveThumbnail(request: Request): Promise<Response> {
  const id = new URL(request.url).pathname.slice(1)
  if (!ARTWORK_ID.test(id)) return new Response(null, { status: 404 })
  if (!thumbnails.has(id)) thumbnails.set(id, getThumbnail(id))
  return serveFile(request, await thumbnails.get(id)!)
}

// Saves a cover image named by its content hash and returns that name as the artwork id.
export async function saveArtwork(data: Uint8Array, mimeType: string): Promise<string | null> {
  const type = mimeType.toLowerCase()
  if (!Object.hasOwn(EXTENSIONS, type) || data.length === 0) return null

  const id = `${createHash('sha1').update(data).digest('hex')}.${EXTENSIONS[type]}`
  const path = artworkPath(id)
  if (saved.has(id)) {
    try {
      await checkLibraryPath(path, 'artwork')
      return id
    } catch {
      saved.delete(id)
    }
  }
  try {
    await mkdir(artworkDir(), { recursive: true })
    await checkLibraryPath(artworkDir(), 'artwork')
    await writeFile(path, data, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return null
  }
  if (!(await checkLibraryPath(path, 'artwork').then(() => true, () => false))) return null
  saved.add(id)
  return id
}
