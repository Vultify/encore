import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ACCENT_PRESETS,
  DEFAULT_MINI_PLAYER_SHORTCUT,
  hasNewVersion,
  PASSWORD_LENGTH,
  roundMixSize,
  SCAN_INTERVALS,
  SERVER_BUSY,
  TOP_MIX,
  type AccentChoice,
  type MotionChoice,
  type NewVersion,
  type PreferenceChanges,
  type ScanInterval,
  type ScanSchedule,
  type ServerConnection,
  type SoundConnection,
  type UpdateStatus
} from '@shared/api'
import { shortcutFor, shortcutLabel } from '@shared/shortcut'
import { HttpWarning } from '@/components/HttpWarning'
import { Button, buttonClass } from '@/components/Button/Button'
import { Panel } from '@/components/Panel/Panel'
import { Segmented } from '@/components/Segmented/Segmented'
import { Switch } from '@/components/Switch/Switch'
import { CloseIcon, FolderIcon } from '@/components/icons'
import { identify } from '@/store/identify'
import { library } from '@/store/library'
import { serverBusy } from '@/store/serverBusy'
import { notify } from '@/store/notice'
import { usePreferences } from '@/store/preferences'
import { inBrowser, onServer } from '@/host'
import { useUpdateStatus } from '@/store/updates'
import { DeviceList, PasswordChange } from './ServerSecurity'
import views from '../views.module.css'
import styles from './settings.module.css'

const update = (changes: PreferenceChanges): void => void window.encore.preferences.update(changes)

const MODIFIER_KEYS = ['Control', 'Alt', 'Shift', 'Meta']

const onWindows = window.encore.platform === 'windows'
// What the system is called where Encore follows one of its settings.
const SYSTEM_NAME = onWindows ? 'Windows' : 'your system'
// The key with the Windows logo, which Linux calls Super.
const SUPER_KEY = onWindows ? 'Win' : 'Super'

// Everything Encore lets you set, in a few short groups. The web app keeps only what a browser can do: no mini
// player, start at sign-in, or updates. On Encore Server's library, in the web app or the desktop app, there are no
// music folders to pick, since the server looks after its own, so there's a Scan now button for it instead.
export function SettingsView() {
  const { miniPlayerShortcut, accent, motion, musicFolders, identifyNewSongs, startWithWindows, topMixSize, checkForUpdates } =
    usePreferences()
  const updateStatus = useUpdateStatus()
  const miniPlayerCommand = useMiniPlayerCommand()

  return (
    <Panel label="Settings" header={<h2 className={views.heading}>Settings</h2>}>
      <div className={styles.page}>
        {hasNewVersion(updateStatus) && <UpdateCard update={updateStatus} />}
        {!inBrowser && (
          <Section title="Mini player">
            {miniPlayerCommand === null && <ShortcutSetting shortcut={miniPlayerShortcut} />}
            {miniPlayerCommand && <ShortcutCommandSetting command={miniPlayerCommand} />}
          </Section>
        )}
        <Section title="Look">
          <AccentSetting accent={accent} />
          <MotionSetting motion={motion} />
        </Section>
        <Section title="Home">
          <MixSizeSetting size={topMixSize} />
        </Section>
        <Section title="Music">
          {!onServer && <FolderSetting folders={musicFolders} />}
          {onServer && <ScanSetting />}
          {onServer && <ScheduleSetting />}
          <SwitchSetting
            title="Identify new songs automatically"
            description={
              onServer
                ? 'Encore Server looks up new songs that are missing an album or cover, even with no browser open. You still review every match in Local files.'
                : 'Looks up new songs that are missing an album or cover. You still review every match in Local files.'
            }
            checked={identifyNewSongs}
            onChange={(on) => update({ identifyNewSongs: on })}
          />
          <SoundSetting />
          {!onServer && <BackupSetting />}
        </Section>
        <Section title="Encore Server">
          {inBrowser ? <WebServerSettings /> : <ServerSetting />}
        </Section>
        {!inBrowser && (
          <Section title="Startup">
            <StartupSetting on={startWithWindows} />
          </Section>
        )}
        <Section title="About">
          <AboutRow />
          {!inBrowser && <UpdatesRow update={updateStatus} automatic={checkForUpdates} />}
          {!inBrowser && updateStatus.state !== 'managed' && (
            <SwitchSetting
              title="Check for updates automatically"
              description="Looks for a new version when Encore opens and every few hours. Nothing downloads until you say so."
              checked={checkForUpdates}
              onChange={(on) => update({ checkForUpdates: on })}
            />
          )}
        </Section>
      </div>
    </Panel>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section} aria-label={title}>
      <h3 className={styles.sectionTitle}>{title}</h3>
      <div className={styles.card}>{children}</div>
    </section>
  )
}

