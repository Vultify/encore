import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { makeTune } from './fixtures/audio'
import { startLookupServer, type LookupServer } from './fixtures/lookup-server'
import { importFolder, launchEncore, makeDataDir, TempDirs } from './launch'

let app: ElectronApplication
let page: Page
let musicDir: string
let lookup: LookupServer
let library: Locator
const temp = new TempDirs()

const id = (n: number): string => `0000000${n}-0000-4000-8000-00000000000${n}`.slice(-36)
const LINKIN = [{ name: 'Linkin Park' }]

// Shaped like AcoustID's real answer for "Numb": the album, the single, a compilation, a live bootleg, and a video set.
const NUMB_BY_SOUND = {
  status: 'ok',
  results: [
    {
      score: 0.98,
      recordings: [
        {
          id: id(1),
          title: 'Numb',
          artists: LINKIN,
          duration: 20,
          releasegroups: [
            {
              id: id(2),
              title: 'Meteora',
              type: 'Album',
              artists: LINKIN,
              releases: [
                { id: id(3), date: { year: 2014 }, mediums: [{ position: 2, tracks: [{ position: 6 }] }] },
                { id: id(4), date: { year: 2003 }, mediums: [{ position: 1, tracks: [{ position: 13 }] }] }
              ]
            },
            { id: id(5), title: 'Numb', type: 'Single', artists: LINKIN, releases: [{ id: id(6), date: { year: 2003 } }] },
            { id: id(7), title: 'Greatest Hits', type: 'Album', secondarytypes: ['Compilation'], artists: LINKIN, releases: [] },
            { id: id(8), title: 'Live in Colorado', type: 'Album', secondarytypes: ['Live'], artists: LINKIN, releases: [] },
            { id: id(9), title: 'Meteora Collection', type: 'Other', artists: LINKIN, releases: [] }
          ]
        }
      ]
    }
  ]
}

test.beforeAll(async () => {
  // Only songs found by sound live in the sound answer. The name search knows just Numb by Linkin Park.
  lookup = await startLookupServer(
    {
      'linkin park numb': [
        { trackId: 1, trackName: 'Numb', artistName: 'Linkin Park', collectionName: 'Meteora', trackNumber: 13, releaseDate: '2003-03-25T08:00:00Z', trackTimeMillis: 20_000 }
      ]
    },
    [],
    NUMB_BY_SOUND
  )
})

test.afterAll(async () => {
  await lookup.close()
})

test.beforeEach(async () => {
  musicDir = mkdtempSync(join(tmpdir(), 'encore-sound-'))
  lookup.soundLookups.length = 0
  lookup.links.length = 0
})

test.afterEach(async () => {
  await app.close()
  rmSync(musicDir, { recursive: true, force: true })
  temp.removeAll()
})

// The key stands in for the one connecting to AcoustID gives, so most tests can skip connecting.
async function start(files: Record<string, Buffer>, key = 'test-key', dataDir?: string, appKey = 'test-app'): Promise<void> {
  for (const [name, data] of Object.entries(files)) writeFileSync(join(musicDir, name), data)
  const encore = await launchEncore(dataDir, {
    ENCORE_LOOKUP_URL: lookup.url,
    ENCORE_ACOUSTID_URL: lookup.acoustidUrl,
    ENCORE_COVERART_URL: lookup.coverArtUrl,
    ENCORE_ACOUSTID_KEY: key,
    ENCORE_ACOUSTID_APP_KEY: appKey
  })
  app = encore.app
  page = encore.page
  library = page.getByRole('region', { name: 'Library' })
  await importFolder(page, musicDir)
  await page.reload()
  await library.getByRole('tab', { name: 'Local files' }).click()
}

const row = (title: string): Locator => library.getByRole('list', { name: 'Local files' }).getByRole('listitem').filter({ hasText: title })
const matches = (): Locator => library.getByRole('list', { name: 'Matches' }).getByRole('button')

async function identify(title: string): Promise<void> {
  await row(title).click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Identify song', exact: true }).click()
}

