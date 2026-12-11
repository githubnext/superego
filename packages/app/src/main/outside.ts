// The desktop around the app, wired: links opened outside it (open-outside.ts), and under WSLg, Windows' display scale,
// fonts and dark mode followed, and notifications shown by Windows (wslg.ts, windows-toasts.ts).
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeTheme, shell } from 'electron'
import { envName, type AppConfig } from '@superegotools/protocol'
import type { WslgInfo } from '../shared/wslg.ts'
import { outsideOpener } from './open-outside.ts'
import { windowsToasts } from './windows-toasts.ts'
import {
  linkWindowsFonts, readWslgStart, REG, SCALE_QUERY, SYSTEM_FONTCONFIG, THEME_QUERY, underWslg, userEnv, WSLG_VARIABLES, windowsScale, windowsTheme,
  wslgEnv, type WslgStart,
} from './wslg.ts'

/** Whether the app runs under WSLg. */
export const wslg = process.platform === 'linux' && underWslg({ env: process.env, exists: existsSync })

const open = outsideOpener({ platform: process.platform, wslg, spawn, openExternal: (url) => shell.openExternal(url) })

/** Open `url` in the user's browser (or mail app); if that fails, say so on the console and in a message box. */
export function openOutside(url: string) {
  open(url).catch((error: Error) => {
    console.error(`Opening ${url}:`, error)
    const options = { type: 'warning' as const, message: 'Couldn\'t open the link', detail: `${url}\n\n${error.message}` }
    const window = BrowserWindow.getFocusedWindow()
    void (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))
  })
}

/** Open `url` in its app (a page's link the user let open: outside-apps.ts); rejects, saying why, when it couldn't. */
export const openInApp = (url: string) => open(url)

/** The app that opens `url` here, by name (`Okta Verify`, not `Okta Verify.app`); none known. */
export function appFor(url: string): string | undefined {
  return app.getApplicationNameForProtocol(url).replace(/\.(app|desktop)$/i, '').trim() || undefined
}

/** What failed of fitting the app to Windows, said in the windows (the app's settings section `WSLG`). */
const problems: string[] = []
let heard = () => {}

/** Under WSLg, what failed of fitting the app to Windows: for the windows to say (`onWslgProblem` hears of more). */
export const wslgInfo = (): WslgInfo => ({ problems: [...problems] })
export const onWslgProblem = (listener: () => void) => { heard = listener }

/** Something of fitting the app to Windows failed: said on the console and, once, in the windows. */
function wslgProblem(problem: string, { logged = false } = {}) {
  if (problems.includes(problem)) return
  if (!logged) console.error(`Under WSLg: ${problem}`)
  problems.push(problem)
  heard()
}

const SCALE_SWITCH = 'force-device-scale-factor'

/**
 * Under WSLg, as the app starts (before it's ready, as Chromium reads its flags then): draw at Windows' display scale,
 * which WSLg doesn't pass on (a scale given on the command line is the user's); and give GTK's file dialog that scale,
 * and the app Windows' fonts, through the environment they read as the process starts. For those, the app starts
 * again in place, once (wslg.ts): this returns only when it doesn't need to, or couldn't (said).
 */
export function startUnderWslg(appConfig: AppConfig, dataDir: string) {
  if (!wslg) return
  const marker = envName(appConfig, 'WSLG')
  const started = readWslgStart(process.env[marker])
  if (started) {
    // Said on the console before it started again.
    for (const problem of started.problems) wslgProblem(problem, { logged: true })
    if (started.scale && !app.commandLine.hasSwitch(SCALE_SWITCH)) app.commandLine.appendSwitch(SCALE_SWITCH, String(started.scale))
    return
  }
  const own = Number(app.commandLine.getSwitchValue(SCALE_SWITCH)) || undefined
  const scale = own ?? readWindowsScale()
  if (scale && !own) app.commandLine.appendSwitch(SCALE_SWITCH, String(scale))
  let fontconfig: string | undefined
  try {
    fontconfig = linkWindowsFonts({ dir: join(dataDir, 'app'), include: process.env.FONTCONFIG_FILE ?? SYSTEM_FONTCONFIG })
  } catch (error) {
    wslgProblem(`Windows' fonts aren't used: ${error instanceof Error ? error.message : String(error)}`)
  }
  const env = wslgEnv(process.env, { scale, fontconfig })
  if (!Object.keys(env).length) return
  const user: WslgStart['user'] = {}
  for (const key of WSLG_VARIABLES) if (process.env[key] !== undefined) user[key] = process.env[key]
  const start: WslgStart = { user, ...(scale && !own ? { scale } : {}), problems }
  try {
    process.execve!(process.execPath, process.argv, { ...process.env, ...env, [marker]: JSON.stringify(start) })
  } catch (error) {
    wslgProblem(`Windows' fonts and the file dialog's scale aren't used: starting again with them failed (${error instanceof Error ? error.message : String(error)})`)
  }
}

/** Windows' display scale (1.5 at 150%), or none at 100% or when Windows doesn't answer (WSL's interop off: said). */
function readWindowsScale(): number | undefined {
  try {
    return windowsScale(execFileSync(REG, SCALE_QUERY, { encoding: 'utf8', timeout: 3000 }))
  } catch (error) {
    console.error('Under WSLg, drawn at 100%: Windows\' display scale:', error)
    return undefined
  }
}

/** `env` as the user had it, for what the app starts: without what the app set for itself under WSLg (wslg.ts). */
export const forUser = (appConfig: AppConfig, env: NodeJS.ProcessEnv) => userEnv(env, envName(appConfig, 'WSLG'))

/**
 * Under WSLg, notifications shown by Windows, from the app by its name and icon (`icon`, a PNG); undefined elsewhere,
 * where Electron's are the desktop's. Quitting stops them.
 */
export function wslgNotifications(appConfig: AppConfig, icon: string) {
  if (!wslg) return undefined
  let data: string
  try {
    data = readFileSync(icon).toString('base64')
  } catch (error) {
    console.error(`Under WSLg, notifications without the app's icon (${icon}):`, error)
    data = ''
  }
  const toasts = windowsToasts({
    // Its own folder under %LOCALAPPDATA%, apart from where a Windows install of the app would be (its name's).
    setup: { id: `${appConfig.bundleId ?? appConfig.id}.wslg`, name: appConfig.name, folder: `${appConfig.id}-wslg`, icon: data },
    spawn, said: (problem) => wslgProblem(problem),
  })
  app.on('will-quit', toasts.stop)
  return toasts.show
}

/** How often Windows' dark mode is asked again: switching it there shows here within this. */
const THEME_EVERY = 10_000

/** Under WSLg, light or dark as Windows' apps are, following a switch there; asked again every `THEME_EVERY`. */
export function followWindowsTheme() {
  if (!wslg) return
  let said: string | undefined
  const ask = () => execFile(REG, THEME_QUERY, { encoding: 'utf8', timeout: 3000 }, (error, out) => {
    let theme: 'light' | 'dark'
    try {
      if (error) throw error
      theme = windowsTheme(out)
    } catch (failure) {
      // Once, not every time it's asked: the app stays as it is (light, as WSLg has it, unless Windows said before).
      const why = failure instanceof Error ? failure.message : String(failure)
      if (why !== said) console.error('Under WSLg, Windows\' dark mode:', failure)
      said = why
      return
    }
    said = undefined
    if (nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme
  })
  ask()
  setInterval(ask, THEME_EVERY).unref()
}
