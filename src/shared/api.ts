import type { EqualizerSettings } from './equalizer'

// The API the preload script exposes to the interface as window.encore.
export interface WindowControls {
  minimize: () => void
  toggleMaximize: () => void
  closeToTray: () => void
  isMaximized: () => Promise<boolean>
  onMaximizedChange: (listener: (maximized: boolean) => void) => () => void
  // Whether the window is on screen: not hidden in the tray and not minimized.
  isShown: () => Promise<boolean>
  onShownChange: (listener: (shown: boolean) => void) => () => void
  // Swaps the full window for the mini player.
  popOut: () => void
}

export type AudioFormat = 'mp3' | 'flac' | 'wav' | 'm4a'

export const AUDIO_FORMATS: readonly AudioFormat[] = ['mp3', 'flac', 'wav', 'm4a']

// A song in the library. Missing tags are null, except title, which falls back to the file name.
export interface Track {
  id: number
  path: string
  format: AudioFormat
  title: string
  artist: string | null
  album: string | null
  albumArtist: string | null
  trackNumber: number | null
  discNumber: number | null
  year: number | null
  duration: number | null
  artworkId: string | null
  addedAt: number
  // When the song was liked, or null if it isn't.
  likedAt: number | null
  // True when the tags shown come from a match the song was identified as, not from the file.
  identified: boolean
}

// A song read from disk that hasn't been saved to the library yet.
export type NewTrack = Omit<Track, 'id' | 'addedAt' | 'likedAt' | 'identified'>

// One spot in a playlist. A song can appear more than once, so each spot has its own id.
export interface PlaylistEntry {
  id: number
  trackId: number
  addedAt: number
}

export interface Playlist {
  id: number
  name: string
  entries: PlaylistEntry[]
  createdAt: number
  updatedAt: number
}

export type ScanIssue = 'permission' | 'unavailable' | 'changed'

export interface ImportResult {
  // A partial scan can still add songs. Never send raw filesystem errors to clients.
  issue?: ScanIssue
  // Every supported song found in what was dropped, new or not.
  found: number
  added: Track[]
  updated: Track[]
}

export interface ImportProgress {
  done: number
  total: number
}

export interface ScanState extends ImportProgress {
  scanning: boolean
  issue?: ScanIssue
}

export interface LibraryControls {
  // Turns a dropped File into its path on disk. Returns an empty string for files that aren't on disk.
  pathForFile: (file: File) => string
  getTracks: () => Promise<Track[]>
  // Finds every supported song in the given files and folders, reads new or changed ones, and saves them.
  importPaths: (paths: string[]) => Promise<ImportResult>
  onImportProgress: (listener: (progress: ImportProgress) => void) => () => void
  setLiked: (trackIds: number[], liked: boolean) => Promise<Track[]>
  // Removes songs from the library and returns the ids that were removed. Files stay on disk.
  removeTracks: (trackIds: number[]) => Promise<number[]>
  // The ids of songs whose files can't be found right now.
  findMissing: () => Promise<number[]>
  // The accent color picked from a cover, as #rrggbb, or null when the cover has no real color.
  accentColor: (artworkId: string) => Promise<string | null>
  // Writes identified songs' tags and covers into their files, so other apps see them too.
  saveToFiles: (trackIds: number[]) => Promise<SaveToFilesResult>
  // Catches up on songs saved to the music folders while Encore was closed.
  scanMusicFolders: () => Promise<ImportResult>
  // Starts saving a listen to a song, with the list it's playing from. Returns its id, or null if the song is gone.
  startListen: (trackId: number, sourceKey: string | null) => Promise<number | null>
  // Saves how many seconds a listen has lasted, and whether that's long enough to count as a play.
  updateListen: (listenId: number, seconds: number, counted: boolean) => void
  // Listening since a moment in time, for the stats on Home.
  listeningStats: (since: number, bucket: StatsBucket) => Promise<ListeningStats>
  // Songs that showed up in a music folder while Encore is open, already saved to the library.
  onFolderImport: (listener: (result: ImportResult) => void) => () => void
  // When the library file was damaged and Encore started a new one, the name the old file was kept under.
  setAsideLibrary: () => Promise<string | null>
}

