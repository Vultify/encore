import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { PASSWORD_LENGTH } from '../../src/shared/api'

// The server's one password and its signed-in browsers and apps, kept in server.db beside the library. Deleting
// server.db while the server is stopped resets the password without touching the library.

const hash = promisify(scrypt) as (password: string, salt: Buffer, length: number, options: { N: number; r: number; p: number }) => Promise<Buffer>

// Node's standard scrypt cost. Each check takes a moment on purpose, which slows down guessing.
const SCRYPT = { N: 16_384, r: 8, p: 1 }
const KEY_LENGTH = 64

export const PASSWORD_MIN = PASSWORD_LENGTH.min
export const PASSWORD_MAX = PASSWORD_LENGTH.max

// A device stays signed in until it goes this long without using the server.
export const SESSION_IDLE_MS = 180 * 24 * 60 * 60 * 1000
// How often a session's last use is written down, so streaming doesn't write to the database on every request.
const TOUCH_EVERY_MS = 60 * 60 * 1000

export const isPassword = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= PASSWORD_MIN && value.length <= PASSWORD_MAX

// Only a hash of each session token is stored, so reading server.db doesn't sign anyone in.
const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex')

export interface Auth {
  needsSetup: () => boolean
  publishSetupToken: () => void
  // Only the server owner can set the first password.
  setUp: (password: string, setupToken: unknown) => Promise<boolean>
  checkPassword: (password: string) => Promise<boolean>
  // A new session token for a device that just signed in.
  startSession: () => string
  // Whether the token belongs to a signed-in device, and whether its cookie should be sent again so the browser
  // keeps it as long as the server does.
  checkSession: (token: string | undefined) => { signedIn: boolean; renew: boolean }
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

  const stored = (): { salt: Uint8Array; hash: Uint8Array } | undefined =>
    db.prepare('SELECT salt, hash FROM password WHERE id = 1').get() as { salt: Uint8Array; hash: Uint8Array } | undefined

  const tokenPath = join(dataDir, 'setup-token')
  let setupToken: string | null = null

  // Remembered between requests so a signed-in check doesn't write to the database each time.
  const lastTouched = new Map<string, number>()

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

    async checkPassword(password) {
      const saved = stored()
      if (!saved) return false
      const key = await hash(password, Buffer.from(saved.salt), KEY_LENGTH, SCRYPT)
      return key.length === saved.hash.length && timingSafeEqual(key, saved.hash)
    },

    startSession() {
      dropIdleSessions()
      const token = randomBytes(32).toString('base64url')
      const now = Date.now()
      db.prepare('INSERT INTO sessions (token_hash, created_at, used_at) VALUES (?, ?, ?)').run(tokenHash(token), now, now)
      return token
    },

    checkSession(token) {
      const signedOut = { signedIn: false, renew: false }
      if (!token || token.length > 100) return signedOut
      const key = tokenHash(token)
      const now = Date.now()
      const row = db.prepare('SELECT used_at FROM sessions WHERE token_hash = ?').get(key) as { used_at: number } | undefined
      if (!row) return signedOut
      if (now - row.used_at > SESSION_IDLE_MS) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(key)
        lastTouched.delete(key)
        return signedOut
      }
      if (now - (lastTouched.get(key) ?? row.used_at) > TOUCH_EVERY_MS) {
        db.prepare('UPDATE sessions SET used_at = ? WHERE token_hash = ?').run(now, key)
        lastTouched.set(key, now)
        return { signedIn: true, renew: true }
      }
      return { signedIn: true, renew: false }
    },

    endSession(token) {
      const key = tokenHash(token)
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(key)
      lastTouched.delete(key)
    },

    close: () => db.close()
  }
}

// Counts password tries from each address. After too many in a short time, that address has to wait before trying
// again. Each try counts the moment it starts, before the slow password check, so sending many at once doesn't get
// more guesses. Only a right password clears the count.
export function createSignInLimiter({ attempts = 10, windowMs = 15 * 60 * 1000 } = {}) {
  const tries = new Map<string, number[]>()
  const recent = (address: string, now: number): number[] => (tries.get(address) ?? []).filter((at) => now - at < windowMs)

  return {
    // Counts a try and returns 0, or returns the seconds this address has to wait without counting it.
    attempt(address: string): number {
      const now = Date.now()
      const kept = recent(address, now)
      if (kept.length >= attempts) {
        tries.set(address, kept)
        return Math.ceil((kept[0] + windowMs - now) / 1000)
      }
      // Addresses with no recent tries are dropped as others come in, so the list can't grow without end.
      for (const [other, times] of tries) if (times.every((at) => now - at >= windowMs)) tries.delete(other)
      tries.set(address, [...kept, now])
      return 0
    },
    succeeded(address: string): void {
      tries.delete(address)
    }
  }
}
