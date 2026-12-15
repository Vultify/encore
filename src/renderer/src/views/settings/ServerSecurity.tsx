import { useEffect, useId, useState, type FormEvent } from 'react'
import { PASSWORD_LENGTH, type ServerControls, type ServerDevice } from '@shared/api'
import { HttpWarning } from '@/components/HttpWarning'
import { Button } from '@/components/Button/Button'
import { ConfirmDialog } from '@/components/Dialog/Dialog'
import { clearNotice, notify } from '@/store/notice'
import styles from './settings.module.css'

type Security = NonNullable<ServerControls['security']>

const signOutWarning = "Couldn't confirm sign-out. Check Manage devices in Settings to see who still has access."
const date = (time: number): string => new Date(time).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })

export function DeviceList({ security }: { security: Security }) {
  const [devices, setDevices] = useState<ServerDevice[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)

  const load = async (): Promise<void> => {
    setError('')
    setBusy(true)
    try {
      setDevices(await security.devices())
      clearNotice(signOutWarning)
    } catch {
      setError("Couldn't load devices. Check your connection and try again.")
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => void load(), [security])

  const signOut = async (device?: ServerDevice): Promise<void> => {
    setConfirm(false)
    setBusy(true)
    setError('')
    try {
      if (!device) return await security.signOutAll()
      await security.revokeDevice(device.id)
      clearNotice(signOutWarning)
      setDevices((list) => list?.filter((other) => other.id !== device.id) ?? null)
    } catch {
      notify(signOutWarning, {
        persist: true,
        action: { label: 'Got it', run: () => {} }
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.serverForm}>
      {devices ? (
        <ul className={styles.devices} aria-label="Signed-in devices">
          {devices.map((device) => (
            <li className={styles.device} key={device.id}>
              <div className={styles.rowText}>
                <span className={styles.rowTitle}>
                  {device.name}
                  {device.current && <span className={styles.current}>This device</span>}
                </span>
                <span className={styles.rowDescription}>Signed in {date(device.createdAt)}</span>
                {!device.current && <span className={styles.rowDescription}>Last active {date(device.lastUsedAt)}</span>}
              </div>
              {!device.current && (
                <Button size="small" disabled={busy} onClick={() => void signOut(device)}>
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        !error && <p className={styles.rowDescription} role="status">Loading devices…</p>
      )}
      {error && (
        <p className={styles.formError} role="alert">
          {error}
        </p>
      )}
      <div className={styles.formActions}>
        {devices && (
          <Button size="small" disabled={busy} onClick={() => setConfirm(true)}>
            Sign out all devices
          </Button>
        )}
        {(devices || error) && (
          <Button size="small" disabled={busy} onClick={() => void load()}>
            {devices ? 'Refresh' : 'Retry'}
          </Button>
        )}
      </div>
      {confirm && (
        <ConfirmDialog
          title="Sign out all devices?"
          message="Everyone will need the server password to sign in again, including you on this browser."
          confirmLabel="Sign out all devices"
          onConfirm={() => void signOut()}
          onCancel={() => setConfirm(false)}
        />
      )}
    </div>
  )
}

const fields = [
  ['current', 'Current password'],
  ['password', 'New password'],
  ['repeat', 'Type it again']
]

export function PasswordChange({ security, onCancel }: { security: Security; onCancel: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const errorId = useId()

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const current = String(data.get('current'))
    const password = String(data.get('password'))
    if (password.length < PASSWORD_LENGTH.min) return setError(`Use at least ${PASSWORD_LENGTH.min} characters.`)
    if (password !== data.get('repeat')) return setError("The passwords don't match.")
    if (password === current) return setError('Choose a different password.')
    setError('')
    setBusy(true)
    try {
      await security.changePassword(current, password)
    } catch (failure) {
      setError(
        failure instanceof Error && 'status' in failure ? failure.message : "Couldn't confirm the password change. Try signing in again."
      )
      setBusy(false)
    }
  }

  return (
    <form className={styles.serverForm} onSubmit={(event) => void submit(event)} aria-describedby={error ? errorId : undefined}>
      <HttpWarning className={styles.formError} credentials="passwords" />
      {fields.map(([name, label]) => (
        <label className={styles.field} key={name}>
          {label}
          <input
            className={styles.input}
            type="password"
            name={name}
            autoComplete={name === 'current' ? 'current-password' : 'new-password'}
            autoFocus={name === 'current'}
            maxLength={PASSWORD_LENGTH.max}
            disabled={busy}
            required
          />
        </label>
      ))}
      {error && (
        <p id={errorId} className={styles.formError} role="alert">
          {error}
        </p>
      )}
      <div className={styles.formActions}>
        <Button size="small" type="submit" variant="primary" disabled={busy}>
          {busy ? 'Saving…' : 'Save password'}
        </Button>
        <Button size="small" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
