import {
  Channels,
  DEFAULT_PREFERENCES,
  DEFAULT_VOLUME,
  isAccentChoice,
  isMixSize,
  isMotionChoice,
  REPEAT_MODES,
  type EncoreApi,
  type PlayerPreferences,
  type PlayerSession,
  type Preferences
} from '@shared/api'
import { DEFAULT_EQUALIZER, isEqualizerSettings } from '@shared/equalizer'
import { call, listen, onReconnect, post, security, signOut } from './client'

// The web app's stand-in for the desktop app's preload script. The library, playlists, listening history and
// identify go to Encore Server, the same messages the desktop app sends over IPC. Preferences and where listening
// left off stay in this browser, so each device keeps its own look, volume and queue. The one exception is
// Identify new songs automatically, which the server does by itself, so it's kept on the server. Window, tray, mini player and
// update controls do nothing, since a browser tab has none of them.

const PREFERENCES_KEY = 'encore.preferences'
const PLAYER_KEY = 'encore.player'

// Storage can be missing or full (a private window, say). Then nothing is remembered, which is harmless.
function readStored(key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Not remembered this time.
  }
}

// What's saved here, with anything missing or damaged falling back to the default. Only the settings the web app
// shows are kept. The desktop-only ones stay at their defaults.
function storedPreferences(): Preferences {
  const saved = readStored(PREFERENCES_KEY)
  return {
    ...DEFAULT_PREFERENCES,
    accent: isAccentChoice(saved.accent) ? saved.accent : DEFAULT_PREFERENCES.accent,
    motion: isMotionChoice(saved.motion) ? saved.motion : DEFAULT_PREFERENCES.motion,
    topMixSize: isMixSize(saved.topMixSize) ? saved.topMixSize : DEFAULT_PREFERENCES.topMixSize
  }
}

const isNumberList = (value: unknown): value is number[] => Array.isArray(value) && value.every((item) => typeof item === 'number')

// The session is only ever written by this page, and the player skips songs that are no longer there, so this only
// checks it has the shape the player reads.
function looksLikeSession(value: unknown): value is PlayerSession {
  const session = value as PlayerSession | null
  return (
    !!session &&
    typeof session === 'object' &&
    typeof session.sourceKey === 'string' &&
    typeof session.sourceName === 'string' &&
    isNumberList(session.sourceIds) &&
    isNumberList(session.order) &&
    isNumberList(session.queuedIds) &&
    [session.cursor, session.trackId, session.position].every((number) => typeof number === 'number' && Number.isFinite(number)) &&
    typeof session.fromQueue === 'boolean' &&
    typeof session.shuffle === 'boolean' &&
    (REPEAT_MODES as readonly unknown[]).includes(session.repeat)
  )
}

function storedPlayer(): PlayerPreferences {
  const saved = readStored(PLAYER_KEY)
  const volume = typeof saved.volume === 'number' && Number.isFinite(saved.volume) ? Math.min(1, Math.max(0, saved.volume)) : DEFAULT_VOLUME
  return {
    volume,
    muted: typeof saved.muted === 'boolean' ? saved.muted : false,
    session: looksLikeSession(saved.session) ? saved.session : null,
    equalizer: isEqualizerSettings(saved.equalizer) ? saved.equalizer : DEFAULT_EQUALIZER
  }
}

const preferenceListeners = new Set<(preferences: Preferences) => void>()

// The server's setting as last heard, kept when the server can't be asked so a dropped request doesn't flip the switch.
let serverIdentifyNewSongs = DEFAULT_PREFERENCES.identifyNewSongs

// This browser's preferences with the server's own setting.
async function currentPreferences(): Promise<Preferences> {
  serverIdentifyNewSongs = await call<boolean>(Channels.serverIdentifyNewSongs).catch(() => serverIdentifyNewSongs)
  return { ...storedPreferences(), identifyNewSongs: serverIdentifyNewSongs }
}

const nothing = (): void => {}
const noListener = (): (() => void) => nothing

