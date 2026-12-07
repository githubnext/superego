// Whether the desktop shows a tray icon. macOS's menu bar and Windows' notification area always do. On Linux, Electron's
// tray is a StatusNotifierItem, shown only where something hosts them (KDE, most panels; GNOME only with an extension):
// that host owns org.kde.StatusNotifierWatcher on the session bus. Asked as it's needed, as one may start or stop.
import { execFile } from 'node:child_process'

type Run = (command: string, args: string[]) => Promise<string>

const run: Run = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout: 2000 }, (error, stdout) => error ? reject(error) : resolve(stdout))
})

const WATCHER = 'org.kde.StatusNotifierWatcher'
/** Asking the session bus whether the watcher has an owner: with gdbus (GLib's), else dbus-send. */
const ASKS: [string, string[]][] = [
  ['gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.NameHasOwner', WATCHER]],
  ['dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus.NameHasOwner', `string:${WATCHER}`]],
]

/** Whether a tray icon shows on this desktop now. Unsure (no way to ask the bus), it doesn't: said on the console. */
export async function trayShows(platform: string = process.platform, ask: Run = run): Promise<boolean> {
  if (platform !== 'linux') return true
  const failures: string[] = []
  for (const [command, args] of ASKS) {
    try {
      return /\btrue\b/.test(await ask(command, args))
    } catch (error) {
      failures.push(`${command}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  console.error(`Tray: couldn't ask the session bus whether a tray shows, so taken as none (closing the windows quits). ${failures.join('; ')}`)
  return false
}
