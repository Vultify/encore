import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { appImagePath, desktopEntryCommand, launchCommand } from './platform'
import appIcon from '../../resources/icon.png?asset'

// Linux desktops find apps, and the icon for a window, through desktop entries named after the app's window class.
const ENTRY_NAME = 'encore.desktop'
const ICON_NAME = 'encore'

const dataHome = (): string => process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
const configHome = (): string => process.env.XDG_CONFIG_HOME || join(homedir(), '.config')

export const launcherEntryPath = (): string => join(dataHome(), 'applications', ENTRY_NAME)
export const autostartEntryPath = (): string => join(configHome(), 'autostart', ENTRY_NAME)
const iconPath = (): string => join(dataHome(), 'icons', 'hicolor', '256x256', 'apps', `${ICON_NAME}.png`)

function entry(extraArgs: string[], extraLines: string[] = []): string {
  const appImage = appImagePath()
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Encore',
    'Comment=Play the music on your computer',
    `Exec=${desktopEntryCommand(launchCommand(...extraArgs))}`,
    // Launchers hide the entry once the AppImage it points at is deleted or moved.
    // A plain path, not a command, so it isn't quoted. Only a backslash needs escaping in a desktop entry's text.
    ...(appImage ? [`TryExec=${appImage.replaceAll('\\', '\\\\')}`] : []),
    `Icon=${ICON_NAME}`,
    'Terminal=false',
    'Categories=AudioVideo;Audio;Player;',
    'StartupWMClass=encore',
    ...extraLines,
    ''
  ].join('\n')
}

// Writes a file only when it would change, so starting Encore doesn't touch the desktop's files every time.
function writeIfChanged(path: string, content: string | Buffer): void {
  try {
    if (readFileSync(path).equals(Buffer.from(content))) return
  } catch {
    // Not there yet.
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

// An AppImage is a single file with nothing installed around it, so on each start Encore adds itself to the app
// launcher, pointing at wherever the file is now. Packages bring their own entry, so this is AppImage only.
export function addToLauncher(): void {
  if (!appImagePath()) return
  // Read and written rather than copied, since the icon sits inside the app archive.
  writeIfChanged(iconPath(), readFileSync(appIcon))
  writeIfChanged(launcherEntryPath(), entry([]))
}

// Starts Encore quietly in the tray at sign-in through the desktop's autostart folder, which Electron doesn't set
// up by itself on Linux.
export function setStartAtSignIn(on: boolean, hiddenFlag: string): void {
  if (on) writeIfChanged(autostartEntryPath(), entry([hiddenFlag], ['X-GNOME-Autostart-enabled=true']))
  else rmSync(autostartEntryPath(), { force: true })
}

// An AppImage can be moved, so an existing sign-in entry is pointed at wherever it is now. One removed with the
// desktop's own startup settings stays removed.
export function refreshStartAtSignIn(hiddenFlag: string): void {
  if (existsSync(autostartEntryPath())) setStartAtSignIn(true, hiddenFlag)
}