interface RowProps {
  title: string
  titleId?: string
  description: string
  // Sits to the right of the title and description.
  control?: ReactNode
  // Spans the full width below them.
  children?: ReactNode
}

function Row({ title, titleId, description, control, children }: RowProps) {
  return (
    <div className={styles.row}>
      <div className={styles.rowText}>
        <span className={styles.rowTitle} id={titleId}>
          {title}
        </span>
        <span className={styles.rowDescription}>{description}</span>
      </div>
      {control && <div className={styles.control}>{control}</div>}
      {children && <div className={styles.rowBody}>{children}</div>}
    </div>
  )
}

function SwitchSetting({ title, description, checked, onChange, disabled }: {
  title: string
  description: string
  checked: boolean
  onChange: (on: boolean) => void
  disabled?: boolean
}) {
  const titleId = useId()
  return (
    <Row
      title={title}
      titleId={titleId}
      description={description}
      control={<Switch checked={checked} onChange={onChange} labelledBy={titleId} disabled={disabled} />}
    />
  )
}

const RECORDING_HINT = onWindows
  ? 'Hold Ctrl, Alt, or the Windows key, then press one more key. Windows keeps a few for itself, like Alt + Space.'
  : 'Hold Ctrl, Alt, or the Super key, then press one more key.'

// The modifier keys held down right now, as they're written on the keys.
const heldModifiers = (event: KeyboardEvent): string[] =>
  [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && SUPER_KEY].filter((key): key is string => Boolean(key))

// The command for the mini player shortcut on Wayland, or null where Encore claims the shortcut itself. Undefined
// until known, so neither row flashes up first.
function useMiniPlayerCommand(): string | null | undefined {
  const [command, setCommand] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    window.encore.preferences.miniPlayerCommand().then(setCommand, () => setCommand(null))
  }, [])
  return command
}

// Wayland keeps key presses to the app they're typed into, so the shortcut is set up in the desktop instead, running
// a command that toggles the mini player.
function ShortcutCommandSetting({ command }: { command: string }) {
  const [copied, setCopied] = useState(false)
  const copy = (): void => {
    navigator.clipboard.writeText(command).then(
      () => setCopied(true),
      () => setCopied(false)
    )
  }
  return (
    <Row
      title="Shortcut"
      description="Your desktop doesn't let apps listen for keys pressed in other apps. To show or hide the mini player from anywhere, add a shortcut in your desktop's keyboard settings that runs this command."
      control={
        <Button size="small" onClick={copy}>
          {copied ? 'Copied' : 'Copy command'}
        </Button>
      }
    >
      <code className={styles.command}>{command}</code>
    </Row>
  )
}