// Listening time is grouped by day for a week or month, and by month for longer spans.
export const STATS_BUCKETS = ['day', 'month'] as const
export type StatsBucket = (typeof STATS_BUCKETS)[number]

export interface ListeningStats {
  totalSeconds: number
  // Every song listened to in the span, with how often it counted as played and for how long.
  tracks: { trackId: number; plays: number; seconds: number }[]
  // Seconds listened per local day (2026-11-03) or month (2026-11). Days and months with none are left out.
  buckets: { key: string; seconds: number }[]
  // When the very first listen happened, or null if nothing has ever been played.
  firstPlayedAt: number | null
}

export interface SaveToFilesResult {
  // The songs as they are now, read back from their rewritten files.
  saved: Track[]
  // Songs left untouched, with the reason in plain words.
  failed: { trackId: number; title: string; reason: string }[]
}

// One possible match for a song, as found by the music search. Its id is how the interface refers back to it.
export interface MatchCandidate {
  id: string
  title: string
  artist: string
  album: string | null
  albumArtist: string | null
  trackNumber: number | null
  discNumber: number | null
  year: number | null
  duration: number | null
  // How well it fits the song, from 0 to 1. The interface calls 0.75 and up a best match.
  score: number
  // True when the song was recognized by its sound rather than its name. Those matches may be wrong.
  bySound: boolean
}

// The matches found for one song, best first. Empty when nothing fit.
export interface IdentifyResult {
  trackId: number
  candidates: MatchCandidate[]
}

export interface IdentifyProgress {
  done: number
  total: number
  // Set when the search stopped early, for example with no internet connection.
  error?: string
}

export interface IdentifyControls {
  // Looks the songs up one at a time in the background. Results and progress arrive through the listeners.
  start: (trackIds: number[]) => Promise<void>
  stop: () => void
  onResult: (listener: (result: IdentifyResult) => void) => () => void
  onProgress: (listener: (progress: IdentifyProgress) => void) => () => void
  // Saves a picked match and returns the song as it now looks.
  apply: (trackId: number, candidateId: string) => Promise<Track | null>
  // Drops a song's match so it shows the file's own tags again.
  restore: (trackId: number) => Promise<Track | null>
  // Matches Encore Server found on its own for new songs, waiting for review. Always empty in the desktop app.
  saved: () => Promise<IdentifyResult[]>
  // Called with each match the server finds on its own while the page is open.
  onFound: (listener: (result: IdentifyResult) => void) => () => void
  // Forgets a song's saved matches once it's skipped.
  dismiss: (trackId: number) => void
}

// Every call that changes a playlist returns all playlists as they are afterward, in order.
export interface PlaylistControls {
  list: () => Promise<Playlist[]>
  create: (name: string, trackIds?: number[]) => Promise<{ created: Playlist; playlists: Playlist[] }>
  rename: (playlistId: number, name: string) => Promise<Playlist[]>
  remove: (playlistId: number) => Promise<Playlist[]>
  reorder: (playlistIds: number[]) => Promise<Playlist[]>
  addTracks: (playlistId: number, trackIds: number[]) => Promise<Playlist[]>
  removeEntries: (playlistId: number, entryIds: number[]) => Promise<Playlist[]>
  moveEntry: (playlistId: number, entryId: number, toIndex: number) => Promise<Playlist[]>
}

// What's playing, in brief, for the tray and the mini player. The main window reports it whenever it changes.
export interface NowPlaying {
  trackId: number | null
  title: string
  artist: string | null
  artworkId: string | null
  playing: boolean
  hasNext: boolean
  // In seconds. The position is only reported when it jumps, so while playing it runs on from when it was sent.
  position: number
  duration: number
  // Where the volume slider sits, from 0 to 1, and whether it's muted.
  volume: number
  muted: boolean
}

// Presses the tray and the mini player pass to the player, or a new volume from 0 to 1.
export const PLAYER_PRESSES = ['toggle', 'next', 'previous', 'toggleMute'] as const
export type PlayerPress = (typeof PLAYER_PRESSES)[number]
export type PlayerCommand = PlayerPress | { volume: number }

