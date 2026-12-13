import { CANDIDATE_ID, Channels, STATS_BUCKETS, type Playlist } from '../shared/api'
import { allTracks, clearMatch, removeTracks, setLiked } from './library/database'
import { findMissing, importMusic, saveToFiles } from './library/import'
import {
  addTracks,
  allPlaylists,
  createPlaylist,
  moveEntry,
  removeEntries,
  removePlaylist,
  renamePlaylist,
  reorderPlaylists
} from './library/playlists'
import { accentForArtwork } from './library/accent'
import { listeningStats, startListen, updateListen } from './library/history'
import { applyMatch, identify, stopIdentify } from './identify/identify'
import { dropSaved, savedResults } from './identify/saved'
import { connectSound, disconnectSound, soundConnection } from './identify/acoustidLink'
import { isId, isIdList, isOneOf, isText, MAX_KEY } from './validate'

// The messages the interface sends about the library, playlists and identifying, answered the same way whether they
// come over Electron's IPC in the desktop app or over HTTP from Encore Server. Everything a message carries is
// untrusted, so each handler checks its input before touching the library.

// Sends progress or results back to whoever asked, while the work goes on.
export type Reply = (channel: string, payload: unknown) => void

export type Handler = (args: unknown[], reply: Reply) => unknown

// Thrown for a message that can't be acted on, so a caller over HTTP can answer with a 400.
export class InvalidRequest extends Error {}

export interface HandlerOptions {
  // The folders a music folder scan reads.
  musicFolders: () => string[]
}

// Messages sent without waiting for an answer. Electron listens for these with ipcMain.on rather than handle.
export const ONE_WAY_CHANNELS: ReadonlySet<string> = new Set([Channels.updateListen, Channels.identifyStop, Channels.identifyDismiss])

const isIndex = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
// A single listen can't be longer than a day; anything else is a mistake.
const isListenLength = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 86_400
const isPathList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((path) => typeof path === 'string' && path.length > 0)

// Each playlist change answers with every playlist as it is now.
function playlistChange(valid: boolean, change: () => void): Playlist[] {
  if (valid) change()
  return allPlaylists()
}

export function coreHandlers({ musicFolders }: HandlerOptions): Record<string, Handler> {
  return {
    [Channels.getTracks]: () => allTracks(),
    // Reads whatever files and folders it's handed, so only the desktop app, where they come from a drop, offers it.
    [Channels.importPaths]: ([paths], reply) =>
      isPathList(paths)
        ? importMusic(paths, { onProgress: (progress) => reply(Channels.importProgress, progress) })
        : { found: 0, added: [], updated: [] },
    [Channels.scanMusicFolders]: () => importMusic(musicFolders(), { automatic: true }),
    [Channels.startListen]: ([trackId, sourceKey]) =>
      isId(trackId) && (sourceKey === null || isText(sourceKey, MAX_KEY)) ? startListen(trackId, sourceKey) : null,
    [Channels.updateListen]: ([listenId, seconds, counted]) => {
      if (isId(listenId) && isListenLength(seconds) && typeof counted === 'boolean') updateListen(listenId, seconds, counted)
    },
    [Channels.listeningStats]: ([since, bucket]) =>
      typeof since === 'number' && Number.isFinite(since) && isOneOf(STATS_BUCKETS, bucket) ? listeningStats(since, bucket) : null,
    [Channels.setLiked]: ([trackIds, liked]) => (isIdList(trackIds) && typeof liked === 'boolean' ? setLiked(trackIds, liked) : []),
    [Channels.removeTracks]: ([trackIds]) => (isIdList(trackIds) ? removeTracks(trackIds) : []),
    [Channels.findMissing]: () => findMissing(),
    [Channels.accentColor]: ([artworkId]) => (typeof artworkId === 'string' ? accentForArtwork(artworkId) : null),
    [Channels.saveToFiles]: ([trackIds]) => (isIdList(trackIds) ? saveToFiles(trackIds) : { saved: [], failed: [] }),

    [Channels.listPlaylists]: () => allPlaylists(),
    [Channels.createPlaylist]: ([name, trackIds = []]) => {
      if (!isText(name) || !isIdList(trackIds)) throw new InvalidRequest('Invalid playlist')
      const id = createPlaylist(name, trackIds)
      const playlists = allPlaylists()
      return { created: playlists.find((playlist) => playlist.id === id)!, playlists }
    },
    [Channels.renamePlaylist]: ([id, name]) => playlistChange(isId(id) && isText(name), () => renamePlaylist(id as number, name as string)),
    [Channels.removePlaylist]: ([id]) => playlistChange(isId(id), () => removePlaylist(id as number)),
    [Channels.reorderPlaylists]: ([ids]) => playlistChange(isIdList(ids), () => reorderPlaylists(ids as number[])),
    [Channels.addToPlaylist]: ([id, trackIds]) =>
      playlistChange(isId(id) && isIdList(trackIds), () => addTracks(id as number, trackIds as number[])),
    [Channels.removeFromPlaylist]: ([id, entryIds]) =>
      playlistChange(isId(id) && isIdList(entryIds), () => removeEntries(id as number, entryIds as number[])),
    [Channels.movePlaylistEntry]: ([id, entryId, toIndex]) =>
      playlistChange(isId(id) && isId(entryId) && isIndex(toIndex), () => moveEntry(id as number, entryId as number, toIndex as number)),

    [Channels.identifyStart]: ([trackIds], reply) => {
      if (!isIdList(trackIds) || trackIds.length === 0) return
      return identify(trackIds, {
        onResult: (result) => reply(Channels.identifyResult, result),
        onProgress: (progress) => reply(Channels.identifyProgress, progress)
      })
    },
    [Channels.identifyStop]: () => stopIdentify(),
    [Channels.identifyApply]: ([trackId, candidateId]) =>
      isId(trackId) && typeof candidateId === 'string' && CANDIDATE_ID.test(candidateId) ? applyMatch(trackId, candidateId) : null,
    [Channels.identifyRestore]: ([trackId]) => (isId(trackId) ? clearMatch(trackId) : null),
    [Channels.identifySaved]: () => savedResults(),
    [Channels.soundConnection]: () => soundConnection(),
    [Channels.connectSound]: () => connectSound(),
    [Channels.disconnectSound]: () => disconnectSound(),
    [Channels.identifyDismiss]: ([trackId]) => {
      if (isId(trackId)) dropSaved(trackId)
    }
  }
}
