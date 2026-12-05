import { app } from 'electron'

export const isWindows = process.platform === 'win32'
export const isLinux = process.platform === 'linux'

// Set by the AppImage runtime to the AppImage file's own path. Copies installed any other way, like a package,
// leave updating and the launcher entry to whatever installed them.
export const appImagePath = (): string | null => (isLinux && process.env.APPIMAGE) || null

// Wayland keeps every key press to the app it's typed into, so apps can't claim a shortcut that works everywhere.
// Electron still says the shortcut was claimed, so Encore has to know not to trust that.
export const isWayland = (): boolean =>
  isLinux &&
  Boolean(process.env.WAYLAND_DISPLAY) &&
  app.commandLine.getSwitchValue('ozone-platform') !== 'x11' &&
  app.commandLine.getSwitchValue('ozone-platform-hint') !== 'x11' &&
  process.env.ELECTRON_OZONE_PLATFORM_HINT !== 'x11'

// The program and arguments that start this copy of Encore: the AppImage, the installed program, or Electron with
// the project folder while developing.
export function launchCommand(...args: string[]): string[] {
  const appImage = appImagePath()
  if (appImage) return [appImage, ...args]
  if (app.isPackaged) return [process.execPath, ...args]
  return [process.execPath, app.getAppPath(), ...args]
}

// The command as typed into a terminal or a desktop's shortcut settings. Anything unusual is single-quoted.
export const shellCommand = (parts: string[]): string =>
  parts.map((part) => (/^[\w./:=+-]+$/.test(part) ? part : `'${part.replaceAll("'", `'\\''`)}'`)).join(' ')

// The command as a desktop entry's Exec line wants it. Unusual arguments are double-quoted with ", `, $ and \
// escaped, then every backslash is doubled again because the file itself reads \\ as one backslash.
export const desktopEntryCommand = (parts: string[]): string =>
  parts
    .map((part) => {
      const quoted = /^[\w./:=+-]+$/.test(part) ? part : `"${part.replace(/["`$\\]/g, '\\$&')}"`
      return quoted.replaceAll('\\', '\\\\').replaceAll('%', '%%')
    })
    .join(' ')

// Chromium only uses the desktop's keyring on desktops it knows, like GNOME and KDE. On others, like Hyprland, it
// can't lock anything away at all, so point it at the Secret Service that keyrings like GNOME Keyring provide.
// KDE is left to pick KWallet itself. Has to run before the app is ready.
export function useSystemKeyring(): void {
  if (!isLinux || app.commandLine.hasSwitch('password-store')) return
  if (/kde/i.test(process.env.XDG_CURRENT_DESKTOP ?? '')) return
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret')
}