// Shows the mini player shortcut as keys, and records a new one from the next key combination pressed.
// The keys held so far show up as they're pressed, so it's clear what Encore is hearing.
function ShortcutSetting({ shortcut }: { shortcut: string }) {
  const [recording, setRecording] = useState(false)
  const [held, setHeld] = useState<string[]>([])
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!recording) return
    // The current shortcut steps aside, so pressing its keys reaches the recorder instead of opening the mini player.
    window.encore.preferences.pauseMiniPlayerShortcut(true)

    const onKeyDown = (event: KeyboardEvent): void => {
      // While recording, keys belong to the recorder, not to Space for play or Ctrl + F for search.
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.key === 'Escape') {
        setRecording(false)
        setMessage(null)
        return
      }
      setHeld(heldModifiers(event))
      if (MODIFIER_KEYS.includes(event.key)) return
      const next = shortcutFor(event)
      if (!next) {
        setMessage(RECORDING_HINT)
        return
      }
      setRecording(false)
      window.encore.preferences.setMiniPlayerShortcut(next).then((claimed) => {
        setMessage(claimed ? null : `${shortcutLabel(next, SUPER_KEY)} is already used by ${SYSTEM_NAME} or another app. Try a different one.`)
      })
    }
    const onKeyUp = (event: KeyboardEvent): void => setHeld(heldModifiers(event))

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      setHeld([])
      window.encore.preferences.pauseMiniPlayerShortcut(false)
    }
  }, [recording])

  const reset = (): void => {
    setMessage(null)
    void window.encore.preferences.setMiniPlayerShortcut(DEFAULT_MINI_PLAYER_SHORTCUT)
  }

  const keys = recording
    ? held.length > 0
      ? [...held.map((key) => <kbd key={key}>{key}</kbd>), <span key="more">+ …</span>]
      : 'Press the new keys'
    : shortcutLabel(shortcut, SUPER_KEY)
        .split(' + ')
        .map((key) => <kbd key={key}>{key}</kbd>)

  return (
    <Row
      title="Shortcut"
      description="Shows or hides the mini player from any app."
      control={
        <>
          <span className={styles.keys} data-recording={recording || undefined} aria-live="polite">
            {keys}
          </span>
          <Button
            size="small"
            onClick={() => {
              setMessage(recording ? null : RECORDING_HINT)
              setRecording(!recording)
            }}
          >
            {recording ? 'Cancel' : 'Change'}
          </Button>
          {!recording && shortcut !== DEFAULT_MINI_PLAYER_SHORTCUT && (
            <button className={styles.textButton} onClick={reset}>
              Reset
            </button>
          )}
        </>
      }
    >
      {message && <p className={styles.note}>{message}</p>}
    </Row>
  )
}

const ACCENT_OPTIONS: { value: AccentChoice; name: string; label: string }[] = [
  { value: 'album', name: 'Album', label: 'Follow the album cover' },
  ...ACCENT_PRESETS.map((preset) => ({ value: preset.color, name: preset.name, label: preset.name }))
]

function AccentSetting({ accent }: { accent: AccentChoice }) {
  return (
    <Row title="Accent color" description="Follows the cover of the song that's playing, or stays one color.">
      <div className={styles.swatches} role="radiogroup" aria-label="Accent color">
        {ACCENT_OPTIONS.map((option) => (
          <button
            key={option.value}
            role="radio"
            aria-checked={accent === option.value}
            aria-label={option.label}
            className={styles.swatch}
            onClick={() => update({ accent: option.value })}
          >
            <span
              className={styles.swatchColor}
              data-album={option.value === 'album' || undefined}
              style={option.value === 'album' ? undefined : { background: option.value }}
            />
            <span className={styles.swatchName}>{option.name}</span>
          </button>
        ))}
      </div>
    </Row>
  )
}

const MOTION_OPTIONS: { value: MotionChoice; label: string }[] = [
  { value: 'system', label: onWindows ? 'Match Windows' : 'Match system' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' }
]

// Whether Encore animates. Matching Windows follows its Animation effects setting, which some performance tools
// turn off without saying so.
function MotionSetting({ motion }: { motion: MotionChoice }) {
  const titleId = useId()
  return (
    <Row
      title="Motion"
      titleId={titleId}
      description={`${inBrowser ? 'Covers fading in and views easing in.' : 'Covers fading in, views easing in, and long song names scrolling in the mini player.'} ${
        onWindows ? 'Match Windows follows its Animation effects setting.' : "Match system follows your desktop's animation setting."
      }`}
      control={
        <Segmented labelledBy={titleId} options={MOTION_OPTIONS} value={motion} onChange={(next) => update({ motion: next })} />
      }
    />
  )
}

// The size of the top songs mix on Home. Whatever is typed rounds to the nearest five once you're done typing.
function MixSizeSetting({ size }: { size: number }) {
  const titleId = useId()
  const [text, setText] = useState(String(size))
  useEffect(() => setText(String(size)), [size])

  const commit = (): void => {
    const next = roundMixSize(Number(text), size)
    setText(String(next))
    if (next !== size) update({ topMixSize: next })
  }

  return (
    <Row
      title="Top songs mix size"
      titleId={titleId}
      description={`How many of your most played songs go in the mix on Home, from ${TOP_MIX.min} to ${TOP_MIX.max}. It rounds to the nearest ${TOP_MIX.step}.`}
      control={
        <input
          className={styles.number}
          type="number"
          inputMode="numeric"
          min={TOP_MIX.min}
          max={TOP_MIX.max}
          step={TOP_MIX.step}
          value={text}
          aria-labelledby={titleId}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit()
          }}
        />
      }
    />
  )
}

