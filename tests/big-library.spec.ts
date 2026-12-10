import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { MAX_IDS_PER_REQUEST } from '../src/shared/api'
import { startLookupServer, type LookupServer } from './fixtures/lookup-server'
import { launchEncore, makeDataDir, TempDirs } from './launch'

let app: ElectronApplication | undefined
let lookup: LookupServer | undefined
const temp = new TempDirs()

test.afterEach(async () => {
  await app?.close()
  app = undefined
  await lookup?.close()
  lookup = undefined
  temp.removeAll()
})

test('identifying more songs than one request can carry looks them all up in one review', async () => {
  test.setTimeout(180_000)
  const count = MAX_IDS_PER_REQUEST + 1
  const dataDir = temp.keep(makeDataDir())
  const music = temp.make('encore-big-')

  // Opening Encore once creates the library. Then the songs go straight into it, which is far quicker than reading
  // ten thousand files. Each one points at a real, empty file so none show as missing.
  ;({ app } = await launchEncore(dataDir))
  await app.close()
  app = undefined
  const db = new DatabaseSync(join(dataDir, 'library.db'))
  const insert = db.prepare("INSERT INTO tracks (location, location_key, format, title, added_at) VALUES (?, ?, 'mp3', ?, 0)")
  db.exec('BEGIN')
  for (let i = 0; i < count; i++) {
    const path = join(music, `song-${i}.mp3`)
    writeFileSync(path, '')
    insert.run(path, path.toLowerCase(), `Song ${i}`)
  }
  db.exec('COMMIT')
  db.close()

  lookup = await startLookupServer({})
  const encore = await launchEncore(dataDir, { ENCORE_LOOKUP_URL: lookup.url })
  app = encore.app
  const library = encore.page.getByRole('region', { name: 'Library' })
  await library.getByRole('tab', { name: 'Local files' }).click()
  await library.getByRole('button', { name: 'Identify songs' }).click()

  await expect.poll(() => lookup!.terms.length, { timeout: 150_000 }).toBe(count)
})
