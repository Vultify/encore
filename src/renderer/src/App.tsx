import { useCallback, useEffect, useState } from 'react'
import type { ImportResult, ServerConnection } from '@shared/api'
import { TitleBar, type View } from './components/TitleBar/TitleBar'
import { NowPlayingStage } from './components/NowPlayingStage/NowPlayingStage'
import { PlayerDock } from './components/PlayerDock/PlayerDock'
import { DropOverlay } from './components/DropOverlay/DropOverlay'
import { Toast } from './components/Toast/Toast'
import { useAccentColor } from './hooks/useAccentColor'
import { useReducedMotion } from './hooks/useReducedMotion'
import { useWindowShown } from './hooks/useWindowShown'
import { useFileDrop } from './hooks/useFileDrop'
import { player, usePlayerValue } from './player/player'
import { connectHistory } from './player/history'
import { connectMediaSession } from './player/mediaSession'
import { rememberPlayer } from './player/memory'
import { connectRemote } from './player/remote'
import { addedFromFolders, library, useLibrary } from './store/library'
import { identify, useIdentify } from './store/identify'
import { clearNotice, notify, notifyScanIssue, useNotice } from './store/notice'
import { shouldAnnounce, useUpdateStatus } from './store/updates'
import { inBrowser, onServer } from './host'
import { HomeView } from './views/home/HomeView'
import type { StatsSpan } from './lib/stats'
import { IDENTIFY_KEY, LibraryView, type LibraryLocation } from './views/library/LibraryView'
import { NowPlayingView } from './views/NowPlayingView'
import { SearchView } from './views/SearchView'
import { SettingsView } from './views/settings/SettingsView'
import styles from './App.module.css'

const FILE_CHECK_INTERVAL_MS = 10_000

// Songs that turned up in the music folders on their own join the library with a short note.
function addFolderSongs(result: ImportResult | null): void {
  if (!result) return
  const fresh = library.applyImport(result)
  notifyScanIssue(result.issue)
  if (!result.issue && result.added.length > 0) notify(addedFromFolders(result.added.length))
  identify.identifyNewSongs(fresh)
}