export const REPEAT_MODES = ['off', 'all', 'one'] as const
export type RepeatMode = (typeof REPEAT_MODES)[number]

// Where the volume slider starts on a first run.
export const DEFAULT_VOLUME = 0.8

// Where listening left off, so Encore reopens on the same song with the rest of its list still queued.
export interface PlayerSession {
  sourceKey: string
  sourceName: string
  // The list's songs in their own order, and the play order as positions in that list.
  sourceIds: number[]
  order: number[]
  cursor: number
  // Songs added with Play next or Add to queue, still waiting.
  queuedIds: number[]
  // The song that was playing, whether it came from the queue rather than the list, and how far into it, in seconds.
  trackId: number
  fromQueue: boolean
  position: number
  shuffle: boolean
  repeat: RepeatMode
}

export interface PlayerPreferences {
  volume: number
  muted: boolean
  session: PlayerSession | null
  equalizer: EqualizerSettings
}

export interface RemoteControls {
  report: (nowPlaying: NowPlaying) => void
  onCommand: (listener: (command: PlayerCommand) => void) => () => void
}

// For the mini player, which shows what the main window's player is doing and passes button presses back to it.
export interface MiniPlayerControls {
  current: () => Promise<NowPlaying | null>
  onNowPlaying: (listener: (now: NowPlaying | null) => void) => () => void
  send: (command: PlayerCommand) => void
  // Brings back the full window and puts the mini player away.
  openEncore: () => void
  // The see-through space around the pill lets clicks reach whatever is behind it, except while the pointer is on the pill.
  setInteractive: (interactive: boolean) => void
}

// The accent follows the playing album's cover, or stays one of these colors. Teal is also the resting color.
export const ACCENT_PRESETS = [
  { name: 'Teal', color: '#2bc4a8' },
  { name: 'Coral', color: '#ff8a5c' },
  { name: 'Violet', color: '#c77dff' },
  { name: 'Pink', color: '#ff7ea8' },
  { name: 'Blue', color: '#64a8ff' }
] as const

export type AccentChoice = 'album' | (typeof ACCENT_PRESETS)[number]['color']

export const DEFAULT_MINI_PLAYER_SHORTCUT = 'Control+Alt+Space'

// The mix of top songs on Home holds this many, set in steps of five.
export const TOP_MIX = { min: 5, max: 100, step: 5, default: 25 } as const

// Whatever is typed for the mix size, rounded to the nearest five and kept in range. Anything that isn't a
// number keeps the size it had.
export function roundMixSize(value: number, fallback: number = TOP_MIX.default): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(TOP_MIX.max, Math.max(TOP_MIX.min, Math.round(value / TOP_MIX.step) * TOP_MIX.step))
}

// Whether Encore animates: as Windows' Animation effects setting says, always, or never.
export const MOTION_CHOICES = ['system', 'on', 'off'] as const
export type MotionChoice = (typeof MOTION_CHOICES)[number]

export interface Preferences {
  // An Electron accelerator, like Control+Alt+Space.
  miniPlayerShortcut: string
  accent: AccentChoice
  motion: MotionChoice
  // Folders whose new songs are added to the library by themselves.
  musicFolders: string[]
  identifyNewSongs: boolean
  startWithWindows: boolean
  topMixSize: number
  // Looks for a new version when Encore opens and every few hours. Nothing downloads until asked.
  checkForUpdates: boolean
}

// What Settings starts with, and what anything missing or damaged in the settings file falls back to.
export const DEFAULT_PREFERENCES: Preferences = {
  miniPlayerShortcut: DEFAULT_MINI_PLAYER_SHORTCUT,
  accent: 'album',
  motion: 'system',
  musicFolders: [],
  identifyNewSongs: false,
  startWithWindows: false,
  topMixSize: TOP_MIX.default,
  checkForUpdates: true
}

export const isAccentChoice = (value: unknown): value is AccentChoice =>
  value === 'album' || ACCENT_PRESETS.some((preset) => preset.color === value)

