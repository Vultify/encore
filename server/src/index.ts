import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { Channels, SCAN_INTERVALS, type ScanSchedule, type Track } from '../../src/shared/api'
import { setCoreHost } from '../../src/core/host'
import { coreHandlers, InvalidRequest } from '../../src/core/handlers'
import { isIdList } from '../../src/core/validate'
import { closeLibrary, openLibrary } from '../../src/core/library/database'
import { findMissing, importMusic } from '../../src/core/library/import'
import { createFolderWatcher } from '../../src/core/library/watch'
import { runLibraryCommand } from './libraryCommand'
import { config } from './config'
import { openImage } from './images'
import { openAuth } from './auth'
import { createEvents } from './events'
import { createMissingCheck } from './missing'
import { createScanner } from './scan'
import { openSettings } from './settings'
import { createIdentifier } from './identify'
import { createApp } from './app'

declare const __APP_VERSION__: string

if (process.argv.length > 2) {
  try {
    runLibraryCommand(config.dataDir, process.argv.slice(2))
    process.exit(0)
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Library command failed.')
    process.exit(1)
  }
}

mkdirSync(config.dataDir, { recursive: true })

let settings: ReturnType<typeof openSettings>
try {
  settings = openSettings(config.dataDir)
} catch (error) {
  console.error(`Cannot open server.db in ${config.dataDir}. Check PUID, file ownership and support for Unix permissions.`, error instanceof Error ? error.message : 'Database unavailable.')
  process.exit(1)
}
// Before connecting existed, a key was set with ENCORE_ACOUSTID_KEY. It can't stand in for the person's own key.
if (process.env.ENCORE_ACOUSTID_KEY && !settings.soundKey()) {
  console.warn('ENCORE_ACOUSTID_KEY is no longer used. To identify songs by their sound, connect to AcoustID under Music in the web app\'s Settings.')
}
setCoreHost({
  dataDir: realpathSync.native(config.dataDir),
  musicDir: config.musicDir,
  fetch,
  openImage,
  // From connecting to AcoustID in the web app's Settings, kept in server.db.
  soundKey: settings.soundKey,
  soundKeyFromConnecting: () => true,
  canKeepSoundKey: () => true,
  saveSoundKey: settings.saveSoundKey,
  deviceName: 'Encore Server',
  fpcalcPath: config.fpcalcPath
})
openLibrary()
const auth = openAuth(config.dataDir)
const events = createEvents()
const missing = createMissingCheck(findMissing)
const identifier = createIdentifier({ events, enabled: settings.identifyNewSongs, queue: settings.identifyQueue })

// New songs are queued for the server's own lookups. A problem queuing them is only logged, since the songs
// themselves were added fine.
function lookUpNewSongs(added: Track[]): void {
  try {
    identifier.add(added)
  } catch (error) {
    console.error('Queuing new songs to identify failed:', error instanceof Error ? error.message : error)
  }
}

// Songs added to the music folder while the server runs show up without a rescan, as long as the folder is on the
// server's own drives. A network share or Docker Desktop doesn't pass changes on, so the folder is also read again
// every so often, and the web app's Scan now button reads it on the spot.
const watcher = createFolderWatcher(async (paths) => {
  const result = await importMusic(paths, { automatic: true }).catch(() => null)
  if (result) scanner.fromWatcher(result)
})
watcher.watch([config.musicDir])
const scanner = createScanner(config.musicDir, events, {
  beforeScan: () => watcher.restart(),
  afterScan: (result) => {
    missing.invalidate()
    if (result.issue === 'permission') console.warn('Music access denied. Check read permissions and Docker PUID and PGID.')
    if (result.issue === 'unavailable') console.warn('Music unavailable. Check the mount, network share and ENCORE_MUSIC_DIR.')
    lookUpNewSongs(result.added)
  }
})

// New desktop operations stay private until explicitly enabled here. In particular, importPaths accepts arbitrary paths.
const core = coreHandlers({ musicFolders: () => [config.musicDir] })
const handlers: typeof core = {}
for (const channel of [
  Channels.getTracks,
  Channels.startListen,
  Channels.updateListen,
  Channels.listeningStats,
  Channels.setLiked,
  Channels.accentColor,
  Channels.listPlaylists,
  Channels.createPlaylist,
  Channels.renamePlaylist,
  Channels.removePlaylist,
  Channels.reorderPlaylists,
  Channels.addToPlaylist,
  Channels.removeFromPlaylist,
  Channels.movePlaylistEntry,
  Channels.identifyApply,
  Channels.identifyRestore,
  Channels.identifySaved,
  Channels.identifyDismiss,
  Channels.soundConnection,
  Channels.connectSound,
  Channels.disconnectSound
]) {
  handlers[channel] = core[channel]
}

