import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from '@playwright/test'
import { createSignInLimiter, openAuth, SESSION_IDLE_MS } from '../server/src/auth'

test('the password queue runs two checks, bounds waiting and releases a slot on failure', async () => {
  const limiter = createSignInLimiter()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let started = 0
  const jobs = Array.from({ length: 10 }, (_, i) => limiter.run('busy', async () => {
    started++
    await gate
    if (i === 0) throw new Error('check failed')
    return true
  }))
  expect(started).toBe(2)
  for (let i = 0; i < 10; i++) expect(await limiter.run('waiting', async () => true)).toBeNull()
  release()
  const results = await Promise.allSettled(jobs)
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(9)
  expect(started).toBe(10)
  expect(await limiter.run('waiting', async () => true)).toBe(true)
})

test('an older server keeps recent sessions and expires idle ones without counting event heartbeats', () => {
  const dir = mkdtempSync(join(tmpdir(), 'encore-idle-'))
  const db = new DatabaseSync(join(dir, 'server.db'))
  const day = 24 * 60 * 60 * 1000
  expect(SESSION_IDLE_MS).toBe(30 * day)
  db.exec('CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL)')
  const lastUsed = Date.now() - day
  for (const [token, used] of [['active', lastUsed], ['idle', Date.now() - 31 * day]] as const) {
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(createHash('sha256').update(token).digest('hex'), used, used)
  }
  db.close()
  let auth = openAuth(dir)
  try {
    expect(auth.checkSession('idle').signedIn).toBe(false)
    expect(auth.checkSession('active', false)).toEqual({ signedIn: true, renew: false })
    const devices = auth.devices('active')
    expect(devices).toMatchObject([{ name: 'Unknown device', current: true, lastUsedAt: lastUsed }])
    auth.close()
    auth = openAuth(dir)
    expect(auth.devices('active')).toEqual(devices)
    // A downgraded server still inserts only the original columns.
    auth.close()
    const older = new DatabaseSync(join(dir, 'server.db'))
    older.prepare('INSERT INTO sessions (token_hash, created_at, used_at) VALUES (?, ?, ?)').run(
      createHash('sha256').update('downgrade').digest('hex'), lastUsed, lastUsed
    )
    older.close()
    auth = openAuth(dir)
    const rolledBack = auth.devices('downgrade')[0]
    expect(rolledBack.id).toMatch(/^[a-f0-9]{32}$/)
    expect(auth.revokeDevice('active', rolledBack.id)).toBe(true)
    expect(auth.checkSession('active').renew).toBe(true)
    expect(auth.devices('active')[0].lastUsedAt).toBeGreaterThan(lastUsed)
    const desktop = auth.startSession('Encore desktop')
    expect(auth.devices(desktop)[0].name).toBe('Encore desktop')
    expect(auth.revokeDevice(desktop, devices[0].id)).toBe(true)
    expect(auth.checkSession('active').signedIn).toBe(false)
  } finally {
    auth.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('revoking the caller during a password change prevents the change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'encore-change-'))
  const auth = openAuth(dir)
  try {
    auth.publishSetupToken()
    const password = 'original password'
    expect(await auth.setUp(password, readFileSync(join(dir, 'setup-token'), 'utf8').trim())).toBe(true)
    const caller = auth.startSession()
    const other = auth.startSession()
    const change = auth.changePassword(caller, password, 'different password')
    auth.endSession(caller)
    expect(await change).toBe(false)
    expect(await auth.checkPassword(password)).toBe(true)
    expect(auth.checkSession(other).signedIn).toBe(true)
  } finally {
    auth.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
