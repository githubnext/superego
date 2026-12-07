// Opening a link outside the app: in the user's browser (or mail app). Electron's shell.openExternal says whether it
// worked on macOS and Windows; on Linux it runs xdg-open and says it did whatever happens (no xdg-open, no browser it
// knows), so there the app runs xdg-open itself and reads how it ends. Under WSLg there's no browser in the distribution
// at all: Windows opens it (wslg.ts). Whatever fails is said, on the console and in a message box (openOutside).
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { windowsOpen } from './wslg.ts'

export type OpenerIO = {
  platform: NodeJS.Platform
  /** Under WSLg (wslg.ts's `underWslg`). */
  wslg: boolean
  spawn: (program: string, args: string[], options: SpawnOptions) => ChildProcess
  openExternal: (url: string) => Promise<void>
  /** How long a launcher may run before it's taken to have opened it (xdg-open can wait on the browser it starts). */
  settle?: number
}

/** Opens `url` outside the app; rejects, saying why, when it couldn't. */
export type Opener = (url: string) => Promise<void>

export function outsideOpener({ platform, wslg, spawn, openExternal, settle = 3000 }: OpenerIO): Opener {
  // Run `program` detached; it worked if it exits 0, or is still going after `settle` (a browser it started and waits
  // on). It failed if it can't run, or exits otherwise: what it last printed says why.
  const launch = (program: string, args: string[]) => new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, { detached: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let said = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => { said = (said + chunk).slice(-2000) })
    const timer = setTimeout(() => { child.stderr?.destroy(); child.unref(); resolve() }, settle)
    child.once('error', (error) => { clearTimeout(timer); reject(new Error(`Couldn't run ${program}: ${error.message}`)) })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      if (code === 0) return resolve()
      const why = said.trim().split('\n').filter(Boolean).at(-1)
      reject(new Error(why ?? `${program} ${signal ? `was stopped (${signal})` : `exited with ${code}`}`))
    })
  })
  return (url) => {
    if (wslg) { const { program, args } = windowsOpen(url); return launch(program, args) }
    if (platform === 'linux') return launch('xdg-open', [url])
    return openExternal(url)
  }
}