export function createWebApi(): EncoreApi {
  return {
    platform: 'web',
    backupLibrary: async () => null,
    restoreLibrary: async () => null,
    window: {
      minimize: nothing,
      toggleMaximize: nothing,
      closeToTray: nothing,
      isMaximized: async () => false,
      onMaximizedChange: noListener,
      // A tab in the background counts as not shown, so notices wait until it's looked at again.
      isShown: async () => document.visibilityState === 'visible',
      onShownChange: (listener) => {
        const changed = (): void => listener(document.visibilityState === 'visible')
        document.addEventListener('visibilitychange', changed)
        return () => document.removeEventListener('visibilitychange', changed)
      },
      popOut: nothing
    },
    library: {
      // A dropped file has no path on the server, so the web app never offers dropping.
      pathForFile: () => '',
      getTracks: () => call(Channels.getTracks),
      importPaths: async () => ({ found: 0, added: [], updated: [] }),
      onImportProgress: (listener) => listen(Channels.importProgress, listener),
      setLiked: (trackIds, liked) => call(Channels.setLiked, trackIds, liked),
      removeTracks: (trackIds) => call(Channels.removeTracks, trackIds),
      findMissing: () => call(Channels.findMissing),
      accentColor: (artworkId) => call(Channels.accentColor, artworkId),
      saveToFiles: (trackIds) => call(Channels.saveToFiles, trackIds),
      scanMusicFolders: () => call(Channels.scanMusicFolders),
      startListen: (trackId, sourceKey) => call(Channels.startListen, trackId, sourceKey),
      updateListen: (listenId, seconds, counted) => post(Channels.updateListen, listenId, seconds, counted),
      listeningStats: (since, bucket) => call(Channels.listeningStats, since, bucket),
      onFolderImport: (listener) => listen(Channels.folderImport, listener),
      // The server's library file is looked after on the server.
      setAsideLibrary: async () => null
    },
    playlists: {
      list: () => call(Channels.listPlaylists),
      create: (name, trackIds) => call(Channels.createPlaylist, name, trackIds ?? []),
      rename: (playlistId, name) => call(Channels.renamePlaylist, playlistId, name),
      remove: (playlistId) => call(Channels.removePlaylist, playlistId),
      reorder: (playlistIds) => call(Channels.reorderPlaylists, playlistIds),
      addTracks: (playlistId, trackIds) => call(Channels.addToPlaylist, playlistId, trackIds),
      removeEntries: (playlistId, entryIds) => call(Channels.removeFromPlaylist, playlistId, entryIds),
      moveEntry: (playlistId, entryId, toIndex) => call(Channels.movePlaylistEntry, playlistId, entryId, toIndex)
    },
    identify: {
      start: (trackIds) => call(Channels.identifyStart, trackIds),
      stop: () => post(Channels.identifyStop),
      onResult: (listener) => listen(Channels.identifyResult, listener),
      onProgress: (listener) => listen(Channels.identifyProgress, listener),
      apply: (trackId, candidateId) => call(Channels.identifyApply, trackId, candidateId),
      restore: (trackId) => call(Channels.identifyRestore, trackId),
      saved: () => call(Channels.identifySaved),
      onFound: (listener) => listen(Channels.identifyFound, listener),
      dismiss: (trackId) => post(Channels.identifyDismiss, trackId)
    },
    // No tray or mini player to tell. The browser's own media controls still work through the Media Session API.
    remote: { report: nothing, onCommand: noListener },
    settings: {
      getPlayer: async () => storedPlayer(),
      savePlayer: (preferences) => writeStored(PLAYER_KEY, preferences),
      openLogFolder: nothing
    },
    preferences: {
      get: currentPreferences,
      onChange: (listener) => {
        preferenceListeners.add(listener)
        // The server says when Identify new songs automatically is changed from another browser.
        const stopListening = listen<boolean>(Channels.serverIdentifyNewSongs, (identifyNewSongs) => {
          serverIdentifyNewSongs = identifyNewSongs
          listener({ ...storedPreferences(), identifyNewSongs })
        })
        // A change made while the connection was down was missed, so the server is asked again.
        const stopResyncing = onReconnect(() => void currentPreferences().then(listener))
        return () => {
          preferenceListeners.delete(listener)
          stopListening()
          stopResyncing()
        }
      },
      update: async ({ identifyNewSongs, ...changes }) => {
        // If the server can't be told, the switch goes back to what the server has.
        if (identifyNewSongs !== undefined) await call(Channels.setServerIdentifyNewSongs, identifyNewSongs).catch(() => {})
        writeStored(PREFERENCES_KEY, { ...storedPreferences(), ...changes })
        // Only a change to the server's setting waits for the server. The rest are this browser's own.
        const saved = identifyNewSongs === undefined ? { ...storedPreferences(), identifyNewSongs: serverIdentifyNewSongs } : await currentPreferences()
        preferenceListeners.forEach((listener) => listener(saved))
        return saved
      },
      setMiniPlayerShortcut: async () => false,
      pauseMiniPlayerShortcut: nothing,
      addMusicFolder: async () => null,
      removeMusicFolder: async () => {},
      canStartAtSignIn: async () => false,
      miniPlayerCommand: async () => null,
      // Connecting to AcoustID connects the server, which does the identifying.
      soundConnection: () => call(Channels.soundConnection),
      connectSound: () => call(Channels.connectSound),
      disconnectSound: () => call(Channels.disconnectSound)
    },
    // The server updates when a new image is pulled, not from the browser.
    updates: {
      status: async () => ({ state: 'off' }),
      onStatus: noListener,
      check: nothing,
      download: nothing,
      install: nothing,
      onShowUpdate: noListener
    },
    // The page comes from the server, so it's always the server's library. Signing in is done by the page itself
    // before the interface opens, and a lost connection reloads the page, which brings the sign-in back.
    server: {
      address: location.origin,
      security,
      status: async () => ({ state: 'connected', address: location.origin }),
      onStatus: noListener,
      scanSchedule: () => call(Channels.scanSchedule),
      setScanInterval: (minutes) => call(Channels.setScanInterval, minutes),
      onScanSchedule: (listener) => listen(Channels.scanSchedule, listener),
      onReconnect,
      connect: async () => '',
      disconnect: () => signOut().then(() => null)
    }
  }
}