// Adding a folder reads the songs already in it, then Encore watches it for new ones.
function FolderSetting({ folders }: { folders: string[] }) {
  const add = async (): Promise<void> => {
    const folder = await window.encore.preferences.addMusicFolder()
    if (!folder) return
    const result = await library.importMusic([folder], 'No songs in that folder yet. New ones will show up by themselves.')
    if (result) identify.identifyNewSongs(result.added)
  }

  return (
    <Row
      title="Music folders"
      description="New songs saved in these folders show up in Encore by themselves. Removing a folder keeps its songs in your library."
      control={
        <Button size="small" onClick={add}>
          Add folder
        </Button>
      }
    >
      {folders.length > 0 && (
        <ul className={styles.folders} aria-label="Music folders">
          {folders.map((folder) => (
            <li key={folder} className={styles.folder}>
              <FolderIcon size={17} />
              <span className={styles.folderPath} title={folder}>
                {folder}
              </span>
              <button
                className={styles.iconButton}
                aria-label={`Stop watching ${folder}`}
                title="Stop watching this folder"
                onClick={() => window.encore.preferences.removeMusicFolder(folder)}
              >
                <CloseIcon size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Row>
  )
}

function BackupSetting() {
  const [busy, setBusy] = useState<'backup' | 'restore' | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const run = async (action: 'backup' | 'restore'): Promise<void> => {
    setBusy(action)
    setProblem(null)
    setSaved(null)
    try {
      if (action === 'backup') setSaved(await window.encore.backupLibrary())
      else await window.encore.restoreLibrary()
    } catch {
      setProblem(
        action === 'backup'
          ? "Couldn't save a backup. Check free space and write permissions in Encore's data folder."
          : "Couldn't restore the library. Choose a valid Encore backup and check free space."
      )
    } finally {
      setBusy(null)
    }
  }

  return (
    <Row
      title="Library backups"
      description="Save your song list, playlists, likes and listening history. Back up music files, artwork and settings separately."
      control={
        <>
          <Button size="small" disabled={!!busy} onClick={() => run('backup')}>
            {busy === 'backup' ? 'Backing up…' : 'Back up library'}
          </Button>
          <Button size="small" disabled={!!busy} onClick={() => run('restore')}>
            {busy === 'restore' ? 'Restoring…' : 'Restore backup'}
          </Button>
        </>
      }
    >
      {saved && (
        <p className={styles.note} role="status">
          Backup saved to <code className={styles.command}>{saved}</code>
        </p>
      )}
      {problem && (
        <p className={styles.formError} role="alert">
          {problem}
        </p>
      )}
    </Row>
  )
}

// Encore Server notices new songs by itself, but not always straight away (a network share, say), so this reads the
// music folder on the spot.
function ScanSetting() {
  const [scanning, setScanning] = useState(false)
  const scan = async (): Promise<void> => {
    setScanning(true)
    const fresh = await library.scanMusicFolders()
    setScanning(false)
    if (fresh) identify.identifyNewSongs(fresh)
  }

  return (
    <Row
      title="Scan for new music"
      description="Check the server’s music folder now if new songs haven’t appeared."
      control={
        <Button size="small" disabled={scanning} onClick={scan}>
          {scanning ? 'Scanning' : 'Scan now'}
        </Button>
      }
    />
  )
}

function intervalLabel(minutes: number): string {
  if (minutes === 0) return 'Off'
  if (minutes === 60) return 'Hourly'
  if (minutes === 1440) return 'Daily'
  return minutes % 60 === 0 ? `Every ${minutes / 60} hours` : `Every ${minutes} min`
}

function ScheduleSetting() {
  const [schedule, setSchedule] = useState<ScanSchedule>()
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')
  const revision = useRef(0)
  const { server } = window.encore

  useEffect(() => {
    const load = async (): Promise<void> => {
      const request = ++revision.current
      try {
        const current = await server.scanSchedule()
        if (request === revision.current) {
          setSchedule(current)
          setProblem('')
        }
      } catch {
        if (request === revision.current) setProblem('Couldn’t load the scan schedule.')
      }
    }
    const stop = server.onScanSchedule((current) => {
      revision.current++
      setSchedule(current)
      setProblem('')
    })
    const reconnect = server.onReconnect(load)
    void load()
    return () => {
      revision.current++
      stop()
      reconnect()
    }
  }, [server])

  const save = async (minutes: ScanInterval): Promise<void> => {
    const request = ++revision.current
    setSaving(true)
    setProblem('')
    try {
      const saved = await server.setScanInterval(minutes)
      if (request === revision.current) setSchedule(saved)
    } catch {
      if (request === revision.current) setProblem('Couldn’t save the scan schedule. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Row
      title="Scheduled scans"
      description="Applies to all devices. Scans may wake sleeping drives. Off still allows startup scans, folder watching and Scan now."
      control={schedule && (
        <select
          className={styles.input}
          aria-label="Scheduled scans"
          value={schedule.minutes ?? 'default'}
          disabled={saving}
          onChange={(event) => void save(SCAN_INTERVALS.find((minutes) => String(minutes) === event.target.value) ?? null)}
        >
          <option value="default">Server default ({intervalLabel(schedule.defaultMinutes)})</option>
          {SCAN_INTERVALS.map((minutes) => <option key={minutes} value={minutes}>{intervalLabel(minutes)}</option>)}
        </select>
      )}
    >
      {problem && <p className={styles.formError} role="alert">{problem}</p>}
    </Row>
  )
}

// While a connection waits for approval at acoustid.org, it's checked this often.
const SOUND_CHECK_MS = 3000

const SOUND_REASONS: Record<NonNullable<Extract<SoundConnection, { state: 'off' }>['reason']>, string> = {
  declined: 'The connection was turned down at acoustid.org.',
  expired: 'The code ran out before it was approved. Connect again for a new one.',
  disconnected: 'Encore was disconnected at acoustid.org. Connect again to keep identifying by sound.',
  unsafe: onWindows
    ? "Windows couldn't lock the connection away safely, so it wasn't kept. Try again after restarting Encore."
    : "There's no keyring to lock the connection away safely, so it wasn't kept. Install and unlock one, like GNOME Keyring or KWallet, then try again.",
  unreachable: "Couldn't reach AcoustID. Check your internet connection and try again."
}

// Identifying songs by sound needs Encore connected to the person's free AcoustID account. Connecting shows a short
// code to approve at acoustid.org, and Encore notices the approval by itself.
function SoundSetting() {
  const [connection, setConnection] = useState<SoundConnection | null>(null)
  const [busy, setBusy] = useState(false)
  const { preferences } = window.encore
  const waiting = connection?.state === 'waiting'

  // Counts the person's clicks, so a check that was already on its way when they clicked can't undo what they did.
  const clicks = useRef(0)

  // Checked once when Settings opens, then every few seconds while waiting for approval in the browser. Not again
  // when the wait ends, which would replace the reason it ended. One check at a time.
  useEffect(() => {
    let current = true
    let checking = false
    let retry: ReturnType<typeof setTimeout>
    const check = (): void => {
      if (checking) return
      checking = true
      const clicksBefore = clicks.current
      preferences
        .soundConnection()
        .then(
          (next) => current && clicks.current === clicksBefore && setConnection(next),
          (error) => {
            if (!current || waiting || clicks.current !== clicksBefore) return
            if (serverBusy(error)) retry = setTimeout(check, SOUND_CHECK_MS)
            else setConnection({ state: 'off', reason: 'unreachable' })
          }
        )
        .finally(() => (checking = false))
    }
    if (!waiting) {
      if (connection === null) check()
      return () => {
        current = false
        clearTimeout(retry)
      }
    }
    const timer = setInterval(check, SOUND_CHECK_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
    // Only opening Settings and starting or ending a wait matter here, not every answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferences, waiting])

  const act = async (action: () => Promise<SoundConnection>): Promise<void> => {
    clicks.current += 1
    setBusy(true)
    try {
      setConnection(await action())
    } catch (error) {
      if (serverBusy(error)) notify(SERVER_BUSY)
      else setConnection({ state: 'off', reason: 'unreachable' })
    } finally {
      setBusy(false)
    }
  }

  const control =
    connection?.state === 'connected' ? (
      <>
        <span className={styles.savedKey}>Connected</span>
        <Button size="small" disabled={busy} onClick={() => act(preferences.disconnectSound)}>
          Disconnect
        </Button>
      </>
    ) : connection?.state === 'waiting' ? (
      <div className={styles.soundActions}>
        <Button size="small" disabled={busy} onClick={() => act(preferences.disconnectSound)}>
          Cancel
        </Button>
        <a className={buttonClass('primary', 'small')} href={connection.url} target="_blank" rel="noreferrer">
          Open acoustid.org
        </a>
      </div>
    ) : (
      connection && (
        <Button size="small" variant="primary" disabled={busy} onClick={() => act(preferences.connectSound)}>
          Connect to AcoustID
        </Button>
      )
    )

  return (
    <Row
      title="Identify by sound"
      description="Recognizes songs whose names give nothing to search for, by how they sound. Connect your free AcoustID account to turn it on. Only a fingerprint of the song is sent, never the audio."
      control={control}
    >
      {connection?.state === 'waiting' && (
        <p className={`${styles.note} ${styles.soundNote}`} role="status">
          Open acoustid.org and approve Encore there. Encore connects as soon as you do. If it asks you to sign in first, come
          back here afterward and open it again.
        </p>
      )}
      {connection?.state === 'off' && connection.reason && <p className={styles.note}>{SOUND_REASONS[connection.reason]}</p>}
    </Row>
  )
}

const ABOUT_LINKS = [
  { label: 'Privacy', url: 'https://github.com/Vultify/encore/blob/main/PRIVACY.md' },
  { label: 'License', url: 'https://github.com/Vultify/encore/blob/main/LICENSE' },
  { label: 'Source code', url: 'https://github.com/Vultify/encore' }
]

// Which version this is, and where to read the privacy note, the license, and the code. Links open in the browser.
function AboutRow() {
  return (
    <Row
      title={`Encore ${__APP_VERSION__}`}
      description={
        inBrowser
          ? 'A free, open-source player for your own music, running on your own server. Made by Vultify.'
          : 'A free, open-source player for the music on your computer, made by Vultify.'
      }
      control={
        <nav className={styles.links} aria-label="About Encore">
          {ABOUT_LINKS.map((link) => (
            <a key={link.url} className={styles.link} href={link.url} target="_blank" rel="noreferrer">
              {link.label}
            </a>
          ))}
          {!inBrowser && (
            <button className={styles.link} title="Opens the folder with Encore's log, to attach to a bug report" onClick={window.encore.settings.openLogFolder}>
              Error log
            </button>
          )}
        </nav>
      }
    />
  )
}

// How the connection to the server stands, as the main process last heard. Null on this computer's own library.
function useServerStatus(): ServerConnection | null {
  const [status, setStatus] = useState<ServerConnection | null>(null)
  useEffect(() => {
    void window.encore.server.status().then(setStatus)
    return window.encore.server.onStatus(setStatus)
  }, [])
  return status
}

const SERVER_STATES: Record<ServerConnection['state'], string> = {
  connected:
    "Encore shows the library on your Encore Server. Volume, the equalizer and how Encore looks stay set on this computer. Disconnecting goes back to this computer's own library.",
  unreachable: "Encore Server isn't answering right now. Check that it's running and that this computer can reach it.",
  signedOut: 'Encore Server signed this computer out, as when its password changes. Sign in again to keep using it.'
}

// Using the library on Encore Server instead of this computer's. Switching reloads the window, and this computer's own
// library is left exactly as it was, ready to come back to.
function ServerSetting() {
  const address = window.encore.server.address
  const status = useServerStatus()
  const [signingIn, setSigningIn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  if (address === null) {
    return (
      <Row
        title="Use the library on Encore Server"
        description="Play the music on your own Encore Server instead of the music on this computer. This computer's library stays as it is for when you come back."
        control={
          !signingIn && (
            <Button size="small" onClick={() => setSigningIn(true)}>
              Connect
            </Button>
          )
        }
      >
        {signingIn && <ServerSignIn onCancel={() => setSigningIn(false)} />}
      </Row>
    )
  }

  return (
    <Row
      title={`Connected to ${address}`}
      description={SERVER_STATES[status?.state ?? 'connected']}
      control={
        <Button
          size="small"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setProblem(null)
            // When it works, the window reloads on this computer's library.
            void window.encore.server
              .disconnect()
              .catch(() => "Couldn't disconnect.")
              .then((reason) => {
                setProblem(reason)
                setBusy(false)
              })
          }}
        >
          Disconnect
        </Button>
      }
    >
      {problem && (
        <p className={styles.formError} role="alert">
          {problem}
        </p>
      )}
      {status?.state === 'signedOut' && <ServerSignIn address={address} />}
    </Row>
  )
}

// The address and password, or just the password when signing in to the same server again.
function ServerSignIn({ address: knownAddress, onCancel }: { address?: string; onCancel?: () => void }) {
  const addressId = useId()
  const passwordId = useId()
  const errorId = useId()
  const [address, setAddress] = useState(knownAddress ?? '')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    // When it works, the window reloads on the server's library, so only a reason ever matters.
    const reason = await window.encore.server.connect(address, password).catch(() => "Couldn't connect.")
    setError(reason || null)
    setBusy(false)
  }

  return (
    <form className={styles.serverForm} onSubmit={(event) => void submit(event)} noValidate>
      {knownAddress === undefined && (
        <label className={styles.field}>
          <span id={addressId}>Address</span>
          <input
            aria-labelledby={addressId}
            className={styles.input}
            type="text"
            inputMode="url"
            autoComplete="url"
            spellCheck={false}
            autoFocus
            placeholder="https://music.example.com"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
      )}
      <HttpWarning className={styles.formError} address={address} />
      <label className={styles.field}>
        <span id={passwordId}>Password</span>
        <input
          aria-labelledby={passwordId}
          className={styles.input}
          type="password"
          autoComplete="current-password"
          autoFocus={knownAddress !== undefined}
          maxLength={PASSWORD_LENGTH.max}
          value={password}
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      {error && (
        <p id={errorId} className={styles.formError} role="alert">
          {error}
        </p>
      )}
      <div className={styles.formActions}>
        <Button type="submit" size="small" variant="primary" disabled={busy || !address.trim() || !password}>
          {busy ? 'Connecting…' : knownAddress ? 'Sign in' : 'Connect'}
        </Button>
        {onCancel && (
          <Button size="small" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}

function WebServerSettings() {
  const [managing, setManaging] = useState(false)
  const [changing, setChanging] = useState(false)
  const { security } = window.encore.server
  if (!security) return <SignOutRow />
  return (
    <>
      <Row
        title="Signed-in devices"
        description="See which browsers and apps have access. Inactive devices sign out after 30 days."
        control={
          <Button size="small" aria-expanded={managing} onClick={() => setManaging(!managing)}>
            {managing ? 'Hide devices' : 'Manage devices'}
          </Button>
        }
      >
        {managing && <DeviceList security={security} />}
      </Row>
      <Row
        title="Server password"
        description="Changing the password signs out every device, including this browser."
        control={
          !changing && (
            <Button size="small" onClick={() => setChanging(true)}>
              Change password
            </Button>
          )
        }
      >
        {changing && <PasswordChange security={security} onCancel={() => setChanging(false)} />}
      </Row>
      <SignOutRow />
    </>
  )
}

// Signs this browser out of Encore Server. Other devices stay signed in.
function SignOutRow() {
  const [busy, setBusy] = useState(false)
  const signOut = (): void => {
    setBusy(true)
    void window.encore.server.disconnect().catch(() => {
      setBusy(false)
      notify("Couldn't confirm sign-out. This browser may still be signed in.", {
        action: { label: 'Retry', run: signOut }
      })
    })
  }
  return (
    <Row
      title="Signed in to Encore Server"
      description="Signing out only affects this browser. Your other devices stay signed in."
      control={
        <Button size="small" disabled={busy} onClick={signOut}>
          Sign out
        </Button>
      }
    />
  )
}

const releaseNotesUrl = (version: string): string => `https://github.com/Vultify/encore/releases/tag/v${version}`

// The new version waiting at the top of Settings: download it, watch it come in, then restart into it.
function UpdateCard({ update }: { update: NewVersion }) {
  const { updates } = window.encore
  const title = {
    available: `Encore ${update.version} is available`,
    downloading: `Downloading Encore ${update.version}`,
    ready: `Encore ${update.version} is ready`
  }[update.state]
  const description =
    update.state === 'ready'
      ? 'Restart Encore to finish. Music stops for a moment, and your library and settings stay just as they are. It also installs the next time you quit Encore.'
      : 'Download it now and restart Encore when it suits you. Your library and settings stay just as they are.'

  return (
    <section className={styles.updateCard} aria-label="Update">
      <div className={styles.rowText}>
        <span className={styles.rowTitle}>{title}</span>
        <span className={styles.rowDescription}>{description}</span>
        {update.state === 'available' && update.error && <p className={styles.note}>{update.error}</p>}
      </div>
      <div className={styles.control}>
        <a className={styles.link} href={releaseNotesUrl(update.version)} target="_blank" rel="noreferrer">
          What's new
        </a>
        {update.state === 'available' && (
          <Button variant="primary" size="small" onClick={updates.download}>
            {update.error ? 'Try again' : 'Download'}
          </Button>
        )}
        {update.state === 'downloading' && (
          <span className={styles.progress} role="progressbar" aria-label="Download" aria-valuenow={update.percent} aria-valuemin={0} aria-valuemax={100}>
            <span className={styles.progressFill} style={{ width: `${update.percent}%` }} />
          </span>
        )}
        {update.state === 'ready' && (
          <Button variant="primary" size="small" onClick={updates.install}>
            Restart to update
          </Button>
        )}
      </div>
    </section>
  )
}

const UPDATE_NOTES: Record<Exclude<UpdateStatus['state'], NewVersion['state']>, string> = {
  off: 'Updates work once Encore is installed.',
  managed: 'Encore updates through the package manager that installed it.',
  idle: 'Encore checks GitHub for new versions.',
  checking: 'Checking for a new version…',
  current: "You're on the newest version.",
  error: "Couldn't reach GitHub to check. Try again in a bit."
}

// Where updating stands, with a way to check right now.
function UpdatesRow({ update, automatic }: { update: UpdateStatus; automatic: boolean }) {
  const description = hasNewVersion(update)
    ? `Encore ${update.version} is waiting at the top of Settings.`
    : update.state === 'idle' && !automatic
      ? 'Encore only checks for new versions when you click Check now.'
      : UPDATE_NOTES[update.state]
  const busy = update.state === 'off' || update.state === 'managed' || update.state === 'checking' || hasNewVersion(update)
  return (
    <Row
      title="Updates"
      description={description}
      control={
        <Button size="small" disabled={busy} onClick={window.encore.updates.check}>
          Check now
        </Button>
      }
    />
  )
}

// Starting at sign-in needs the installed app, so while developing the switch explains that instead.
function StartupSetting({ on }: { on: boolean }) {
  const [available, setAvailable] = useState(true)
  useEffect(() => {
    void window.encore.preferences.canStartAtSignIn().then(setAvailable)
  }, [])

  return (
    <SwitchSetting
      title={onWindows ? 'Start with Windows' : 'Start when you sign in'}
      description={
        available
          ? 'Encore opens quietly in the tray when you sign in.'
          : 'Encore opens quietly in the tray when you sign in. This works once Encore is installed.'
      }
      checked={on && available}
      disabled={!available}
      onChange={(next) => update({ startWithWindows: next })}
    />
  )
}