// The Stage layout: album on the left, the current view in a glass panel on the right, player dock floating below.
export default function App() {
  const [view, setView] = useState<View>('library')
  const [location, setLocation] = useState<LibraryLocation>({ tab: 'Playlists', key: null })
  // Kept here so a search is still there after visiting another view.
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFocus, setSearchFocus] = useState(0)
  // The span the stats on Home cover, kept while visiting other views.
  const [homeSpan, setHomeSpan] = useState<StatsSpan>('month')
  // The big Now Playing view takes over the space under the title bar while it's open.
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false)
  const notice = useNotice()

  const failed = usePlayerValue((state) => state.failed)
  const unplayable = usePlayerValue((state) => state.unplayable)
  const sourceName = usePlayerValue((state) => state.sourceName)
  const track = usePlayerValue((state) => state.track)
  const { tracks } = useLibrary()

  // The player holds its own copies of songs. Whenever the library changes, it swaps in the latest ones.
  useEffect(() => player.refresh(tracks), [tracks])

  // The accent follows the playing song's cover.
  useAccentColor(track?.artworkId ?? null)
  useReducedMotion()

  // Going anywhere else closes the Now Playing view.
  const showView = useCallback((next: View) => {
    setNowPlayingOpen(false)
    setView(next)
  }, [])
  const closeNowPlaying = useCallback(() => setNowPlayingOpen(false), [])

  // A new version gets one short notice, and the tray's update item opens Settings, where the update card is.
  // The notice waits until the window is in front and nothing in progress is showing, so it's never missed while
  // Encore sits in the tray.
  const update = useUpdateStatus()
  const newVersion = update.state === 'available' ? update.version : null
  const shown = useWindowShown()
  const busyNotice = Boolean(notice?.persist)
  useEffect(() => {
    if (newVersion && shown && !busyNotice && shouldAnnounce(newVersion)) {
      notify(`Encore ${newVersion} is out`, { action: { label: 'See update', run: () => showView('settings') } })
    }
  }, [newVersion, shown, busyNotice, showView])
  useEffect(() => window.encore.updates.onShowUpdate(() => showView('settings')), [showView])

  // On an Encore Server's library, says when the server stops answering or signs this computer out, and clears that
  // once it's back. Trying again reads the library afresh, since whatever changed meanwhile was missed.
  useEffect(() => {
    const address = window.encore.server.address
    if (inBrowser || address === null) return
    const unreachable = `Can't reach Encore Server at ${address}.`
    const signedOut = 'Encore Server signed this computer out.'
    const showUnreachable = (): void =>
      notify(unreachable, {
        persist: true,
        action: { label: 'Try again', run: () => void library.load().then(() => identify.loadSaved(), showUnreachable) }
      })
    const show = ({ state }: ServerConnection): void => {
      if (state === 'connected') {
        clearNotice(unreachable)
        clearNotice(signedOut)
      } else if (state === 'unreachable') {
        showUnreachable()
      } else {
        notify(signedOut, { persist: true, action: { label: 'Sign in', run: () => showView('settings') } })
      }
    }
    // It may have changed before the window was listening, as when the server is off as Encore opens.
    void window.encore.server.status().then((status) => status && show(status))
    return window.encore.server.onStatus(show)
  }, [showView])

  useEffect(() => {
    if (!failed) return
    notify(`Couldn't play ${failed.title}. The file may have moved.`)
    library.markMissing(failed.id)
  }, [failed])

  // Declared after the effect above, so when the last song fails this notice is the one that stays.
  useEffect(() => {
    if (unplayable) notify(`None of the songs in ${sourceName || 'this list'} could be played. The drive or folder may be gone.`)
  }, [unplayable])

  // Space plays and pauses, unless it's typing or pressing a focused control. Ctrl + F opens search.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        showView('search')
        setSearchFocus((count) => count + 1)
        return
      }
      if (event.code !== 'Space' || event.repeat) return
      if ((event.target as HTMLElement).closest('input, textarea, button, [contenteditable]')) return
      event.preventDefault()
      player.toggle()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showView])

  // Loads the saved library and playlists when Encore opens, picks up where listening left off, and catches up on
  // songs saved to the music folders while it was closed. From then on the tray, the media keys, and the Windows
  // media overlay can control the player, and new songs in the music folders show up by themselves.
  useEffect(() => {
    const loaded = library.load()
    const forgetPlayer = rememberPlayer(loaded)
    // Matches Encore Server found by itself, once every song they're for is loaded.
    void loaded.then(() => identify.loadSaved(), () => {})
    // A library that had to start over says so after the music folders are read back in, so that news doesn't
    // replace it.
    // Encore Server catches up on its music folder by itself when it starts, so it isn't asked again.
    if (!onServer) {
      void loaded
        .then(() => window.encore.library.scanMusicFolders().catch(() => null))
        .then(addFolderSongs)
        .then(() => window.encore.library.setAsideLibrary())
        .then((kept) => {
          if (!kept) return
          notify(`Your library file was damaged, so Encore started a new one. The old file is kept in Encore's folder as ${kept}.`, {
            persist: true,
            action: { label: 'Got it', run: () => {} }
          })
        })
    }
    const stopWatching = window.encore.library.onFolderImport(addFolderSongs)
    const stopFound = identify.watchFound()
    // Songs Encore Server found while the connection was down, as when the server restarts, were never announced, so
    // the library is read again, and then any matches the server saved meanwhile.
    const stopResyncing = onServer
      ? window.encore.server.onReconnect(() => void library.load().then(() => identify.loadSaved(), () => {}))
      : () => {}
    const disconnectHistory = connectHistory()
    const disconnectRemote = connectRemote()
    const disconnectMediaSession = connectMediaSession()
    return () => {
      forgetPlayer()
      stopWatching()
      stopFound()
      stopResyncing()
      disconnectHistory()
      disconnectRemote()
      disconnectMediaSession()
    }
  }, [])

  // Coming back to the window re-checks which song files exist, in case some were moved or put back.
  useEffect(() => {
    let lastCheck = Date.now()
    const onFocus = (): void => {
      if (Date.now() - lastCheck < FILE_CHECK_INTERVAL_MS) return
      lastCheck = Date.now()
      library.checkFiles()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  // Reads the music in what was dropped, saves anything new or changed, and shows it in Local files.
  const addDroppedFiles = useCallback(async (files: File[]) => {
    const paths = files.map((file) => window.encore.library.pathForFile(file)).filter(Boolean)
    const result = await library.importMusic(paths, 'No MP3, FLAC, WAV, or M4A files in what you dropped')
    if (!result) return
    identify.identifyNewSongs(result.added)
    showView('library')
    setLocation({ tab: 'Local files', key: null })
  }, [showView])

  const dragging = useFileDrop(onServer ? null : addDroppedFiles)

  const goToLibrary = useCallback(
    (next: LibraryLocation) => {
      setLocation(next)
      showView('library')
    },
    [showView]
  )

  // Starting to identify songs, from the banner or a song's menu, opens the review page.
  const { reviewRequest } = useIdentify()
  useEffect(() => {
    if (reviewRequest > 0) goToLibrary({ tab: 'Local files', key: IDENTIFY_KEY })
  }, [reviewRequest, goToLibrary])

  return (
    <div className={styles.app}>
      <div className={styles.glow} aria-hidden="true" />
      <TitleBar view={view} onViewChange={showView} />
      {nowPlayingOpen ? (
        <NowPlayingView onClose={closeNowPlaying} />
      ) : (
        <main className={styles.content}>
          <NowPlayingStage onOpen={() => setNowPlayingOpen(true)} />
          {view === 'home' && (
            <HomeView
              span={homeSpan}
              onSpanChange={setHomeSpan}
              onNavigate={goToLibrary}
              onOpenLibrary={() => showView('library')}
              onOpenSettings={() => showView('settings')}
            />
          )}
          {view === 'library' && <LibraryView location={location} onNavigate={setLocation} />}
          {view === 'search' && <SearchView query={searchQuery} onQueryChange={setSearchQuery} onNavigate={goToLibrary} focusRequest={searchFocus} />}
          {view === 'settings' && <SettingsView />}
        </main>
      )}
      <PlayerDock compact={nowPlayingOpen} onOpenNowPlaying={() => setNowPlayingOpen(true)} />
      <Toast notice={notice} onDone={clearNotice} />
      <DropOverlay visible={dragging} />
    </div>
  )
}
