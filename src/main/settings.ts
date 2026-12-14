import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, ipcMain, safeStorage } from 'electron'
import {
  Channels,
  DEFAULT_PREFERENCES,
  DEFAULT_VOLUME,
  isAccentChoice,
  isMixSize,
  isMotionChoice,
  REPEAT_MODES,
  SOUND_KEY,
  type PlayerPreferences,
  type PlayerSession,
  type Preferences
} from '../shared/api'
import { DEFAULT_EQUALIZER, isEqualizerSettings, type EqualizerSettings } from '../shared/equalizer'
import { isAllowedShortcut } from '../shared/shortcut'
import { isId, isIdList, isOneOf, isText, MAX_KEY } from '../core/validate'
import { isLinux } from './platform'

export interface WindowState {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

interface Settings {
  window?: WindowState
  player?: PlayerPreferences
  preferences?: Partial<Preferences>
  // The person's own AcoustID key, from connecting Encore to their account. Kept apart from the preferences, which
  // every window is sent.
  acoustidKey?: SavedKey
  // Before connecting, people pasted an application key here. It can't stand in for their own key, so it's dropped.
  soundKey?: unknown
  // The Encore Server whose library Encore shows instead of this computer's, with this computer's sign-in to it.
  server?: { address: string; token: SavedKey }
  // Where listening left off in the server's library, kept apart from this computer's, since the two number their
  // songs differently.
  serverSession?: PlayerSession | null
}

// An Encore Server Encore is signed in to.
export interface ServerLink {
  address: string
  token: string
}

// Encrypted by Windows for this account, or by the desktop's keyring on Linux, so the key can't be read by copying the
// settings file.
interface SavedKey {
  value: string
}

// Changes are saved a moment after they stop, so dragging the window doesn't write the file over and over.
const SAVE_DELAY_MS = 500
// A session never lists more songs than this, well past any real library, so a damaged one can't make the settings
// file huge.
const MAX_SESSION_SONGS = 200_000

let settings: Settings = {}
let saveTimer: NodeJS.Timeout | null = null

const settingsPath = (): string => join(app.getPath('userData'), 'settings.json')

// Tests on Linux run without a keyring. They can allow Electron's built-in password so secrets can be kept, but only
// while developing, never in the installed app.
const allowBuiltInLock = (): boolean => !app.isPackaged && process.env.ENCORE_ALLOW_BUILT_IN_LOCK === '1'

// Reads settings.json once at startup. A missing or damaged file just means starting fresh.
export function loadSettings(): void {
  try {
    settings = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Settings
  } catch {
    settings = {}
  }
  if (settings.soundKey !== undefined) {
    delete settings.soundKey
    saveSoon()
  }
  if (isLinux && allowBuiltInLock()) safeStorage.setUsePlainTextEncryption(true)
}

// Writes to a temporary file first and then swaps it in, so a crash mid-save never leaves a half-written file.
// A failed write only loses this save; the next change tries again.
function save(): void {
  saveTimer = null
  const path = settingsPath()
  try {
    writeFileSync(`${path}.tmp`, JSON.stringify(settings))
    renameSync(`${path}.tmp`, path)
  } catch (error) {
    console.error('Could not save settings', error)
  }
}

function saveSoon(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(save, SAVE_DELAY_MS)
}

// Writes any change still waiting, for when Encore quits.
export function flushSettings(): void {
  if (!saveTimer) return
  clearTimeout(saveTimer)
  save()
}

const isWhole = (value: unknown): value is number => Number.isInteger(value)

// The file can be edited by hand, so a saved window only counts if every number in it makes sense.
export function windowState(): WindowState | undefined {
  const saved = settings.window
  const valid =
    saved &&
    [saved.x, saved.y, saved.width, saved.height].every(isWhole) &&
    saved.width > 0 &&
    saved.height > 0 &&
    typeof saved.maximized === 'boolean'
  return valid ? saved : undefined
}

export function rememberWindow(state: WindowState): void {
  settings.window = state
  saveSoon()
}

const isFolder = (value: unknown): value is string => isText(value) && value.length > 0

// What's set on the Settings page, with anything missing or damaged in the file falling back to the default.
export function preferences(): Preferences {
  const saved = settings.preferences ?? {}
  return {
    miniPlayerShortcut:
      typeof saved.miniPlayerShortcut === 'string' && isAllowedShortcut(saved.miniPlayerShortcut)
        ? saved.miniPlayerShortcut
        : DEFAULT_PREFERENCES.miniPlayerShortcut,
    accent: isAccentChoice(saved.accent) ? saved.accent : DEFAULT_PREFERENCES.accent,
    motion: isMotionChoice(saved.motion) ? saved.motion : DEFAULT_PREFERENCES.motion,
    musicFolders: Array.isArray(saved.musicFolders) ? saved.musicFolders.filter(isFolder) : DEFAULT_PREFERENCES.musicFolders,
    identifyNewSongs: typeof saved.identifyNewSongs === 'boolean' ? saved.identifyNewSongs : DEFAULT_PREFERENCES.identifyNewSongs,
    startWithWindows: typeof saved.startWithWindows === 'boolean' ? saved.startWithWindows : DEFAULT_PREFERENCES.startWithWindows,
    topMixSize: isMixSize(saved.topMixSize) ? saved.topMixSize : DEFAULT_PREFERENCES.topMixSize,
    checkForUpdates: typeof saved.checkForUpdates === 'boolean' ? saved.checkForUpdates : DEFAULT_PREFERENCES.checkForUpdates
  }
}

// For when the library starts over, since the saved spot names songs by their old numbers.
export function forgetPlayerSession(): void {
  if (!settings.player) return
  settings.player = { ...settings.player, session: null }
  saveSoon()
}

export function savePreferences(next: Preferences): void {
  settings.preferences = next
  saveSoon()
}

// Encrypts a secret the way the AcoustID key and the server sign-in are kept. Null when it can't be done safely.
const lockAway = (secret: string): SavedKey | null =>
  canLockAway() ? { value: safeStorage.encryptString(secret).toString('base64') } : null

// Settings copied from another account or computer can't be unlocked here, which reads as nothing saved.
function unlock(saved: SavedKey | undefined): string | null {
  if (!saved || typeof saved.value !== 'string') return null
  try {
    return safeStorage.decryptString(Buffer.from(saved.value, 'base64'))
  } catch {
    return null
  }
}

// Unlocked once and kept in memory, since every song identified by sound asks for it.
let unlockedKey: { key: string | null } | null = null

export function soundKey(): string | null {
  if (!unlockedKey) unlockedKey = { key: unlockSoundKey() }
  return unlockedKey.key
}

function unlockSoundKey(): string | null {
  const key = unlock(settings.acoustidKey)
  return key !== null && SOUND_KEY.test(key) ? key : null
}

// Without a keyring, Linux falls back to a password built into Electron that anyone could use, which is no lock at all.
export const canLockAway = (): boolean =>
  safeStorage.isEncryptionAvailable() &&
  !(isLinux && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()) && !allowBuiltInLock())