export const isMixSize = (value: unknown): value is number => typeof value === 'number' && roundMixSize(value) === value

export const isMotionChoice = (value: unknown): value is MotionChoice => (MOTION_CHOICES as readonly unknown[]).includes(value)

export type PreferenceChanges = Partial<
  Pick<Preferences, 'accent' | 'motion' | 'identifyNewSongs' | 'startWithWindows' | 'topMixSize' | 'checkForUpdates'>
>

export interface PreferenceControls {
  get: () => Promise<Preferences>
  onChange: (listener: (preferences: Preferences) => void) => () => void
  update: (changes: PreferenceChanges) => Promise<Preferences>
  // Returns false when the shortcut isn't allowed or another app already uses it.
  setMiniPlayerShortcut: (accelerator: string) => Promise<boolean>
  // Lets go of the current shortcut while a new one is recorded, and takes it back after.
  pauseMiniPlayerShortcut: (pause: boolean) => void
  // Asks for a folder with the system's folder picker. Returns its path, or null if none was picked.
  addMusicFolder: () => Promise<string | null>
  removeMusicFolder: (path: string) => Promise<void>
  // Starting at sign-in only works in the installed app, not while developing.
  canStartAtSignIn: () => Promise<boolean>
  // On Wayland apps can't claim a shortcut, so this is the command to give a key in the desktop's own settings.
  // Null where Encore claims the shortcut itself.
  miniPlayerCommand: () => Promise<string | null>
  // Identifying songs by their sound needs Encore connected to your AcoustID account. The key AcoustID hands over is
  // never sent to the window, only how the connection stands.
  soundConnection: () => Promise<SoundConnection>
  // Asks AcoustID for a code to approve at acoustid.org. Checking soundConnection afterward picks up the approval.
  connectSound: () => Promise<SoundConnection>
  disconnectSound: () => Promise<SoundConnection>
}

// How Encore stands with AcoustID. While waiting, the code and link are what to approve. Off can say why: the
// request was turned down, ran out of time, or was disconnected at acoustid.org, the key couldn't be locked away on
// this computer, or AcoustID couldn't be reached.
export type SoundConnection =
  | { state: 'off'; reason?: 'declined' | 'expired' | 'disconnected' | 'unsafe' | 'unreachable' }
  | { state: 'waiting'; url: string }
  | { state: 'connected' }

// AcoustID keys are short runs of letters and digits.
export const SOUND_KEY = /^[A-Za-z0-9]{6,64}$/

export interface SettingsControls {
  getPlayer: () => Promise<PlayerPreferences>
  savePlayer: (preferences: PlayerPreferences) => void
  // Opens the folder with Encore's log in File Explorer, for attaching to a bug report.
  openLogFolder: () => void
}

// Where updating stands. Only the installed app updates, so while developing it's always off. A copy installed by a
// Linux package manager is updated by that instead.
export type UpdateStatus =
  | { state: 'off' }
  | { state: 'managed' }
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'current' }
  | { state: 'error' }
  // A download that failed goes back to available, with the reason.
  | { state: 'available'; version: string; error?: string }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string }

export type NewVersion = Extract<UpdateStatus, { version: string }>

export const hasNewVersion = (status: UpdateStatus): status is NewVersion => 'version' in status

export interface UpdateControls {
  status: () => Promise<UpdateStatus>
  onStatus: (listener: (status: UpdateStatus) => void) => () => void
  check: () => void
  download: () => void
  // Restarts Encore into the downloaded version.
  install: () => void
  // The tray asks the window to bring up the update in Settings.
  onShowUpdate: (listener: () => void) => () => void
}

// How the desktop app stands with the Encore Server whose library it shows. Unreachable means the server didn't
// answer, as when it's off or this computer is away from home. Signed out means the server no longer knows this
// computer, as when its password was reset, so it has to sign in again.
export type ServerConnection =
  | { state: 'connected'; address: string }
  | { state: 'unreachable'; address: string }
  | { state: 'signedOut'; address: string }

