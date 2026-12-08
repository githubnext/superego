// Notifications under WSLg, shown by Windows (wslg.ts's toast script): one Windows PowerShell, started at the first,
// kept while the app runs, told each toast on its input; what it says of each (clicked, closed, failed) read back.
// What fails is said once a reason (`said`: the console and the windows); one that ended is started again by the next.
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { createInterface } from 'node:readline'
import { powershell, powershellError, TOAST_SCRIPT, toastEvent, toastXml, type ToastSetup } from './wslg.ts'

export type ToastsIO = {
  setup: ToastSetup
  spawn: (program: string, args: string[], options: SpawnOptions) => ChildProcess
  /** Something failed: said on the console and in the windows, once a reason. */
  said(problem: string): void
}

export type Toast = { title: string; subtitle?: string; body: string }

export function windowsToasts({ setup, spawn, said }: ToastsIO) {
  let helper: ChildProcess | undefined
  let next = 0
  /** What clicking each toast shown does, by its id, until it's clicked, closed or failed. */
  const clicks = new Map<string, () => void>()

  function start(): ChildProcess {
    const { program, args } = powershell(TOAST_SCRIPT)
    const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    // What it last printed on its standard error, as much as says why it ended.
    let stderr = ''
    // It said why it couldn't start: its exit says nothing more.
    let told = false
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-8000) })
    // Written as it can be: a toast asked for before PowerShell has started waits in the pipe.
    child.stdin?.on('error', () => { /* the exit below says it */ })
    child.stdin?.write(`${JSON.stringify(setup)}\n`)
    createInterface({ input: child.stdout! }).on('line', (line) => {
      const event = toastEvent(line)
      if (!event || event.kind === 'ready') return
      if (event.kind === 'error') { told = true; return said(`Notifications can't be shown in Windows: ${event.why}`) }
      const click = clicks.get(event.id)
      clicks.delete(event.id)
      if (event.kind === 'clicked') click?.()
      else if (event.kind === 'failed') said(`Windows didn't show a notification: ${event.why}`)
    })
    const ended = (why: string) => {
      if (helper !== child) return
      helper = undefined
      clicks.clear()
      if (!told) said(`Notifications can't be shown in Windows: ${why}`)
    }
    child.once('error', (error) => ended(`couldn't run ${program} (${error.message})`))
    child.once('exit', (code, signal) => {
      ended(powershellError(stderr) ?? `${program} ${signal ? `was stopped (${signal})` : `exited with ${code}`}`)
    })
    return child
  }

  /** Show `toast`; `click` runs if it's clicked (while the app runs). */
  function show(toast: Toast, click: () => void) {
    helper ??= start()
    const id = String(++next)
    clicks.set(id, click)
    helper.stdin?.write(`${JSON.stringify({ id, xml: toastXml(toast) })}\n`)
  }

  /** Stop PowerShell (the app quitting): toasts shown stay in Windows' notification centre, clicking them does nothing. */
  function stop() {
    const child = helper
    helper = undefined
    child?.stdin?.end()
  }

  return { show, stop }
}