handlers[Channels.findMissing] = missing.read
handlers[Channels.removeTracks] = (args, reply) => {
  const removed = core[Channels.removeTracks](args, reply)
  if (Array.isArray(removed) && removed.length) missing.invalidate()
  return removed
}

// Let active saves finish their final rename and cleanup before closing the database.
const saves = new Set<Promise<unknown>>()
let stopping = false
handlers[Channels.saveToFiles] = async (args, reply) => {
  if (stopping) throw new InvalidRequest('Server is stopping')
  const saving = Promise.resolve(core[Channels.saveToFiles](args, reply))
  saves.add(saving)
  try {
    return await saving
  } finally {
    saves.delete(saving)
  }
}
handlers[Channels.scanMusicFolders] = () => scanner.scan()
// Lookups from browsers go through the server's one line of lookups, ahead of the new songs it looks up by itself.
handlers[Channels.identifyStart] = ([trackIds], reply) =>
  isIdList(trackIds) && trackIds.length > 0 ? identifier.request(trackIds, reply) : undefined
handlers[Channels.identifyStop] = () => identifier.stopRequests()
// Whether the server looks up new songs by itself is one setting for every browser, kept on the server.
handlers[Channels.serverIdentifyNewSongs] = () => settings.identifyNewSongs()
handlers[Channels.setServerIdentifyNewSongs] = ([on]) => {
  if (typeof on !== 'boolean') throw new InvalidRequest('Expected on or off')
  settings.setIdentifyNewSongs(on)
  if (!on) identifier.turnedOff()
  // Every open browser's switch follows.
  events.send(Channels.serverIdentifyNewSongs, on)
  return on
}

// Every start catches up on what changed while the server was off. The first one reads the whole music folder. Songs
// a restart left waiting to be identified carry on too.
identifier.resume()
scanner.scan().then(
  (result) => console.log(`Scanned ${config.musicDir}: ${result.found} songs, ${result.added.length} new`),
  (error: unknown) => console.error('Scanning the music folder failed:', error instanceof Error ? error.message : error)
)
let scanTimer: NodeJS.Timeout | undefined
const scanSchedule = (): ScanSchedule => ({ defaultMinutes: config.scanMinutes, minutes: settings.scanInterval() })

function scheduleScans(minutes: number): void {
  clearInterval(scanTimer)
  if (!minutes) return
  scanTimer = setInterval(() => {
    scanner.scan().then(
      (result) => {
        if (result.added.length > 0) console.log(`Checked ${config.musicDir}: ${result.added.length} new songs`)
      },
      (error: unknown) => console.error('Checking the music folder failed:', error instanceof Error ? error.message : error)
    )
  }, minutes * 60_000)
}

scheduleScans(settings.scanInterval() ?? config.scanMinutes)
handlers[Channels.scanSchedule] = scanSchedule
handlers[Channels.setScanInterval] = ([value]) => {
  const minutes = value === null ? null : SCAN_INTERVALS.find((interval) => interval === value)
  if (minutes === undefined) throw new InvalidRequest('Invalid scan interval')
  if (minutes !== settings.scanInterval()) {
    settings.setScanInterval(minutes)
    scheduleScans(minutes ?? config.scanMinutes)
    events.send(Channels.scanSchedule, scanSchedule())
  }
  return scanSchedule()
}

// The web app is built next to the server, into server/dist/web.
const webDir = fileURLToPath(new URL('./web', import.meta.url))
if (!existsSync(webDir)) console.warn(`The web app isn't built (${webDir}), so only the API is served.`)

const app = createApp({
  version: __APP_VERSION__,
  trustProxy: config.trustProxy,
  auth,
  events,
  scanner,
  onMissingFile: missing.invalidate,
  handlers,
  webDir: existsSync(webDir) ? webDir : null
})
const server = serve({ fetch: app.fetch, port: config.port }, ({ port }) => {
  auth.publishSetupToken()
  console.log(`Encore Server ${__APP_VERSION__} is listening on port ${port}`)
  if (auth.needsSetup()) console.log('Open Encore in a browser and enter the token from setup-token in the data folder to choose a password.')
})

// Docker stops a container with SIGTERM, and the library is closed cleanly before leaving.
async function stop(): Promise<void> {
  if (stopping) return
  stopping = true
  if (scanTimer) clearInterval(scanTimer)
  watcher.close()
  identifier.close()
  server.close()
  await Promise.allSettled(saves)
  auth.close()
  settings.close()
  closeLibrary()
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