export const SCAN_INTERVALS = [0, 60, 360, 1440] as const
export type ScanInterval = (typeof SCAN_INTERVALS)[number] | null
export interface ScanSchedule {
  defaultMinutes: number
  // null follows ENCORE_SCAN_MINUTES, including after a restart.
  minutes: ScanInterval
}

export interface ServerControls {
  scanSchedule: () => Promise<ScanSchedule>
  setScanInterval: (minutes: ScanInterval) => Promise<ScanSchedule>
  onScanSchedule: (listener: (schedule: ScanSchedule) => void) => () => void
  // Only the web app manages the server's password and devices.
  security?: {
    devices: () => Promise<ServerDevice[]>
    revokeDevice: (id: string) => Promise<void>
    changePassword: (currentPassword: string, newPassword: string) => Promise<void>
    signOutAll: () => Promise<void>
  }
  // The Encore Server whose library Encore shows, or null for this computer's own library. Switching reloads the
  // window, so it's known straight away.
  address: string | null
  status: () => Promise<ServerConnection | null>
  onStatus: (listener: (status: ServerConnection) => void) => () => void
  // Called each time the connection to the server comes back after dropping. Whatever happened meanwhile was missed.
  onReconnect: (listener: () => void) => () => void
  // Signs in to the server at that address and reloads the window on its library. Resolves with the reason in plain
  // words when it can't. When it can, the window reloads before the answer would matter.
  connect: (address: string, password: string) => Promise<string>
  // Signs this computer out of the server and reloads the window on this computer's own library. Resolves with the
  // reason in plain words when this computer's library can't be opened, which leaves Encore connected.
  disconnect: () => Promise<string | null>
}

// Which system Encore runs on, for the few words and settings that differ. 'web' is Encore Server's web app in a
// browser, which has no window, tray, or files of its own to offer.
export type Platform = 'windows' | 'linux' | 'mac' | 'web'

export interface EncoreApi {
  platform: Platform
  backupLibrary: () => Promise<string | null>
  restoreLibrary: () => Promise<string | null>
  window: WindowControls
  library: LibraryControls
  playlists: PlaylistControls
  identify: IdentifyControls
  remote: RemoteControls
  settings: SettingsControls
  preferences: PreferenceControls
  updates: UpdateControls
  server: ServerControls
}

// The mini player's much smaller set: its own controls, the accent color, and the preferences it follows.
export interface MiniEncoreApi {
  mini: MiniPlayerControls
  library: Pick<LibraryControls, 'accentColor'>
  preferences: Pick<PreferenceControls, 'get' | 'onChange'>
}

export const PLAYLIST_NAME_MAX = 100

export interface ServerDevice {
  id: string
  name: string
  current: boolean
  createdAt: number
  lastUsedAt: number
}

// How long Encore Server's password can be, checked by the server and by the web app's setup screen.
export const PASSWORD_LENGTH = { min: 8, max: 1024 } as const

// The most song ids one request to the main process can carry. Bigger jobs, like identifying a huge library, are
// sent in batches of this size.
export const MAX_IDS_PER_REQUEST = 10_000

export const SERVER_BUSY = 'Server busy. Try again shortly.'

