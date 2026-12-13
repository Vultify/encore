import { existsSync, mkdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { Channels } from '../../src/shared/api'
import { setCoreHost } from '../../src/core/host'
import { coreHandlers, InvalidRequest } from '../../src/core/handlers'
import { closeLibrary, openLibrary } from '../../src/core/library/database'
import { importMusic } from '../../src/core/library/import'
import { createFolderWatcher } from '../../src/core/library/watch'
import { config } from './config'
import { openImage } from './images'
import { openAuth } from './auth'
import { createEvents } from './events'
import { createScanner } from './scan'
import { openSettings } from './settings'
import { createAutoIdentify } from './identify'
import { createApp } from './app'

declare const __APP_VERSION__: string

mkdirSync(config.dataDir, { recursive: true })
if (!statSync(config.musicDir, { throwIfNoEntry: false })?.isDirectory()) {
  console.warn(`The music folder ${config.musicDir} isn't there. Mount your music there, or set ENCORE_MUSIC_DIR.`)
}

setCoreHost({
  dataDir: config.dataDir,
  fetch,
  openImage,
  soundKey: () => config.acoustidKey,
  fpcalcPath: config.fpcalcPath
})
openLibrary()
const auth = openAuth(config.dataDir)
const settings = openSettings(config.dataDir)
const events = createEvents()
const autoIdentify = createAutoIdentify({ events, enabled: settings.identifyNewSongs, queue: settings.identifyQueue })

// Songs added to the music folder while the server runs show up without a rescan, as long as the folder is on the
// server's own drives. A network share or Docker Desktop doesn't pass changes on, so the folder is also read again
// every so often, and the web app's Scan now button reads it on the spot.
const watcher = createFolderWatcher(async (paths) => {
  const result = await importMusic(paths, { automatic: true }).catch(() => null)
  if (result && (result.added.length > 0 || result.updated.length > 0)) events.send(Channels.folderImport, result)
  if (result) autoIdentify.add(result.added)
})
watcher.watch([config.musicDir])
const scanner = createScanner(config.musicDir, events, {
  beforeScan: () => watcher.restart(),
  afterScan: (result) => autoIdentify.add(result.added)
})

const handlers = coreHandlers({ musicFolders: () => [config.musicDir] })
// Importing reads any path it's given, which is only safe from the desktop app's own drag and drop. The server
// only ever reads its music folder.
delete handlers[Channels.importPaths]
handlers[Channels.scanMusicFolders] = () => scanner.scan()
// A lookup from a browser goes ahead of the server's own lookups for new songs.
const identifyStart = handlers[Channels.identifyStart]
handlers[Channels.identifyStart] = (args, reply) => autoIdentify.giveWay(async () => identifyStart(args, reply))
handlers[Channels.identifyStop] = () => autoIdentify.stop()
// Whether the server looks up new songs by itself is one setting for every browser, kept on the server.
handlers[Channels.serverIdentifyNewSongs] = () => settings.identifyNewSongs()
handlers[Channels.setServerIdentifyNewSongs] = ([on]) => {
  if (typeof on !== 'boolean') throw new InvalidRequest('Expected on or off')
  settings.setIdentifyNewSongs(on)
  if (!on) autoIdentify.turnedOff()
  // Every open browser's switch follows.
  events.send(Channels.serverIdentifyNewSongs, on)
  return on
}

// Every start catches up on what changed while the server was off. The first one reads the whole music folder. Songs
// a restart left waiting to be identified carry on too.
autoIdentify.resume()
scanner.scan().then(
  (result) => console.log(`Scanned ${config.musicDir}: ${result.found} songs, ${result.added.length} new`),
  (error: unknown) => console.error('Scanning the music folder failed:', error instanceof Error ? error.message : error)
)
const scanTimer =
  config.scanMinutes > 0
    ? setInterval(() => {
        scanner.scan().then(
          (result) => {
            if (result.added.length > 0) console.log(`Checked ${config.musicDir}: ${result.added.length} new songs`)
          },
          (error: unknown) => console.error('Checking the music folder failed:', error instanceof Error ? error.message : error)
        )
      }, config.scanMinutes * 60_000)
    : null

// The web app is built next to the server, into server/dist/web.
const webDir = fileURLToPath(new URL('./web', import.meta.url))
if (!existsSync(webDir)) console.warn(`The web app isn't built (${webDir}), so only the API is served.`)

const app = createApp({
  version: __APP_VERSION__,
  trustProxy: config.trustProxy,
  auth,
  events,
  scanner,
  handlers,
  webDir: existsSync(webDir) ? webDir : null
})
const server = serve({ fetch: app.fetch, port: config.port }, ({ port }) => {
  console.log(`Encore Server ${__APP_VERSION__} is listening on port ${port}`)
  if (auth.needsSetup()) console.log('Open it in a browser to choose a password.')
})

// Docker stops a container with SIGTERM, and the library is closed cleanly before leaving.
function stop(): void {
  if (scanTimer) clearInterval(scanTimer)
  watcher.close()
  autoIdentify.close()
  server.close()
  auth.close()
  settings.close()
  closeLibrary()
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
