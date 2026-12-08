// A Linux app on a Windows desktop through WSLg (WSL's Wayland and X11 server, its windows remoted to the Windows
// desktop) gets little of the desktop it's on: WSLg passes on neither Windows' display scale nor its dark mode, and
// there's no browser in the distro for links. So under WSLg the app asks Windows itself (its registry, through WSL's
// interop: `reg.exe`, a few tens of milliseconds) and hands links to it. This is the logic; outside.ts and windows-toasts.ts wire it.
//
// The scale: WSLg's compositor gives windows a scale of 1 whatever Windows' (Settings → Display → Scale), so on a 4K
// screen at 150% the app showed at two-thirds the size of the Windows apps beside it. WSLg's own HiDPI setting
// (`WESTON_RDP_HI_DPI_SCALING` in .wslgconfig) only magnifies the window's pixels, blurred. So the app draws at Windows'
// scale itself (Chromium's `--force-device-scale-factor`), sharp. It's the scale Windows applied as the user signed in
// (`AppliedDPI`, the main screen's): one for every screen, as X11 has, so on a second screen at another scale the app
// keeps the main one's.

import { mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** What asking Windows needs: the environment, whether a path is there, and running a Windows program. */
export type WslgIO = {
  env: NodeJS.ProcessEnv
  exists: (path: string) => boolean
}

/** Whether this is a Linux app under WSLg: in a WSL distribution (it names it) with WSLg's mount. */
export const underWslg = ({ env, exists }: WslgIO) => Boolean(env.WSL_DISTRO_NAME) && exists('/mnt/wslg')

/** The program that reads Windows' registry, and its arguments for one value. */
export const REG = 'reg.exe'
const query = (key: string, value: string) => ['query', key, '/v', value]
/** The display scale Windows applied at sign-in, in DPI (96 is 100%). */
export const SCALE_QUERY = query('HKCU\\Control Panel\\Desktop\\WindowMetrics', 'AppliedDPI')
/** Whether apps are light (1) or dark (0): Settings → Personalization → Colors → "Choose your app mode". */
export const THEME_QUERY = query('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', 'AppsUseLightTheme')

/** A DWORD value from what `reg.exe query … /v <name>` printed. Throws when it isn't there. */
function dword(out: string, name: string): number {
  const hex = new RegExp(`${name}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, 'i').exec(out)?.[1]
  if (!hex) throw new Error(`Windows' ${name}: reg.exe said ${JSON.stringify(out.trim())}`)
  return parseInt(hex, 16)
}

/** The scale to draw at (1.5 for Windows at 150%) from `SCALE_QUERY`'s answer, or undefined at 100%. */
export function windowsScale(out: string): number | undefined {
  const scale = dword(out, 'AppliedDPI') / 96
  return scale > 1 ? scale : undefined
}

/** Windows' app mode from `THEME_QUERY`'s answer. */
export const windowsTheme = (out: string): 'light' | 'dark' => dword(out, 'AppsUseLightTheme') ? 'light' : 'dark'

/**
 * How Windows opens `url` in the user's browser (or mail app): the URL handler `explorer` uses, given the URL as one
 * argument. No shell reads it, so `&`, `^` and quotes in it are only text (`cmd /c start` would read them).
 */
export const windowsOpen = (url: string) => ({ program: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] })

// The app's own process, started again in place: GTK and fontconfig read their environment as Chromium starts, before
// the app's code runs, so setting it there is too late. Under WSLg the app, as it starts, works out what it wants of
// them (`wslgEnv`), and if anything, runs itself again (execve: the same process, a few tens of milliseconds) with it
// set, and a note of the user's own values (`WslgStart`) so that everything the app starts gets those back (`userEnv`).

/** What GTK and fontconfig are given under WSLg: the app's own, never passed on (`userEnv`). */
export const WSLG_VARIABLES = ['FONTCONFIG_FILE', 'GDK_SCALE', 'GDK_DPI_SCALE'] as const
export type WslgVariable = (typeof WSLG_VARIABLES)[number]

/** What the app, started again, is told: the user's own values of `WSLG_VARIABLES`, the scale, what failed. */
export type WslgStart = { user: Partial<Record<WslgVariable, string>>; scale?: number; problems: string[] }

/**
 * GTK's scale for the display scale `scale`: GTK's file dialog doesn't know Chromium's. Its whole part scales every
 * widget (GDK_SCALE takes whole numbers only), the rest only text (GDK_DPI_SCALE): 150% is text at 1.5, 250% is
 * everything at 2 and text at 1.25 more. Chromium's own drawing (menus, the windows) follows its flag, not these.
 */
export function gdkScale(scale: number | undefined): Partial<Record<WslgVariable, string>> {
  if (!scale || scale <= 1) return {}
  const whole = Math.floor(scale)
  const rest = Math.round((scale / whole) * 1000) / 1000
  return { ...(whole > 1 ? { GDK_SCALE: String(whole) } : {}), ...(rest !== 1 ? { GDK_DPI_SCALE: String(rest) } : {}) }
}

/**
 * The environment the app wants under WSLg (`config`: its fontconfig file, when Windows' fonts are there) that `env`
 * doesn't have yet; nothing, when it has it all (or wants nothing): no need to start again.
 */
export function wslgEnv(env: NodeJS.ProcessEnv, { scale, fontconfig }: { scale?: number; fontconfig?: string }): Partial<Record<WslgVariable, string>> {
  const wanted: Partial<Record<WslgVariable, string>> = { ...gdkScale(scale), ...(fontconfig ? { FONTCONFIG_FILE: fontconfig } : {}) }
  return Object.entries(wanted).some(([key, value]) => env[key] !== value) ? wanted : {}
}

/** `WslgStart` from the variable that carries it (`envName(app, 'WSLG')`), or undefined when there's none or it's garbled. */
export function readWslgStart(value: string | undefined): WslgStart | undefined {
  if (!value) return undefined
  try {
    const start = JSON.parse(value) as WslgStart
    return start && typeof start.user === 'object' && Array.isArray(start.problems) ? start : undefined
  } catch {
    return undefined
  }
}

/**
 * `env` as the user had it, for what the app starts (its daemon, and so agents and terminals): its own `WSLG_VARIABLES`
 * put back to the user's values (or taken out), and the note (`marker`, `envName(app, 'WSLG')`) gone. Unchanged when
 * the app didn't start again.
 */
export function userEnv<T extends NodeJS.ProcessEnv>(env: T, marker: string): T {
  const start = readWslgStart(env[marker])
  if (!start) return env
  const out = { ...env }
  delete out[marker]
  for (const key of WSLG_VARIABLES) {
    const value = start.user[key]
    if (value === undefined) delete out[key]
    else (out as NodeJS.ProcessEnv)[key] = value
  }
  return out
}

// Fonts: WSLg's distribution has Linux's (DejaVu), so the app read unlike the Windows apps beside it. Windows' own are on
// its drive; the app gives fontconfig a folder of links to the few it wants (scanning all of Windows' fonts, over WSL's
// slow file share, would take seconds), and a config of its own that has them, then the system's, and puts Segoe UI
// first for the generic sans (GTK's "Sans": the file dialog, menus) and Cascadia Mono, else Consolas, for monospace.
// The app's CSS names them too, before its fallbacks. Emoji come from Segoe UI Emoji when no Linux emoji font wins.

/** Where Windows' fonts are, as WSL mounts its drive by default. */
export const WINDOWS_FONTS = '/mnt/c/Windows/Fonts'

/** Of the files in Windows' fonts folder, those the app uses: Segoe UI (every weight, its Symbol and Emoji), Cascadia, Consolas. */
export const wantedFonts = (files: readonly string[]) => files.filter((file) => /^(segoeui|segui|cascadia|consola)[^/]*\.(ttf|ttc|otf)$/i.test(file)).sort()

const xmlText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** A rule putting `families` first when what's asked for starts with any of `generics`. */
const first = (generics: string[], families: string[]) => generics.map((generic) => `  <match target="pattern">
    <test qual="first" name="family" compare="eq"><string>${generic}</string></test>
    <edit name="family" mode="prepend" binding="same">${families.map((f) => `<string>${f}</string>`).join('')}</edit>
  </match>`).join('\n')

/**
 * The app's fontconfig file: its cache (`cache`, so nothing's written into the user's), the folder of links to Windows'
 * fonts (`fonts`), the rules putting them first, then the config fontconfig would have read (`include`: the user's
 * FONTCONFIG_FILE, else the system's). The rules go before it: the system's put DejaVu before the generic name, and only
 * while the generic is still first is it what was asked for (a font named outright keeps its name).
 */
export function fontconfigXml({ fonts, cache, include }: { fonts: string; cache: string; include: string }) {
  return `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<!-- Written by the app under WSLg for itself alone: Windows' fonts, then the system's config. -->
<fontconfig>
  <cachedir>${xmlText(cache)}</cachedir>
  <dir>${xmlText(fonts)}</dir>
${first(['sans-serif', 'sans', 'system-ui'], ['Segoe UI'])}
${first(['monospace', 'mono'], ['Cascadia Mono', 'Consolas'])}
${first(['emoji'], ['Segoe UI Emoji'])}
  <include ignore_missing="yes">${xmlText(include)}</include>
</fontconfig>
`
}

/**
 * Give fontconfig Windows' fonts for the app alone, in `dir` (the app's own folder): links to those it uses
 * (`windows-fonts/`, kept as they are when nothing changed, so fontconfig's cache of them holds), its cache, and its
 * config (`windows-fonts.conf`, which includes `include`). Returns the config's path; throws, saying why, when Windows'
 * fonts aren't there or can't be linked.
 */
export function linkWindowsFonts({ dir, include, windowsFonts = WINDOWS_FONTS }: { dir: string; include: string; windowsFonts?: string }): string {
  let files: string[]
  try {
    files = wantedFonts(readdirSync(windowsFonts))
  } catch (error) {
    throw new Error(`Couldn't read ${windowsFonts}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!files.some((file) => /^segoeui\.ttf$/i.test(file))) throw new Error(`There's no Segoe UI in ${windowsFonts}`)
  const fonts = join(dir, 'windows-fonts')
  mkdirSync(fonts, { recursive: true })
  const wanted = new Map(files.map((file) => [file, join(windowsFonts, file)]))
  for (const name of readdirSync(fonts)) {
    let target: string | undefined
    try { target = readlinkSync(join(fonts, name)) } catch { /* not a link: not the app's, taken out */ }
    if (target === undefined || target !== wanted.get(name)) rmSync(join(fonts, name), { force: true, recursive: true })
    else wanted.delete(name)
  }
  for (const [name, target] of wanted) symlinkSync(target, join(fonts, name))
  const config = join(dir, 'windows-fonts.conf')
  const xml = fontconfigXml({ fonts, cache: join(dir, 'fontconfig-cache'), include: include === config ? SYSTEM_FONTCONFIG : include })
  let was: string | undefined
  try { was = readFileSync(config, 'utf8') } catch { /* not written yet */ }
  if (was !== xml) writeFileSync(config, xml)
  return config
}

/** The config fontconfig reads when FONTCONFIG_FILE doesn't say another. */
export const SYSTEM_FONTCONFIG = '/etc/fonts/fonts.conf'

// Notifications: WSLg has no notification service, so the app's went nowhere. Windows shows them instead, as toasts:
// one Windows PowerShell (in every Windows, no install) runs while the app does, reading what to show on its standard
// input and saying what became of each on its output (`TOAST_SCRIPT`). Toasts come from the app by name and icon: an
// identity of its own (an AppUserModelID registered in the user's registry, no shortcut needed). Clicking one tells the
// app, which shows the thread; and lets the app's window come to the front.

/** What the toast script is told first: who the toasts are from. `icon`: a PNG, base64 (or none), kept under %LOCALAPPDATA%\<folder>. */
export type ToastSetup = { id: string; name: string; folder: string; icon: string }

/** The toast for a notification: its title, a line under it, and its text. */
export function toastXml({ title, subtitle, body }: { title: string; subtitle?: string; body: string }) {
  const lines = [title, subtitle, body].filter((line): line is string => Boolean(line))
  return `<toast activationType="foreground"><visual><binding template="ToastGeneric">${lines.map((line) => `<text>${xmlText(line)}</text>`).join('')}</binding></visual></toast>`
}

/** A line the toast script printed. */
export type ToastEvent =
  | { kind: 'ready' }
  | { kind: 'clicked' | 'closed'; id: string }
  | { kind: 'failed'; id: string; why: string }
  | { kind: 'error'; why: string }

/** What a line the toast script printed says; undefined for anything else it prints. */
export function toastEvent(line: string): ToastEvent | undefined {
  const [kind, rest = ''] = splitFirst(line.trim())
  if (kind === 'ready') return { kind }
  if (kind === 'error') return { kind, why: rest || 'it failed' }
  if (kind === 'clicked' || kind === 'closed') return rest ? { kind, id: rest } : undefined
  if (kind === 'failed') {
    const [id, why] = splitFirst(rest)
    return id ? { kind, id, why: why || 'Windows didn\'t show it' } : undefined
  }
  return undefined
}

const splitFirst = (text: string): [string, string?] => {
  const at = text.indexOf(' ')
  return at < 0 ? [text] : [text.slice(0, at), text.slice(at + 1)]
}

/**
 * The toast script (Windows PowerShell 5.1: its WinRT). It registers the app's identity and icon, says `ready`, then
 * shows a toast for every line `{"id","xml"}` read, and says `clicked <id>`, `closed <id>` (dismissed, not timed out into
 * the notification centre) or `failed <id> <why>`; `error <why>` when it can't start. It ends when its input does.
 * Windows PowerShell can't subscribe to WinRT events itself (Register-ObjectEvent refuses them), so a little C# does,
 * calling each event's add method (.NET refuses WinRT events to EventInfo.AddEventHandler, not to their add method),
 * and queues what it heard; it also lets the app's window come to the front on a click (AllowSetForegroundWindow).
 * Input is read as UTF-8 off the main thread, so the queue is read meanwhile.
 */
export const TOAST_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# What it says in UTF-8; without a console to set it on, in the code page (ids are ASCII either way).
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { <# no console to set: the code page serves #> }
function Say($line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }
$in = New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding $false))
try {
  $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  $null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Reflection;
using System.Runtime.InteropServices;
namespace SuperegoToasts {
  public class Sink {
    public static readonly ConcurrentQueue<string> Heard = new ConcurrentQueue<string>();
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int pid);
    readonly string id, kind;
    Sink(string id, string kind) { this.id = id; this.kind = kind; }
    static object Get(object o, string name) {
      if (o == null) return null;
      PropertyInfo p = o.GetType().GetProperty(name);
      return p == null ? null : p.GetValue(o, null);
    }
    public void On(object sender, object args) {
      if (kind == "Activated") {
        try { AllowSetForegroundWindow(-1); } catch { /* the click still reaches the app; only bringing it forward is lost */ }
        Heard.Enqueue("clicked " + id);
      } else if (kind == "Dismissed") {
        if (Convert.ToString(Get(args, "Reason")) != "TimedOut") Heard.Enqueue("closed " + id);
      } else {
        Exception error = Get(args, "ErrorCode") as Exception;
        Heard.Enqueue("failed " + id + " " + (error == null ? "" : error.Message));
      }
    }
    public static void Watch(object toast, string id) {
      foreach (string kind in new[] { "Activated", "Dismissed", "Failed" }) {
        EventInfo ev = toast.GetType().GetEvent(kind);
        Delegate handler = Delegate.CreateDelegate(ev.EventHandlerType, new Sink(id, kind), typeof(Sink).GetMethod("On"));
        ev.GetAddMethod().Invoke(toast, new object[] { handler });
      }
    }
  }
}
'@
  $setup = $in.ReadLine() | ConvertFrom-Json
  $dir = Join-Path $env:LOCALAPPDATA $setup.folder
  $null = New-Item -ItemType Directory -Force -Path $dir
  $key = "HKCU:\Software\Classes\AppUserModelId\$($setup.id)"
  $null = New-Item -Force -Path $key
  Set-ItemProperty -Path $key -Name DisplayName -Value $setup.name
  if ($setup.icon) {
    $icon = Join-Path $dir 'notification-icon.png'
    [IO.File]::WriteAllBytes($icon, [Convert]::FromBase64String($setup.icon))
    Set-ItemProperty -Path $key -Name IconUri -Value $icon
  }
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($setup.id)
} catch { Say ('error ' + $_.Exception.Message); exit 1 }
Say 'ready'
# The toasts shown, kept (their events with them) until they're clicked, closed or fail.
$toasts = @{}
$reading = $in.ReadLineAsync()
while ($true) {
  if ($reading.IsCompleted) {
    $text = $reading.Result
    if ($null -eq $text) { break }
    $ask = $null
    try {
      $ask = $text | ConvertFrom-Json
      $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
      $xml.LoadXml($ask.xml)
      $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
      [SuperegoToasts.Sink]::Watch($toast, [string]$ask.id)
      $toasts[[string]$ask.id] = $toast
      $notifier.Show($toast)
    } catch {
      if ($ask) { $toasts.Remove([string]$ask.id); Say ('failed ' + $ask.id + ' ' + $_.Exception.Message) } else { Say ('error ' + $_.Exception.Message) }
    }
    $reading = $in.ReadLineAsync()
  }
  $heard = $null
  while ([SuperegoToasts.Sink]::Heard.TryDequeue([ref]$heard)) {
    $toasts.Remove(($heard -split ' ', 3)[1])
    Say $heard
  }
  Start-Sleep -Milliseconds 100
}
`

/**
 * Why Windows PowerShell ended, from what it printed on its standard error: its last line, or with -EncodedCommand and
 * the error redirected, the last error in the CLIXML it prints instead (progress records in it are no reason).
 */
export function powershellError(stderr: string): string | undefined {
  if (stderr.includes('#< CLIXML')) {
    const errors = [...stderr.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) => m[1]!
      .replace(/_x000D_|_x000A_/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim()).filter(Boolean)
    return errors.length ? errors.join(' ').replace(/\s+/g, ' ') : undefined
  }
  return stderr.trim().split('\n').map((line) => line.trim()).filter(Boolean).at(-1)
}

/** How Windows PowerShell runs `script`: given whole as UTF-16 base64, so no shell or quoting reads it; no profile. */
export const powershell = (script: string) => ({
  program: 'powershell.exe',
  args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
})