// Returns false when the system can't encrypt it, rather than leaving the key readable in the settings file.
export function saveSoundKey(key: string | null): boolean {
  if (key === null) {
    delete settings.acoustidKey
  } else {
    const locked = lockAway(key)
    if (!locked) return false
    settings.acoustidKey = locked
  }
  unlockedKey = { key }
  saveSoon()
  return true
}

// The server Encore is signed in to, or null for this computer's own library. A sign-in that can't be unlocked, as in
// settings copied from another computer or a keyring still locked, is empty, so the server treats this computer as
// signed out and Settings asks for the password, rather than Encore quietly showing this computer's library.
export function savedServer(): ServerLink | null {
  const saved = settings.server
  if (!saved || typeof saved.address !== 'string') return null
  return { address: saved.address, token: unlock(saved.token) ?? '' }
}

// Keeps the server sign-in, or forgets it with null. Where listening left off in a server's library is dropped unless
// it's the same server signing in again, since another server numbers its songs differently. Returns false when the
// sign-in can't be kept safely.
export function saveServer(link: ServerLink | null): boolean {
  const token = link && lockAway(link.token)
  if (link && !token) return false
  if (link?.address !== settings.server?.address) delete settings.serverSession
  if (link && token) settings.server = { address: link.address, token }
  else delete settings.server
  saveSoon()
  return true
}

// Checks what the interface sends, since anything crossing into the main process is untrusted.
function validSession(value: unknown): PlayerSession | null {
  const session = value as PlayerSession | null
  if (!session || typeof session !== 'object') return null
  const valid =
    isText(session.sourceKey, MAX_KEY) &&
    isText(session.sourceName) &&
    isIdList(session.sourceIds, MAX_SESSION_SONGS) &&
    isPlayOrder(session.order, session.sourceIds.length) &&
    isWhole(session.cursor) &&
    session.cursor >= -1 &&
    session.cursor < session.order.length &&
    isIdList(session.queuedIds, MAX_SESSION_SONGS) &&
    isId(session.trackId) &&
    typeof session.fromQueue === 'boolean' &&
    typeof session.position === 'number' &&
    Number.isFinite(session.position) &&
    session.position >= 0 &&
    typeof session.shuffle === 'boolean' &&
    isOneOf(REPEAT_MODES, session.repeat)
  return valid ? session : null
}

// A play order lists every position in the source exactly once.
function isPlayOrder(order: unknown, length: number): order is number[] {
  if (!Array.isArray(order) || order.length !== length) return false
  const seen = new Set<number>()
  for (const i of order) {
    if (!isWhole(i) || i < 0 || i >= length || seen.has(i)) return false
    seen.add(i)
  }
  return true
}

// A missing or damaged equalizer, like one from before Encore had it, starts off and flat.
const validEqualizer = (value: unknown): EqualizerSettings => (isEqualizerSettings(value) ? value : DEFAULT_EQUALIZER)

// Volume and the equalizer are this computer's, whichever library it shows. Where listening left off belongs to the
// library, so a server's is kept apart.
// Which library it is gets asked each time, since Encore can switch while it runs.
export function registerSettingsHandlers(isOnServer: () => boolean): void {
  const savedSession = (): PlayerSession | null => (isOnServer() ? (settings.serverSession ?? null) : (settings.player?.session ?? null))

  ipcMain.handle(Channels.getPlayerSettings, (): PlayerPreferences => {
    const saved = settings.player
    return saved
      ? { ...saved, session: savedSession(), equalizer: validEqualizer(saved.equalizer) }
      : { volume: DEFAULT_VOLUME, muted: false, session: savedSession(), equalizer: DEFAULT_EQUALIZER }
  })
  ipcMain.on(Channels.savePlayerSettings, (_event, value: unknown) => {
    const preferences = value as PlayerPreferences | null
    if (!preferences || !Number.isFinite(preferences.volume) || typeof preferences.muted !== 'boolean') return
    // A session that doesn't pass the checks keeps the last good one, instead of forgetting where listening was.
    const session = preferences.session === null ? null : (validSession(preferences.session) ?? savedSession())
    const onServer = isOnServer()
    settings.player = {
      volume: Math.min(1, Math.max(0, preferences.volume)),
      muted: preferences.muted,
      session: onServer ? (settings.player?.session ?? null) : session,
      equalizer: validEqualizer(preferences.equalizer)
    }
    if (onServer) settings.serverSession = session
    saveSoon()
  })
}
