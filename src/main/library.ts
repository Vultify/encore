import { ipcMain } from 'electron'
import { Channels, STATS_BUCKETS, type Playlist } from '../shared/api'
import { allTracks, removeTracks, setLiked } from '../core/library/database'
import { findMissing, importMusic, saveToFiles } from '../core/library/import'
import {
  addTracks,
  allPlaylists,
  createPlaylist,
  moveEntry,
  removeEntries,
  removePlaylist,
  renamePlaylist,
  reorderPlaylists
} from '../core/library/playlists'
import { accentForArtwork } from '../core/library/accent'
import { listeningStats, startListen, updateListen } from '../core/library/history'
import { isId, isIdList, isOneOf, isText, MAX_KEY } from '../core/validate'
import { preferences } from './settings'

const isIndex = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
// A single listen can't be longer than a day; anything else is a mistake.
const isListenLength = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 86_400

export function registerLibraryHandlers(): void {
  ipcMain.handle(Channels.getTracks, () => allTracks())
  ipcMain.handle(Channels.importPaths, (event, paths: unknown) => {
    if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string' && p.length > 0)) {
      return { found: 0, added: [], updated: [] }
    }
    return importMusic(paths, {
      onProgress: (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send(Channels.importProgress, progress)
      }
    })
  })
  ipcMain.handle(Channels.scanMusicFolders, () => importMusic(preferences().musicFolders, { automatic: true }))
  ipcMain.handle(Channels.startListen, (_event, trackId: unknown, sourceKey: unknown) =>
    isId(trackId) && (sourceKey === null || isText(sourceKey, MAX_KEY)) ? startListen(trackId, sourceKey) : null
  )
  ipcMain.on(Channels.updateListen, (_event, listenId: unknown, seconds: unknown, counted: unknown) => {
    if (isId(listenId) && isListenLength(seconds) && typeof counted === 'boolean') updateListen(listenId, seconds, counted)
  })
  ipcMain.handle(Channels.listeningStats, (_event, since: unknown, bucket: unknown) =>
    typeof since === 'number' && Number.isFinite(since) && isOneOf(STATS_BUCKETS, bucket) ? listeningStats(since, bucket) : null
  )
  ipcMain.handle(Channels.setLiked, (_event, trackIds: unknown, liked: unknown) =>
    isIdList(trackIds) && typeof liked === 'boolean' ? setLiked(trackIds, liked) : []
  )
  ipcMain.handle(Channels.removeTracks, (_event, trackIds: unknown) => (isIdList(trackIds) ? removeTracks(trackIds) : []))
  ipcMain.handle(Channels.findMissing, () => findMissing())
  ipcMain.handle(Channels.accentColor, (_event, artworkId: unknown) => (typeof artworkId === 'string' ? accentForArtwork(artworkId) : null))
  ipcMain.handle(Channels.saveToFiles, (_event, trackIds: unknown) => (isIdList(trackIds) ? saveToFiles(trackIds) : { saved: [], failed: [] }))
}

// Each handler checks its input, makes the change, and answers with every playlist as it is now.
export function registerPlaylistHandlers(): void {
  const answer = (valid: boolean, change: () => void): Playlist[] => {
    if (valid) change()
    return allPlaylists()
  }

  ipcMain.handle(Channels.listPlaylists, () => allPlaylists())
  ipcMain.handle(Channels.createPlaylist, (_event, name: unknown, trackIds: unknown = []) => {
    if (!isText(name) || !isIdList(trackIds)) throw new Error('Invalid playlist')
    const id = createPlaylist(name, trackIds)
    const playlists = allPlaylists()
    return { created: playlists.find((playlist) => playlist.id === id)!, playlists }
  })
  ipcMain.handle(Channels.renamePlaylist, (_event, id: unknown, name: unknown) =>
    answer(isId(id) && isText(name), () => renamePlaylist(id as number, name as string))
  )
  ipcMain.handle(Channels.removePlaylist, (_event, id: unknown) => answer(isId(id), () => removePlaylist(id as number)))
  ipcMain.handle(Channels.reorderPlaylists, (_event, ids: unknown) => answer(isIdList(ids), () => reorderPlaylists(ids as number[])))
  ipcMain.handle(Channels.addToPlaylist, (_event, id: unknown, trackIds: unknown) =>
    answer(isId(id) && isIdList(trackIds), () => addTracks(id as number, trackIds as number[]))
  )
  ipcMain.handle(Channels.removeFromPlaylist, (_event, id: unknown, entryIds: unknown) =>
    answer(isId(id) && isIdList(entryIds), () => removeEntries(id as number, entryIds as number[]))
  )
  ipcMain.handle(Channels.movePlaylistEntry, (_event, id: unknown, entryId: unknown, toIndex: unknown) =>
    answer(isId(id) && isId(entryId) && isIndex(toIndex), () => moveEntry(id as number, entryId as number, toIndex as number))
  )
}