test('a song with a meaningless name is recognized by its sound, clearly marked as maybe wrong', async () => {
  await start({ 'track01.wav': makeTune(20) })
  await identify('track01')

  await expect(library.getByRole('note')).toContainText('Found by listening')
  await expect(matches().nth(0)).toHaveAccessibleName('Numb by Linkin Park, on Meteora')
  await expect(matches().nth(0)).toContainText('Closest by sound')
  await expect(matches().nth(0)).toContainText('Meteora · 2003')
  await expect(library.getByRole('list', { name: 'Matches' })).not.toContainText('Meteora Collection')
  await expect.poll(() => matches().nth(0).locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/sound-match.png' })

  // Only the fingerprint and the keys went to AcoustID, never the audio itself.
  expect(lookup.soundLookups).toHaveLength(1)
  const sent = lookup.soundLookups[0]
  expect(Object.keys(sent).sort()).toEqual(['client', 'duration', 'fingerprint', 'format', 'meta', 'user'])
  expect(sent.client).toBe('test-app')
  expect(sent.user).toBe('test-key')
  expect(Number(sent.duration)).toBe(20)
  expect(sent.fingerprint.length).toBeGreaterThan(20)

  await library.getByRole('button', { name: 'Use this match' }).click()
  await library.getByRole('button', { name: 'Back to Local files' }).click()
  await expect(row('Numb')).toContainText('Linkin Park · Meteora')
  await expect.poll(() => row('Numb').locator('img').first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
})

test('a song found by name never needs to be listened to', async () => {
  await start({ 'Linkin Park - Numb.wav': makeTune(20) })
  await Promise.all([lookup.nextSearchReply(), identify('Numb')])
  await expect(matches().nth(0)).toContainText('Best match')
  await expect(library.getByRole('note')).toHaveCount(0)
  expect(lookup.soundLookups).toHaveLength(0)
})

// Fingerprinting runs in a separate process. Check the notification once the lookup service
// has answered, so a slow process launch doesn't consume the time allowed for the UI to react.
async function identifyWithRejectedKey(): Promise<void> {
  await Promise.all([lookup.nextSoundReply(), identify('track01')])
  expect(lookup.soundLookups).toHaveLength(1)
}

test('a key AcoustID turns down stops the run with a message saying how to fix it', async () => {
  await start({ 'track01.wav': makeTune(20) }, 'bad-key')
  await identifyWithRejectedKey()
  const message = page.getByRole('status').filter({ hasText: 'Encore is no longer connected to AcoustID' })
  await expect(message).toBeVisible()
  await expect(message).toContainText('Connect it again under Music in Settings.')
})

test("AcoustID rejecting Encore's own key asks for an update", async () => {
  await start({ 'track01.wav': makeTune(20) }, 'test-key', undefined, 'bad-app')
  await identifyWithRejectedKey()
  await expect(page.getByRole('status').filter({ hasText: "AcoustID isn't accepting this version of Encore" })).toBeVisible()
})

async function soundRow(): Promise<Locator> {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click()
  return page.getByRole('region', { name: 'Music' })
}

test('connecting to AcoustID turns sound matching on, keeps the key locked away, and can be undone', async () => {
  const dataDir = temp.keep(makeDataDir())
  // A key pasted before connecting existed is dropped, since it can't stand in for the person's own.
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ soundKey: { value: 'old' } }))
  await start({ 'track01.wav': makeTune(20) }, '', dataDir)
  await expect.poll(() => readFileSync(join(dataDir, 'settings.json'), 'utf8')).not.toContain('soundKey')

  // Not connected, sound matching stays off and nothing is sent to AcoustID.
  await identify('track01')
  await expect(library.getByText('No matches found')).toBeVisible()
  expect(lookup.soundLookups).toHaveLength(0)

  let music = await soundRow()
  // Playwright starts Electron with --password-store=basic, which on Linux means no keyring. Encore won't keep the
  // key then, rather than leave it readable on disk, so it says so before anyone approves anything.
  if (process.platform === 'linux') {
    await music.getByRole('button', { name: 'Connect to AcoustID' }).click()
    await expect(music.getByText("There's no keyring to lock the connection away safely")).toBeVisible()
    await expect(music.getByRole('link', { name: 'Open acoustid.org' })).toHaveCount(0)
    expect(lookup.links).toHaveLength(0)
    return
  }

  // Turned down at acoustid.org, it says so and offers to connect again.
  await music.getByRole('button', { name: 'Connect to AcoustID' }).click()
  await expect(music.getByRole('link', { name: 'Open acoustid.org' })).toHaveAttribute('href', 'https://acoustid.org/link?code=CODE-1')
  // acoustid.org's sign-in doesn't lead on to the approval page, so the note says to open it again afterward.
  await expect(music.getByText('come back here afterward and open it again')).toBeVisible()
  expect(lookup.links[0].device).not.toBe('')
  lookup.links[0].state = 'declined'
  await expect(music.getByText('The connection was turned down at acoustid.org.')).toBeVisible()

  // Approved, Encore notices by itself.
  await music.getByRole('button', { name: 'Connect to AcoustID' }).click()
  await expect(music.getByRole('link', { name: 'Open acoustid.org' })).toHaveAttribute('href', 'https://acoustid.org/link?code=CODE-2')
  lookup.links[1].state = 'approved'
  await expect(music.getByText('Connected')).toBeVisible()
  await page.screenshot({ path: 'test-results/settings-sound-connected.png' })

  // The key is encrypted on disk, never written out as plain text.
  await expect.poll(() => readFileSync(join(dataDir, 'settings.json'), 'utf8')).toContain('"acoustidKey"')
  expect(readFileSync(join(dataDir, 'settings.json'), 'utf8')).not.toContain('Linked2Key')

  // It's still there after a restart, and identifying by sound sends it.
  await app.close()
  await start({}, '', dataDir)
  await identify('track01')
  await expect(matches().nth(0)).toContainText('Closest by sound')
  expect(lookup.soundLookups.at(-1)?.user).toBe('Linked2Key')

  // Disconnected at acoustid.org, Settings notices and offers to connect again.
  lookup.links[1].state = 'revoked'
  music = await soundRow()
  await expect(music.getByText('Encore was disconnected at acoustid.org.')).toBeVisible()
  await expect(music.getByRole('button', { name: 'Connect to AcoustID' })).toBeVisible()
  await expect.poll(() => readFileSync(join(dataDir, 'settings.json'), 'utf8')).not.toContain('acoustidKey')

  // Connected again and then disconnected here, it stays off after a restart and nothing is sent.
  await music.getByRole('button', { name: 'Connect to AcoustID' }).click()
  lookup.links[2].state = 'approved'
  await expect(music.getByText('Connected')).toBeVisible()
  await music.getByRole('button', { name: 'Disconnect' }).click()
  await expect(music.getByRole('button', { name: 'Connect to AcoustID' })).toBeVisible()
  await app.close()
  lookup.soundLookups.length = 0
  await start({}, '', dataDir)
  await identify('track01')
  await expect(library.getByText('No matches found')).toBeVisible()
  expect(lookup.soundLookups).toHaveLength(0)
})
