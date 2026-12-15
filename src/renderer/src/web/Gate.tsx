import { lazy, Suspense, useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { notifyScanIssue } from '@/store/notice'
import { PASSWORD_LENGTH, type ScanState, type ScanIssue } from '@shared/api'
import { HttpWarning } from '@/components/HttpWarning'
import { Button } from '@/components/Button/Button'
import { LogoMark } from '@/components/icons'
import { serverStatus, ServerError, setUpPassword, signIn, type ServerStatus } from './client'
import styles from './Gate.module.css'

// The app loads only once signed in, so the sign-in screen doesn't wait for the whole interface.
const App = lazy(() => import('../App'))

// How often the first scan's progress is checked while it runs.
const SCAN_POLL_MS = 1000

type Stage =
  | { name: 'loading' }
  | { name: 'unreachable' }
  | { name: 'setup' }
  | { name: 'sign-in' }
  | { name: 'scanning'; scan: ScanState }
  | { name: 'ready'; issue?: ScanIssue }

// What to show for the server's status. The first scan of an empty library gets its own screen with progress, so the
// library doesn't open empty. Later scans run behind the app, which shows songs as they arrive.
function stageFor(status: ServerStatus): Stage {
  if (status.needsSetup) return { name: 'setup' }
  if (!status.signedIn) return { name: 'sign-in' }
  if (status.scan.scanning && status.songs === 0) return { name: 'scanning', scan: status.scan }
  return { name: 'ready', issue: status.scan.issue }
}

// Stands in front of the web app: picks the first password on a new server, signs in, and waits out the first scan.
export function Gate() {
  const [stage, setStage] = useState<Stage>({ name: 'loading' })

  const refresh = useCallback(async (): Promise<void> => {
    const status = await serverStatus().catch(() => null)
    setStage(status ? stageFor(status) : { name: 'unreachable' })
  }, [])

  useEffect(() => void refresh(), [refresh])

  useEffect(() => {
    if (stage.name === 'ready' && stage.issue) notifyScanIssue(stage.issue)
  }, [stage])

  // Polls the first scan until it's done. Stopping on any other stage also stops the polling.
  const scanning = stage.name === 'scanning'
  useEffect(() => {
    if (!scanning) return
    const timer = window.setInterval(async () => {
      const status = await serverStatus().catch(() => null)
      if (!status) return
      const next = stageFor(status)
      // Once this screen is up, the library waits for the whole scan rather than opening on the first songs saved.
      // When it's done the library opens, even if the folder turned out to be empty.
      setStage(next.name === 'ready' && status.scan.scanning ? { name: 'scanning', scan: status.scan } : next)
    }, SCAN_POLL_MS)
    return () => window.clearInterval(timer)
  }, [scanning])

  switch (stage.name) {
    case 'loading':
      return <Screen title="Connecting to Encore Server" busy />
    case 'unreachable':
      return (
        <Screen title="Can't reach Encore Server">
          <p className={styles.text}>Check that the server is running and that this device is on the same network, then try again.</p>
          <Button variant="primary" onClick={() => void refresh()}>
            Try again
          </Button>
        </Screen>
      )
    case 'setup':
      return (
        <PasswordForm
          key="setup"
          title="Welcome to Encore Server"
          description="Paste the code from the setup-token file in your server's data folder, then choose a password for all your devices."
          action="Set password"
          setup
          onDone={refresh}
        />
      )
    case 'sign-in':
      return (
        <PasswordForm
          title="Sign in to Encore"
          description="Enter the password chosen when this server was set up."
          action="Sign in"
          onDone={refresh}
        />
      )
    case 'scanning':
      return <ScanProgress scan={stage.scan} />
    case 'ready':
      return (
        <Suspense fallback={<Screen title="Opening your library" busy />}>
          <App />
        </Suspense>
      )
  }
}

function Screen({ title, busy = false, children }: { title: string; busy?: boolean; children?: ReactNode }) {
  return (
    <main className={styles.screen}>
      <div className={styles.glow} aria-hidden="true" />
      <section className={styles.card} aria-label={title} aria-busy={busy || undefined}>
        <span className={styles.mark}>
          <LogoMark />
        </span>
        <h1 className={styles.title}>{title}</h1>
        {children}
      </section>
    </main>
  )
}

interface PasswordFormProps {
  title: string
  description: string
  action: string
  setup?: boolean
  onDone: () => Promise<void>
}

function PasswordForm({ title, description, action, setup = false, onDone }: PasswordFormProps) {
  const tokenId = useId()
  const passwordId = useId()
  const repeatId = useId()
  const errorId = useId()
  const [setupToken, setSetupToken] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [error, setError] = useState<{ message: string; field?: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const validation = (id: string) => error?.field === id ? { 'aria-describedby': errorId, 'aria-invalid': true } : {}

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (setup && !setupToken.trim()) {
      setError({ message: 'Enter the setup token from the server.', field: tokenId })
      return
    }
    if (setup && password.length < PASSWORD_LENGTH.min) {
      setError({ message: `Use at least ${PASSWORD_LENGTH.min} characters.`, field: passwordId })
      return
    }
    if (setup && password !== repeat) {
      setError({ message: "The passwords don't match.", field: repeatId })
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (setup) await setUpPassword(password, setupToken.trim())
      else await signIn(password)
      await onDone()
    } catch (failure) {
      // Someone else finished setting up first, so this device signs in instead.
      if (failure instanceof ServerError && failure.status === 409) return onDone()
      setError({
        message: failure instanceof ServerError ? failure.message : "Couldn't reach Encore Server. Try again.",
        field: failure instanceof ServerError && failure.status === 401 ? (setup ? tokenId : passwordId) : undefined
      })
      setBusy(false)
    }
  }

  return (
    <Screen title={title}>
      <p className={styles.text}>{description}</p>
      <form className={styles.form} onSubmit={(event) => void submit(event)} noValidate>
        <HttpWarning className={styles.error} credentials={setup ? 'setup token and password' : 'password'} />
        {setup && (
          <>
            <label className={styles.label} htmlFor={tokenId}>
              Setup token
            </label>
            <input
              id={tokenId}
              className={styles.input}
              type="password"
              autoComplete="one-time-code"
              autoFocus
              value={setupToken}
              {...validation(tokenId)}
              onChange={(event) => setSetupToken(event.target.value)}
            />
          </>
        )}
        <label className={styles.label} htmlFor={passwordId}>
          {setup ? 'New password' : 'Password'}
        </label>
        <input
          id={passwordId}
          className={styles.input}
          type="password"
          autoComplete={setup ? 'new-password' : 'current-password'}
          autoFocus={!setup}
          maxLength={PASSWORD_LENGTH.max}
          value={password}
          {...validation(passwordId)}
          onChange={(event) => setPassword(event.target.value)}
        />
        {setup && (
          <>
            <label className={styles.label} htmlFor={repeatId}>
              Type it again
            </label>
            <input
              id={repeatId}
              className={styles.input}
              type="password"
              autoComplete="new-password"
              maxLength={PASSWORD_LENGTH.max}
              value={repeat}
              {...validation(repeatId)}
              onChange={(event) => setRepeat(event.target.value)}
            />
          </>
        )}
        {error && (
          <p id={errorId} className={styles.error} role="alert">
            {error.message}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={busy || !password}>
          {busy ? 'One moment…' : action}
        </Button>
      </form>
    </Screen>
  )
}

function ScanProgress({ scan }: { scan: ScanState }) {
  const percent = scan.total > 0 ? Math.round((scan.done / scan.total) * 100) : 0
  return (
    <Screen title="Reading your music" busy>
      <p className={styles.text}>
        {scan.total > 0
          ? `${scan.done.toLocaleString()} of ${scan.total.toLocaleString()} songs. This only happens once, and your library opens when it's done.`
          : 'Looking through the music folder. This only happens once.'}
      </p>
      <span className={styles.progress} role="progressbar" aria-label="Scan" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <span className={styles.progressFill} style={{ width: `${percent}%` }} />
      </span>
    </Screen>
  )
}
