import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { PASSWORD_LENGTH, type ServerDevice } from '../../src/shared/api'

// The server's one password and its signed-in browsers and apps, kept in server.db beside the library. Deleting
// server.db while the server is stopped resets the password without touching the library.

const hash = promisify(scrypt) as (password: string, salt: Buffer, length: number, options: { N: number; r: number; p: number }) => Promise<Buffer>

// Node's standard scrypt cost. Each check takes a moment on purpose, which slows down guessing.
const SCRYPT = { N: 16_384, r: 8, p: 1 }
const KEY_LENGTH = 64

export const PASSWORD_MIN = PASSWORD_LENGTH.min
export const PASSWORD_MAX = PASSWORD_LENGTH.max

// A device stays signed in until it goes this long without using the server.
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000
// How often a session's last use is written down, so streaming doesn't write to the database on every request.
const TOUCH_EVERY_MS = 60 * 60 * 1000

export const isPassword = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= PASSWORD_MIN && value.length <= PASSWORD_MAX

// Only a hash of each session token is stored, so reading server.db doesn't sign anyone in.
const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex')

// Keep only a recognizable label. Browser headers can be spoofed and are never used for authorization.
function deviceName(agent = ''): string {
  if (agent === 'Encore desktop') return agent
  let browser = 'Browser'
  if (/Edg[A-Za-z]*\//.test(agent)) browser = 'Edge'
  else if (/Firefox|FxiOS/.test(agent)) browser = 'Firefox'
  else if (/Chrome|CriOS/.test(agent)) browser = 'Chrome'
  else if (agent.includes('Safari')) browser = 'Safari'

  if (/iPhone|iPod/.test(agent)) return `${browser} on iPhone`
  if (agent.includes('iPad')) return `${browser} on iPad`
  if (agent.includes('Android')) return `${browser} on Android`
  if (agent.includes('Windows')) return `${browser} on Windows`
  if (agent.includes('Macintosh')) return `${browser} on Mac`
  if (agent.includes('Linux')) return `${browser} on Linux`
  return browser === 'Browser' ? 'Unknown device' : browser
}

export interface Auth {
  needsSetup: () => boolean
  publishSetupToken: () => void
  // Only the server owner can set the first password.
  setUp: (password: string, setupToken: unknown) => Promise<boolean>
  checkPassword: (password: string) => Promise<boolean>
  // A new session token for a device that just signed in.
  startSession: (agent?: string) => string
  devices: (token: string) => ServerDevice[]
  revokeDevice: (token: string, id: string) => boolean
  endAll: () => void
  changePassword: (token: string, current: string, next: string) => Promise<boolean>
  // Whether the token belongs to a signed-in device, and whether its cookie should be sent again so the browser
  // keeps it as long as the server does.
  checkSession: (token: string | undefined, touch?: boolean) => { signedIn: boolean; renew: boolean }
  endSession: (token: string) => void
  close: () => void
}

export function openAuth(dataDir: string): Auth {
  const db = new DatabaseSync(join(dataDir, 'server.db'))
  db.exec('PRAGMA journal_mode = WAL')
  db.exec(`CREATE TABLE IF NOT EXISTS password (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    salt BLOB NOT NULL,
    hash BLOB NOT NULL,
    set_at INTEGER NOT NULL
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    used_at INTEGER NOT NULL
  )`)

  const transaction = (work: () => void): void => {
    db.exec('BEGIN IMMEDIATE')
    try {
      work()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  // Older sessions have no device details. Give them stable public IDs without exposing token hashes.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'device_id'").get()) {
    transaction(() => db.exec(`
      ALTER TABLE sessions ADD COLUMN device_id TEXT;
      ALTER TABLE sessions ADD COLUMN name TEXT NOT NULL DEFAULT 'Unknown device';
      CREATE UNIQUE INDEX session_device ON sessions(device_id);
    `))
  }

  // A downgraded server can still insert rows with only the original columns.
  db.exec('UPDATE sessions SET device_id = lower(hex(randomblob(16))) WHERE device_id IS NULL')

  const stored = (): { salt: Uint8Array; hash: Uint8Array } | undefined =>
    db.prepare('SELECT salt, hash FROM password WHERE id = 1').get() as { salt: Uint8Array; hash: Uint8Array } | undefined

  const checkPassword = async (password: string): Promise<boolean> => {
    const saved = stored()
    if (!saved) return false
    const key = await hash(password, Buffer.from(saved.salt), KEY_LENGTH, SCRYPT)
    return key.length === saved.hash.length && timingSafeEqual(key, saved.hash)
  }

  const tokenPath = join(dataDir, 'setup-token')
  let setupToken: string | null = null

  // Sessions whose browsers went quiet for too long, and so never send their cookie again.
  const dropIdleSessions = (): void => {
    db.prepare('DELETE FROM sessions WHERE used_at < ?').run(Date.now() - SESSION_IDLE_MS)
  }
  dropIdleSessions()

  return {
    needsSetup: () => stored() === undefined,

    // Only publish after binding the port, so a failed second start leaves the live token alone.
    // Replace the file atomically without following an old link or inheriting its permissions.
    publishSetupToken() {
      if (stored()) return
      const temporary = join(dataDir, `.setup-${randomBytes(12).toString('hex')}`)
      setupToken = randomBytes(24).toString('base64url')
      writeFileSync(temporary, setupToken + '\n', { mode: 0o600, flag: 'wx' })
      renameSync(temporary, tokenPath)
    },

    async setUp(password, given) {
      if (!setupToken || typeof given !== 'string' || given.length !== setupToken.length || stored()) return false
      const candidate = Buffer.from(given)
      if (candidate.length !== setupToken.length || !timingSafeEqual(candidate, Buffer.from(setupToken))) return false
      const salt = randomBytes(16)
      const key = await hash(password, salt, KEY_LENGTH, SCRYPT)
      // Two first-run requests at once both pass the check above, and only the first one's password may stick.
      const result = db.prepare('INSERT OR IGNORE INTO password (id, salt, hash, set_at) VALUES (1, ?, ?, ?)').run(salt, key, Date.now())
      if (!result.changes) return false
      setupToken = null
      try {
        unlinkSync(tokenPath)
      } catch {
        // The password is already committed, so cleanup failure must not prevent sign-in.
        console.warn('Could not remove the expired setup-token file.')
      }
      return true
    },

    checkPassword,

    async changePassword(token, current, next) {
      if (!(await checkPassword(current))) return false
      const salt = randomBytes(16)
      const key = await hash(next, salt, KEY_LENGTH, SCRYPT)
      // Signing out or changing the password elsewhere during either hash invalidates this request.
      if (!this.checkSession(token, false).signedIn) return false
      transaction(() => {
        db.prepare('UPDATE password SET salt = ?, hash = ?, set_at = ? WHERE id = 1').run(salt, key, Date.now())
        db.exec('DELETE FROM sessions')
      })
      return true
    },

    startSession(agent) {
      dropIdleSessions()
      const token = randomBytes(32).toString('base64url')
      const now = Date.now()
      db.prepare(`INSERT INTO sessions (token_hash, created_at, used_at, device_id, name)
        VALUES (?, ?, ?, lower(hex(randomblob(16))), ?)`).run(tokenHash(token), now, now, deviceName(agent))
      return token
    },

    devices(token) {
      dropIdleSessions()
      const rows = db.prepare(`SELECT device_id AS id, name, created_at AS createdAt, used_at AS lastUsedAt,
        token_hash = ? AS isCurrent FROM sessions ORDER BY isCurrent DESC, used_at DESC`).all(tokenHash(token))
      return rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        createdAt: Number(row.createdAt),
        lastUsedAt: Number(row.lastUsedAt),
        current: Boolean(row.isCurrent)
      }))
    },

    revokeDevice(token, id) {
      return db.prepare('DELETE FROM sessions WHERE device_id = ? AND token_hash <> ?').run(id, tokenHash(token)).changes === 1
    },

    endAll() {
      db.exec('DELETE FROM sessions')
    },

    checkSession(token, touch = true) {
      const signedOut = { signedIn: false, renew: false }
      if (!token || token.length > 100) return signedOut
      const key = tokenHash(token)
      const now = Date.now()
      const row = db.prepare('SELECT used_at FROM sessions WHERE token_hash = ?').get(key) as { used_at: number } | undefined
      if (!row) return signedOut
      if (now - row.used_at > SESSION_IDLE_MS) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(key)
        return signedOut
      }
      if (touch && now - row.used_at > TOUCH_EVERY_MS) {
        db.prepare('UPDATE sessions SET used_at = ? WHERE token_hash = ?').run(now, key)
        return { signedIn: true, renew: true }
      }
      return { signedIn: true, renew: false }
    },

    endSession(token) {
      const key = tokenHash(token)
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(key)
    },

    close: () => db.close()
  }
}

