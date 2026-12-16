import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { Channels, type EncoreApi } from '../shared/api'
import { listen } from './listen'

// Everything the main window can ask of the main process. The mini player has its own, much smaller set in mini.ts.
const api: EncoreApi = {
  backupLibrary: () => ipcRenderer.invoke(Channels.backupLibrary),
  restoreLibrary: () => ipcRenderer.invoke(Channels.restoreLibrary),
  platform: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux',
  window: {
    minimize: () => ipcRenderer.send(Channels.minimize),
    toggleMaximize: () => ipcRenderer.send(Channels.toggleMaximize),
    closeToTray: () => ipcRenderer.send(Channels.closeToTray),
    isMaximized: () => ipcRenderer.invoke(Channels.isMaximized),
    onMaximizedChange: (listener) => listen(Channels.maximizedChanged, listener),
    isShown: () => ipcRenderer.invoke(Channels.isShown),
    onShownChange: (listener) => listen(Channels.shownChanged, listener),
    popOut: () => ipcRenderer.send(Channels.popOut)
  },
  library: {
    pathForFile: (file) => webUtils.getPathForFile(file),
    getTracks: () => ipcRenderer.invoke(Channels.getTracks),
    importPaths: (paths) => ipcRenderer.invoke(Channels.importPaths, paths),
    onImportProgress: (listener) => listen(Channels.importProgress, listener),
    setLiked: (trackIds, liked) => ipcRenderer.invoke(Channels.setLiked, trackIds, liked),
    removeTracks: (trackIds) => ipcRenderer.invoke(Channels.removeTracks, trackIds),
    findMissing: () => ipcRenderer.invoke(Channels.findMissing),
    accentColor: (artworkId) => ipcRenderer.invoke(Channels.accentColor, artworkId),
    saveToFiles: (trackIds) => ipcRenderer.invoke(Channels.saveToFiles, trackIds),
    scanMusicFolders: () => ipcRenderer.invoke(Channels.scanMusicFolders),
    startListen: (trackId, sourceKey) => ipcRenderer.invoke(Channels.startListen, trackId, sourceKey),
    updateListen: (listenId, seconds, counted) => ipcRenderer.send(Channels.updateListen, listenId, seconds, counted),
    listeningStats: (since, bucket) => ipcRenderer.invoke(Channels.listeningStats, since, bucket),
    onFolderImport: (listener) => listen(Channels.folderImport, listener),
    setAsideLibrary: () => ipcRenderer.invoke(Channels.setAsideLibrary)
  },
  playlists: {
    list: () => ipcRenderer.invoke(Channels.listPlaylists),
    create: (name, trackIds) => ipcRenderer.invoke(Channels.createPlaylist, name, trackIds),
    rename: (playlistId, name) => ipcRenderer.invoke(Channels.renamePlaylist, playlistId, name),
    remove: (playlistId) => ipcRenderer.invoke(Channels.removePlaylist, playlistId),
    reorder: (playlistIds) => ipcRenderer.invoke(Channels.reorderPlaylists, playlistIds),
    addTracks: (playlistId, trackIds) => ipcRenderer.invoke(Channels.addToPlaylist, playlistId, trackIds),
    removeEntries: (playlistId, entryIds) => ipcRenderer.invoke(Channels.removeFromPlaylist, playlistId, entryIds),
    moveEntry: (playlistId, entryId, toIndex) => ipcRenderer.invoke(Channels.movePlaylistEntry, playlistId, entryId, toIndex)
  },
  identify: {
    start: (trackIds) => ipcRenderer.invoke(Channels.identifyStart, trackIds),
    stop: () => ipcRenderer.send(Channels.identifyStop),
    onResult: (listener) => listen(Channels.identifyResult, listener),
    onProgress: (listener) => listen(Channels.identifyProgress, listener),
    apply: (trackId, candidateId) => ipcRenderer.invoke(Channels.identifyApply, trackId, candidateId),
    restore: (trackId) => ipcRenderer.invoke(Channels.identifyRestore, trackId),
    saved: () => ipcRenderer.invoke(Channels.identifySaved),
    onFound: (listener) => listen(Channels.identifyFound, listener),
    dismiss: (trackId) => ipcRenderer.send(Channels.identifyDismiss, trackId)
  },
  remote: {
    report: (nowPlaying) => ipcRenderer.send(Channels.nowPlaying, nowPlaying),
    onCommand: (listener) => listen(Channels.playerCommand, listener)
  },
  settings: {
    getPlayer: () => ipcRenderer.invoke(Channels.getPlayerSettings),
    savePlayer: (preferences) => ipcRenderer.send(Channels.savePlayerSettings, preferences),
    openLogFolder: () => ipcRenderer.send(Channels.openLogFolder)
  },
  preferences: {
    get: () => ipcRenderer.invoke(Channels.getPreferences),
    onChange: (listener) => listen(Channels.preferencesChanged, listener),
    update: (changes) => ipcRenderer.invoke(Channels.updatePreferences, changes),
    setMiniPlayerShortcut: (accelerator) => ipcRenderer.invoke(Channels.setMiniPlayerShortcut, accelerator),
    pauseMiniPlayerShortcut: (pause) => ipcRenderer.send(Channels.pauseMiniPlayerShortcut, pause),
    addMusicFolder: () => ipcRenderer.invoke(Channels.addMusicFolder),
    removeMusicFolder: (path) => ipcRenderer.invoke(Channels.removeMusicFolder, path),
    canStartAtSignIn: () => ipcRenderer.invoke(Channels.canStartAtSignIn),
    miniPlayerCommand: () => ipcRenderer.invoke(Channels.miniPlayerCommand),
    soundConnection: () => ipcRenderer.invoke(Channels.soundConnection),
    connectSound: () => ipcRenderer.invoke(Channels.connectSound),
    disconnectSound: () => ipcRenderer.invoke(Channels.disconnectSound)
  },
  updates: {
    status: () => ipcRenderer.invoke(Channels.updateStatus),
    onStatus: (listener) => listen(Channels.updateStatusChanged, listener),
    check: () => ipcRenderer.send(Channels.checkForUpdate),
    download: () => ipcRenderer.send(Channels.downloadUpdate),
    install: () => ipcRenderer.send(Channels.installUpdate),
    onShowUpdate: (listener) => listen(Channels.showUpdate, listener)
  },
  server: {
    // Asked once as the window opens, since the whole interface depends on which library it shows.
    address: ipcRenderer.sendSync(Channels.serverAddress) as string | null,
    status: () => ipcRenderer.invoke(Channels.serverStatus),
    onStatus: (listener) => listen(Channels.serverStatusChanged, listener),
    scanSchedule: () => ipcRenderer.invoke(Channels.scanSchedule),
    setScanInterval: (minutes) => ipcRenderer.invoke(Channels.setScanInterval, minutes),
    onScanSchedule: (listener) => listen(Channels.scanSchedule, listener),
    onReconnect: (listener) => listen(Channels.serverReconnected, listener),
    connect: (address, password) => ipcRenderer.invoke(Channels.connectServer, address, password),
    disconnect: () => ipcRenderer.invoke(Channels.disconnectServer)
  }
}

contextBridge.exposeInMainWorld('encore', api)
