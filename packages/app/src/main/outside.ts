// The desktop around the app, wired: links opened outside it (open-outside.ts), and under WSLg, Windows' display scale
// and dark mode followed (wslg.ts).
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { app, BrowserWindow, dialog, nativeTheme, shell } from 'electron'
import { outsideOpener } from './open-outside.ts'
import { REG, SCALE_QUERY, THEME_QUERY, underWslg, windowsScale, windowsTheme } from './wslg.ts'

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

/**
 * Under WSLg, draw at Windows' display scale: before the app is ready, as Chromium reads it then. A scale given on the
 * command line is the user's. Without an answer from Windows (WSL's interop off), it's WSLg's 1, said on the console.
 */
export function followWindowsScale() {
  if (!wslg || app.commandLine.hasSwitch('force-device-scale-factor')) return
  try {
    const scale = windowsScale(execFileSync(REG, SCALE_QUERY, { encoding: 'utf8', timeout: 3000 }))
    if (scale) app.commandLine.appendSwitch('force-device-scale-factor', String(scale))
  } catch (error) {
    console.error('Under WSLg, drawn at 100%: Windows\' display scale:', error)
  }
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