// IPC channel names shared by the main process and the preload script.
export const Channels = {
  minimize: 'window:minimize',
  toggleMaximize: 'window:toggle-maximize',
  closeToTray: 'window:close-to-tray',
  isMaximized: 'window:is-maximized',
  maximizedChanged: 'window:maximized-changed',
  isShown: 'window:is-shown',
  shownChanged: 'window:shown-changed',
  getTracks: 'library:get-tracks',
  importPaths: 'library:import-paths',
  importProgress: 'library:import-progress',
  setLiked: 'library:set-liked',
  removeTracks: 'library:remove-tracks',
  findMissing: 'library:find-missing',
  accentColor: 'library:accent-color',
  saveToFiles: 'library:save-to-files',
  listPlaylists: 'playlists:list',
  createPlaylist: 'playlists:create',
  renamePlaylist: 'playlists:rename',
  removePlaylist: 'playlists:remove',
  reorderPlaylists: 'playlists:reorder',
  addToPlaylist: 'playlists:add-tracks',
  removeFromPlaylist: 'playlists:remove-entries',
  movePlaylistEntry: 'playlists:move-entry',
  identifyStart: 'identify:start',
  identifyStop: 'identify:stop',
  identifyResult: 'identify:result',
  identifyProgress: 'identify:progress',
  identifyApply: 'identify:apply',
  identifyRestore: 'identify:restore',
  identifySaved: 'identify:saved',
  identifyFound: 'identify:found',
  identifyDismiss: 'identify:dismiss',
  scanSchedule: 'server:scan-schedule',
  setScanInterval: 'server:set-scan-interval',
  serverIdentifyNewSongs: 'server:identify-new-songs',
  setServerIdentifyNewSongs: 'server:set-identify-new-songs',
  nowPlaying: 'player:now-playing',
  playerCommand: 'player:command',
  nowPlayingChanged: 'player:now-playing-changed',
  getNowPlaying: 'player:get-now-playing',
  remoteCommand: 'player:remote-command',
  popOut: 'mini:pop-out',
  openEncore: 'mini:open-encore',
  miniInteractive: 'mini:interactive',
  getPlayerSettings: 'settings:get-player',
  folderImport: 'library:folder-import',
  scanMusicFolders: 'library:scan-folders',
  startListen: 'library:start-listen',
  updateListen: 'library:update-listen',
  listeningStats: 'library:listening-stats',
  setAsideLibrary: 'library:set-aside',
  backupLibrary: 'library:backup',
  restoreLibrary: 'library:restore',
  getPreferences: 'preferences:get',
  preferencesChanged: 'preferences:changed',
  updatePreferences: 'preferences:update',
  setMiniPlayerShortcut: 'preferences:set-shortcut',
  pauseMiniPlayerShortcut: 'preferences:pause-shortcut',
  addMusicFolder: 'preferences:add-folder',
  removeMusicFolder: 'preferences:remove-folder',
  canStartAtSignIn: 'preferences:can-start-at-sign-in',
  miniPlayerCommand: 'preferences:mini-player-command',
  soundConnection: 'sound:connection',
  connectSound: 'sound:connect',
  disconnectSound: 'sound:disconnect',
  savePlayerSettings: 'settings:save-player',
  openLogFolder: 'settings:open-log-folder',
  updateStatus: 'updates:status',
  updateStatusChanged: 'updates:status-changed',
  checkForUpdate: 'updates:check',
  downloadUpdate: 'updates:download',
  installUpdate: 'updates:install',
  showUpdate: 'updates:show',
  serverAddress: 'server:address',
  serverStatus: 'server:status',
  serverStatusChanged: 'server:status-changed',
  serverReconnected: 'server:reconnected',
  connectServer: 'server:connect',
  disconnectServer: 'server:disconnect'
} as const

// Cover art is served to the interface through this private scheme, one file per unique image.
export const ARTWORK_SCHEME = 'encore-art'
export const ARTWORK_ID = /^[a-f0-9]{40}\.(jpg|png|webp|gif|bmp)$/

export const artworkUrl = (id: string): string => `${ARTWORK_SCHEME}://local/${id}`
// A small copy of the same cover, for rows, tiles, and the player pill.
export const thumbnailUrl = (id: string): string => `${ARTWORK_SCHEME}://thumb/${id}`

// A match's cover, fetched by the main process so the interface never loads images straight from the internet.
// Apple matches are "itunes-" and the song's number. Sound matches are "mb-", then the album's and the recording's
// MusicBrainz ids.
const MB_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export const CANDIDATE_ID = new RegExp(`^(itunes-[0-9]{1,20}|mb-${MB_ID}-${MB_ID})$`)
export const previewUrl = (candidateId: string): string => `${ARTWORK_SCHEME}://preview/${candidateId}`

// Songs stream to the player through this scheme by library id, so the interface never reads arbitrary files.
export const MEDIA_SCHEME = 'encore-media'

export const mediaUrl = (trackId: number): string => `${MEDIA_SCHEME}://track/${trackId}`