// Counts password tries from each address. After too many in a short time, that address has to wait before trying
// again. Each try counts the moment it starts, before the slow password check, so sending many at once doesn't get
// more guesses. Only a right password clears the count.
export function createSignInLimiter({ attempts = 10, windowMs = 15 * 60 * 1000 } = {}) {
  // Each scrypt uses about 16 MiB. Leave worker threads available for music files and bound the
  // queue across addresses, even behind a proxy. A finishing check hands its slot to the next waiter.
  let running = 0
  const waiting: (() => void)[] = []
  const tries = new Map<string, number[]>()
  const recent = (address: string, now: number): number[] => (tries.get(address) ?? []).filter((at) => now - at < windowMs)

  return {
    // Return the check result, seconds to wait for this address, or null if the server is full.
    async run(address: string, check: () => Promise<boolean>): Promise<boolean | number | null> {
      const now = Date.now()
      const kept = recent(address, now)
      if (kept.length >= attempts) {
        tries.set(address, kept)
        return Math.ceil((kept[0] + windowMs - now) / 1000)
      }
      if (waiting.length >= 8) return null
      // Addresses with no recent tries are dropped as others come in, so the list can't grow without end.
      for (const [other, times] of tries) if (times.every((at) => now - at >= windowMs)) tries.delete(other)
      tries.set(address, [...kept, now])
      if (running < 2) running++
      else await new Promise<void>((resolve) => waiting.push(resolve))
      try {
        return await check()
      } finally {
        const next = waiting.shift()
        if (next) next()
        else running--
      }
    },
    succeeded(address: string): void {
      tries.delete(address)
    }
  }
}
